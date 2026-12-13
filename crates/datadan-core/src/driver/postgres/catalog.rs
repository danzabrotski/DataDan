//! Catalog queries: databases, schemas, objects, object details with DDL, and
//! names for completion. All SQL reads `pg_catalog` directly.

use std::collections::BTreeMap;

use tokio_postgres::types::FromSql;
use tokio_postgres::{Client, Row};

use super::ddl::{self, ColumnDef, ForeignTableDef, SequenceDef, TableDef, ViewDef};
use super::errors::{Phase, classify_error};
use super::types::category_from_catalog;
use crate::driver::ObjectRef;
use crate::error::{AppError, ErrorKind};
use crate::model::{
    ColumnForeignKey, ColumnInfo, CompletionCatalog, DiagramCatalog, CompletionColumn, CompletionObject,
    CompletionSchema, ConstraintInfo, ConstraintType, DatabaseInfo, ForeignKeyInfo, IndexInfo,
    ObjectDetails, ObjectInfo, ObjectKind, SchemaInfo, TriggerInfo, TypeCategory,
};

/// Most relations returned by `catalog_completion`.
pub const COMPLETION_RELATION_CAP: i64 = 5000;

fn db(err: tokio_postgres::Error) -> AppError {
    classify_error(&err, Phase::Query, "the server")
}

/// A typed column of a catalog row; a mismatch is a bug, reported as `internal`.
fn get<'a, T: FromSql<'a>>(row: &'a Row, idx: usize) -> Result<T, AppError> {
    row.try_get(idx)
        .map_err(|e| AppError::internal(format!("Unexpected catalog data in column {idx}: {e}")))
}

/// Schemas hidden everywhere (TOAST and temp schemas).
const HIDDEN_SCHEMAS: &str =
    "left(n.nspname, 8) <> 'pg_toast' AND left(n.nspname, 7) <> 'pg_temp'";

pub async fn databases(client: &Client) -> Result<Vec<DatabaseInfo>, AppError> {
    let rows = client
        .query(
            "SELECT d.datname::text,
                    CASE WHEN has_database_privilege(d.oid, 'CONNECT') THEN pg_database_size(d.oid) END,
                    d.datname = current_database()
             FROM pg_database d
             WHERE NOT d.datistemplate AND d.datallowconn
             ORDER BY d.datname",
            &[],
        )
        .await
        .map_err(db)?;
    rows.iter()
        .map(|r| Ok(DatabaseInfo { name: get(r, 0)?, size_bytes: get(r, 1)?, is_current: get(r, 2)? }))
        .collect()
}

pub async fn schemas(client: &Client) -> Result<Vec<SchemaInfo>, AppError> {
    let sql = format!(
        "SELECT n.nspname::text, pg_get_userbyid(n.nspowner)::text,
                n.nspname IN ('pg_catalog', 'information_schema'),
                obj_description(n.oid, 'pg_namespace')
         FROM pg_namespace n
         WHERE {HIDDEN_SCHEMAS}
         ORDER BY 3, 1"
    );
    let rows = client.query(&sql, &[]).await.map_err(db)?;
    rows.iter()
        .map(|r| {
            Ok(SchemaInfo { name: get(r, 0)?, owner: get(r, 1)?, is_system: get(r, 2)?, comment: get(r, 3)? })
        })
        .collect()
}

/// Row estimate of a relation `c` (sum of leaf partitions for a partitioned table).
///
/// Tables use the live-tuple counter of the cumulative statistics, which every
/// committed insert and delete moves, so it tracks the real row count closely.
/// `reltuples` only changes on VACUUM / ANALYZE and is -1 until the first one,
/// so it serves only as the fallback for a table the statistics know nothing
/// about (e.g. after a stats reset), and for materialized and foreign tables.
const ROW_ESTIMATE: &str = "CASE
    WHEN c.relkind = 'p' THEN (
        SELECT sum(CASE
            WHEN pg_stat_get_live_tuples(ch.oid) + pg_stat_get_dead_tuples(ch.oid) + pg_stat_get_tuples_inserted(ch.oid) > 0
                THEN pg_stat_get_live_tuples(ch.oid)
            WHEN ch.reltuples >= 0 THEN ch.reltuples::int8
        END)::int8
        FROM pg_partition_tree(c.oid::regclass) t JOIN pg_class ch ON ch.oid = t.relid
        WHERE t.isleaf)
    WHEN c.relkind = 'r'
         AND pg_stat_get_live_tuples(c.oid) + pg_stat_get_dead_tuples(c.oid) + pg_stat_get_tuples_inserted(c.oid) > 0
        THEN pg_stat_get_live_tuples(c.oid)
    WHEN c.relkind IN ('r', 'm', 'f') AND c.reltuples >= 0 THEN c.reltuples::int8
END";

fn relkind_to_kind(relkind: &str) -> Option<ObjectKind> {
    Some(match relkind {
        "r" => ObjectKind::Table,
        "p" => ObjectKind::PartitionedTable,
        "f" => ObjectKind::ForeignTable,
        "v" => ObjectKind::View,
        "m" => ObjectKind::MaterializedView,
        "S" => ObjectKind::Sequence,
        "fn" => ObjectKind::Function,
        "proc" => ObjectKind::Procedure,
        "enum" => ObjectKind::Enum,
        _ => return None,
    })
}

pub async fn objects(client: &Client, schema: &str) -> Result<Vec<ObjectInfo>, AppError> {
    let sql = format!(
        "SELECT c.relname::text, c.relkind::text, NULL::text, {ROW_ESTIMATE}, obj_description(c.oid, 'pg_class')
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'f', 'v', 'm', 'S') AND NOT c.relispartition
         UNION ALL
         SELECT p.proname::text, CASE p.prokind WHEN 'p' THEN 'proc' ELSE 'fn' END,
                pg_get_function_identity_arguments(p.oid), NULL::int8, obj_description(p.oid, 'pg_proc')
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = $1 AND p.prokind IN ('f', 'p')
           AND NOT EXISTS (SELECT 1 FROM pg_depend d
                           WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
         UNION ALL
         SELECT t.typname::text, 'enum', NULL::text, NULL::int8, obj_description(t.oid, 'pg_type')
         FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE n.nspname = $1 AND t.typtype = 'e'"
    );
    let rows = client.query(&sql, &[&schema]).await.map_err(db)?;
    let mut out = Vec::with_capacity(rows.len());
    for r in &rows {
        let code: String = get(r, 1)?;
        let Some(kind) = relkind_to_kind(&code) else { continue };
        out.push(ObjectInfo {
            schema: schema.to_owned(),
            name: get(r, 0)?,
            kind,
            signature: get(r, 2)?,
            row_estimate: get(r, 3)?,
            comment: get(r, 4)?,
        });
    }
    out.sort_by(|a, b| (a.kind, &a.name, &a.signature).cmp(&(b.kind, &b.name, &b.signature)));
    Ok(out)
}

fn not_found(what: &str, object: &ObjectRef, code: &str) -> AppError {
    AppError::new(
        ErrorKind::Query,
        format!(
            "{what} {} no longer exists. It may have been dropped or renamed.",
            ddl::qualify(&object.schema, &object.name)
        ),
    )
    .with_code(code)
    .with_hint("Refresh the explorer.")
}

pub async fn details(client: &Client, object: &ObjectRef) -> Result<ObjectDetails, AppError> {
    match object.kind {
        ObjectKind::Function | ObjectKind::Procedure => routine_details(client, object).await,
        ObjectKind::Enum => enum_details(client, object).await,
        _ => relation_details(client, object).await,
    }
}

fn empty_details(schema: &str, name: &str, kind: ObjectKind) -> ObjectDetails {
    ObjectDetails {
        schema: schema.to_owned(),
        name: name.to_owned(),
        kind,
        signature: None,
        owner: None,
        comment: None,
        row_estimate: None,
        total_bytes: None,
        table_bytes: None,
        index_bytes: None,
        columns: Vec::new(),
        primary_key: Vec::new(),
        indexes: Vec::new(),
        constraints: Vec::new(),
        foreign_keys: Vec::new(),
        referenced_by: Vec::new(),
        triggers: Vec::new(),
        enum_values: None,
        ddl: String::new(),
    }
}

async fn routine_details(client: &Client, object: &ObjectRef) -> Result<ObjectDetails, AppError> {
    let row = client
        .query_opt(
            "SELECT p.prokind::text, pg_get_function_identity_arguments(p.oid),
                    pg_get_userbyid(p.proowner)::text, obj_description(p.oid, 'pg_proc'),
                    pg_get_functiondef(p.oid)
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname = $1 AND p.proname = $2 AND p.prokind IN ('f', 'p')
               AND ($3::text IS NULL OR pg_get_function_identity_arguments(p.oid) = $3)
             ORDER BY p.oid
             LIMIT 1",
            &[&object.schema, &object.name, &object.signature],
        )
        .await
        .map_err(db)?
        .ok_or_else(|| not_found("The routine", object, "42883"))?;
    let prokind: String = get(&row, 0)?;
    let signature: String = get(&row, 1)?;
    let comment: Option<String> = get(&row, 3)?;
    let definition: String = get(&row, 4)?;
    let procedure = prokind == "p";
    let kind = if procedure { ObjectKind::Procedure } else { ObjectKind::Function };
    let mut d = empty_details(&object.schema, &object.name, kind);
    d.ddl = ddl::routine_ddl(&definition, procedure, &object.schema, &object.name, &signature, comment.as_deref());
    d.signature = Some(signature);
    d.owner = get(&row, 2)?;
    d.comment = comment;
    Ok(d)
}

async fn enum_details(client: &Client, object: &ObjectRef) -> Result<ObjectDetails, AppError> {
    let row = client
        .query_opt(
            "SELECT pg_get_userbyid(t.typowner)::text, obj_description(t.oid, 'pg_type'),
                    ARRAY(SELECT e.enumlabel::text FROM pg_enum e WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder)
             FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
             WHERE n.nspname = $1 AND t.typname = $2 AND t.typtype = 'e'",
            &[&object.schema, &object.name],
        )
        .await
        .map_err(db)?
        .ok_or_else(|| not_found("The type", object, "42704"))?;
    let labels: Vec<String> = get(&row, 2)?;
    let comment: Option<String> = get(&row, 1)?;
    let mut d = empty_details(&object.schema, &object.name, ObjectKind::Enum);
    d.ddl = ddl::enum_ddl(&object.schema, &object.name, &labels, comment.as_deref());
    d.owner = get(&row, 0)?;
    d.comment = comment;
    d.enum_values = Some(labels);
    Ok(d)
}

struct Relation {
    oid: u32,
    relkind: String,
    owner: Option<String>,
    comment: Option<String>,
    row_estimate: Option<i64>,
    total_bytes: Option<i64>,
    table_bytes: Option<i64>,
    index_bytes: Option<i64>,
    populated: bool,
    partition_bound: Option<String>,
    partition_key: Option<String>,
    parent: Option<(String, String)>,
    view_query: Option<String>,
}

async fn resolve_relation(client: &Client, object: &ObjectRef) -> Result<Relation, AppError> {
    let sql = format!(
        "SELECT c.oid, c.relkind::text, pg_get_userbyid(c.relowner)::text, obj_description(c.oid, 'pg_class'),
                {ROW_ESTIMATE},
                CASE WHEN c.relkind = 'p' THEN (SELECT sum(pg_total_relation_size(t.relid))::int8 FROM pg_partition_tree(c.oid::regclass) t)
                     WHEN c.relkind IN ('r', 'm', 'S') THEN pg_total_relation_size(c.oid) END,
                CASE WHEN c.relkind = 'p' THEN (SELECT sum(pg_table_size(t.relid))::int8 FROM pg_partition_tree(c.oid::regclass) t)
                     WHEN c.relkind IN ('r', 'm', 'S') THEN pg_table_size(c.oid) END,
                CASE WHEN c.relkind = 'p' THEN (SELECT sum(pg_indexes_size(t.relid))::int8 FROM pg_partition_tree(c.oid::regclass) t)
                     WHEN c.relkind IN ('r', 'm') THEN pg_indexes_size(c.oid) END,
                c.relispopulated,
                CASE WHEN c.relispartition THEN pg_get_expr(c.relpartbound, c.oid) END,
                CASE WHEN c.relkind = 'p' THEN pg_get_partkeydef(c.oid) END,
                parent.nspname, parent.relname,
                CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid, true) END
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN LATERAL (
             SELECT pn.nspname::text, pc.relname::text
             FROM pg_inherits i
             JOIN pg_class pc ON pc.oid = i.inhparent
             JOIN pg_namespace pn ON pn.oid = pc.relnamespace
             WHERE i.inhrelid = c.oid AND c.relispartition
             LIMIT 1
         ) parent ON true
         WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p', 'f', 'v', 'm', 'S')"
    );
    let row = client
        .query_opt(&sql, &[&object.schema, &object.name])
        .await
        .map_err(db)?
        .ok_or_else(|| not_found("The relation", object, "42P01"))?;
    let parent_schema: Option<String> = get(&row, 11)?;
    let parent_name: Option<String> = get(&row, 12)?;
    Ok(Relation {
        oid: get(&row, 0)?,
        relkind: get(&row, 1)?,
        owner: get(&row, 2)?,
        comment: get(&row, 3)?,
        row_estimate: get(&row, 4)?,
        total_bytes: get(&row, 5)?,
        table_bytes: get(&row, 6)?,
        index_bytes: get(&row, 7)?,
        populated: get(&row, 8)?,
        partition_bound: get(&row, 9)?,
        partition_key: get(&row, 10)?,
        parent: parent_schema.zip(parent_name),
        view_query: get(&row, 13)?,
    })
}

struct RawColumn {
    info: ColumnInfo,
    def: ColumnDef,
}

async fn columns(client: &Client, oid: u32) -> Result<Vec<RawColumn>, AppError> {
    let rows = client
        .query(
            "SELECT a.attnum::int4, a.attname::text, format_type(a.atttypid, a.atttypmod), a.atttypid,
                    a.attnotnull,
                    CASE WHEN a.attgenerated = '' THEN pg_get_expr(d.adbin, d.adrelid) END,
                    a.attidentity::text,
                    CASE WHEN a.attgenerated <> '' THEN pg_get_expr(d.adbin, d.adrelid) END,
                    col_description(a.attrelid, a.attnum),
                    t.typtype::text, t.typcategory::text, t.typbasetype, t.typname::text,
                    CASE WHEN a.attcollation <> 0 AND a.attcollation <> t.typcollation THEN
                        (SELECT quote_ident(cn.nspname) || '.' || quote_ident(co.collname)
                         FROM pg_collation co JOIN pg_namespace cn ON cn.oid = co.collnamespace
                         WHERE co.oid = a.attcollation)
                    END,
                    ARRAY(SELECT e.enumlabel::text FROM pg_enum e
                          WHERE e.enumtypid = CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END
                          ORDER BY e.enumsortorder)
             FROM pg_attribute a
             JOIN pg_type t ON t.oid = a.atttypid
             LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
             WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped
             ORDER BY a.attnum",
            &[&oid],
        )
        .await
        .map_err(db)?;
    rows.iter()
        .map(|r| {
            let name: String = get(r, 1)?;
            let data_type: String = get(r, 2)?;
            let not_null: bool = get(r, 4)?;
            let default: Option<String> = get(r, 5)?;
            let identity: String = get(r, 6)?;
            let generated: Option<String> = get(r, 7)?;
            let comment: Option<String> = get(r, 8)?;
            let typtype: String = get(r, 9)?;
            let typcategory: String = get(r, 10)?;
            let category = category_from_catalog(get(r, 3)?, &typtype, &typcategory, get(r, 11)?, &get::<String>(r, 12)?);
            Ok(RawColumn {
                info: ColumnInfo {
                    name: name.clone(),
                    position: get(r, 0)?,
                    data_type: data_type.clone(),
                    type_category: category,
                    nullable: !not_null,
                    default: default.clone(),
                    is_primary_key: false,
                    is_identity: !identity.is_empty(),
                    generated: generated.clone(),
                    comment: comment.clone(),
                    foreign_key: None,
                    enum_values: if category == TypeCategory::Enum { Some(get::<Vec<String>>(r, 14)?) } else { None },
                },
                def: ColumnDef {
                    name,
                    data_type,
                    collation: get(r, 13)?,
                    default,
                    not_null,
                    identity: identity.chars().next(),
                    generated,
                    comment,
                },
            })
        })
        .collect()
}

async fn primary_key(client: &Client, oid: u32) -> Result<Vec<String>, AppError> {
    let rows = client
        .query(
            "SELECT a.attname::text
             FROM pg_index i
             JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
             WHERE i.indrelid = $1 AND i.indisprimary
             ORDER BY array_position(i.indkey::int2[], a.attnum)",
            &[&oid],
        )
        .await
        .map_err(db)?;
    rows.iter().map(|r| get(r, 0)).collect()
}

/// Index info plus whether a constraint owns the index (then the constraint is in the DDL).
async fn indexes(client: &Client, oid: u32) -> Result<Vec<(IndexInfo, bool)>, AppError> {
    let rows = client
        .query(
            "SELECT ic.relname::text, pg_get_indexdef(i.indexrelid), i.indisunique, i.indisprimary,
                    am.amname::text, pg_relation_size(i.indexrelid),
                    ARRAY(SELECT pg_get_indexdef(i.indexrelid, k, true)
                          FROM generate_series(1, i.indnkeyatts::int4) AS k ORDER BY k),
                    EXISTS (SELECT 1 FROM pg_constraint con
                            WHERE con.conindid = i.indexrelid AND con.conrelid = i.indrelid
                              AND con.contype IN ('p', 'u', 'x'))
             FROM pg_index i
             JOIN pg_class ic ON ic.oid = i.indexrelid
             JOIN pg_am am ON am.oid = ic.relam
             WHERE i.indrelid = $1
             ORDER BY i.indisprimary DESC, ic.relname",
            &[&oid],
        )
        .await
        .map_err(db)?;
    rows.iter()
        .map(|r| {
            Ok((
                IndexInfo {
                    name: get(r, 0)?,
                    definition: get(r, 1)?,
                    is_unique: get(r, 2)?,
                    is_primary: get(r, 3)?,
                    method: get(r, 4)?,
                    size_bytes: get(r, 5)?,
                    columns: get(r, 6)?,
                },
                get(r, 7)?,
            ))
        })
        .collect()
}

/// Constraints plus whether each is defined locally (not inherited).
async fn constraints(client: &Client, oid: u32) -> Result<Vec<(ConstraintInfo, bool)>, AppError> {
    let rows = client
        .query(
            "SELECT con.conname::text, con.contype::text, pg_get_constraintdef(con.oid, true),
                    ARRAY(SELECT a.attname::text
                          FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                          JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
                          ORDER BY k.ord),
                    con.conislocal
             FROM pg_constraint con
             WHERE con.conrelid = $1 AND con.contype IN ('p', 'u', 'f', 'c', 'x')
             ORDER BY CASE con.contype WHEN 'p' THEN 0 WHEN 'u' THEN 1 WHEN 'c' THEN 2 WHEN 'x' THEN 3 ELSE 4 END,
                      con.conname",
            &[&oid],
        )
        .await
        .map_err(db)?;
    rows.iter()
        .map(|r| {
            let contype: String = get(r, 1)?;
            let constraint_type = match contype.as_str() {
                "p" => ConstraintType::PrimaryKey,
                "f" => ConstraintType::ForeignKey,
                "u" => ConstraintType::Unique,
                "c" => ConstraintType::Check,
                _ => ConstraintType::Exclusion,
            };
            Ok((
                ConstraintInfo { name: get(r, 0)?, constraint_type, definition: get(r, 2)?, columns: get(r, 3)? },
                get(r, 4)?,
            ))
        })
        .collect()
}

fn fk_action(code: &str) -> String {
    match code {
        "r" => "RESTRICT",
        "c" => "CASCADE",
        "n" => "SET NULL",
        "d" => "SET DEFAULT",
        _ => "NO ACTION",
    }
    .to_owned()
}

/// Foreign keys from (`outgoing`) or to the relation. Child constraints that
/// only exist because a partitioned table is referenced are skipped.
async fn foreign_keys(client: &Client, oid: u32, outgoing: bool) -> Result<Vec<ForeignKeyInfo>, AppError> {
    let filter = if outgoing {
        "con.conrelid = $1 AND NOT EXISTS (SELECT 1 FROM pg_constraint pcon
                                           WHERE pcon.oid = con.conparentid AND pcon.conrelid = con.conrelid)"
    } else {
        "con.confrelid = $1 AND NOT EXISTS (SELECT 1 FROM pg_constraint pcon
                                            WHERE pcon.oid = con.conparentid AND pcon.confrelid = con.confrelid)"
    };
    query_foreign_keys(client, filter, &[&oid]).await
}

async fn query_foreign_keys(
    client: &Client,
    filter: &str,
    params: &[&(dyn tokio_postgres::types::ToSql + Sync)],
) -> Result<Vec<ForeignKeyInfo>, AppError> {
    let sql = format!(
        "SELECT con.conname::text, sn.nspname::text, sc.relname::text,
                ARRAY(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                      JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum ORDER BY k.ord),
                tn.nspname::text, tc.relname::text,
                ARRAY(SELECT a.attname::text FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
                      JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum ORDER BY k.ord),
                con.confupdtype::text, con.confdeltype::text
         FROM pg_constraint con
         JOIN pg_class sc ON sc.oid = con.conrelid JOIN pg_namespace sn ON sn.oid = sc.relnamespace
         JOIN pg_class tc ON tc.oid = con.confrelid JOIN pg_namespace tn ON tn.oid = tc.relnamespace
         WHERE con.contype = 'f' AND {filter}
         ORDER BY sn.nspname, sc.relname, con.conname"
    );
    let rows = client.query(&sql, params).await.map_err(db)?;
    rows.iter()
        .map(|r| {
            Ok(ForeignKeyInfo {
                name: get(r, 0)?,
                schema: get(r, 1)?,
                table: get(r, 2)?,
                columns: get(r, 3)?,
                ref_schema: get(r, 4)?,
                ref_table: get(r, 5)?,
                ref_columns: get(r, 6)?,
                on_update: fk_action(&get::<String>(r, 7)?),
                on_delete: fk_action(&get::<String>(r, 8)?),
            })
        })
        .collect()
}

async fn triggers(client: &Client, oid: u32) -> Result<Vec<TriggerInfo>, AppError> {
    let rows = client
        .query(
            "SELECT t.tgname::text, pg_get_triggerdef(t.oid, true), t.tgenabled <> 'D', t.tgtype::int4
             FROM pg_trigger t
             WHERE t.tgrelid = $1 AND NOT t.tgisinternal
             ORDER BY t.tgname",
            &[&oid],
        )
        .await
        .map_err(db)?;
    rows.iter()
        .map(|r| {
            let tgtype: i32 = get(r, 3)?;
            let (timing, events) = trigger_timing_events(tgtype);
            Ok(TriggerInfo { name: get(r, 0)?, timing, events, definition: get(r, 1)?, enabled: get(r, 2)? })
        })
        .collect()
}

/// Decodes `pg_trigger.tgtype` bits (see `catalog/pg_trigger.h`).
pub fn trigger_timing_events(tgtype: i32) -> (String, Vec<String>) {
    const BEFORE: i32 = 1 << 1;
    const INSERT: i32 = 1 << 2;
    const DELETE: i32 = 1 << 3;
    const UPDATE: i32 = 1 << 4;
    const TRUNCATE: i32 = 1 << 5;
    const INSTEAD: i32 = 1 << 6;
    let timing = if tgtype & INSTEAD != 0 {
        "INSTEAD OF"
    } else if tgtype & BEFORE != 0 {
        "BEFORE"
    } else {
        "AFTER"
    };
    let events = [(INSERT, "INSERT"), (UPDATE, "UPDATE"), (DELETE, "DELETE"), (TRUNCATE, "TRUNCATE")]
        .iter()
        .filter(|(bit, _)| tgtype & bit != 0)
        .map(|(_, name)| (*name).to_owned())
        .collect();
    (timing.to_owned(), events)
}

async fn foreign_table(client: &Client, oid: u32) -> Result<Option<ForeignTableDef>, AppError> {
    let row = client
        .query_opt(
            "SELECT s.srvname::text, COALESCE(ft.ftoptions, '{}')::text[]
             FROM pg_foreign_table ft JOIN pg_foreign_server s ON s.oid = ft.ftserver
             WHERE ft.ftrelid = $1",
            &[&oid],
        )
        .await
        .map_err(db)?;
    row.map(|r| Ok(ForeignTableDef { server: get(&r, 0)?, options: get(&r, 1)? })).transpose()
}

async fn sequence(client: &Client, object: &ObjectRef, rel: &Relation) -> Result<String, AppError> {
    let row = client
        .query_one(
            "SELECT format_type(s.seqtypid, NULL), s.seqstart, s.seqincrement, s.seqmin, s.seqmax,
                    s.seqcache, s.seqcycle, o.nspname, o.relname, o.attname, o.deptype
             FROM pg_sequence s
             LEFT JOIN LATERAL (
                 SELECT dn.nspname::text, dc.relname::text, a.attname::text, d.deptype::text
                 FROM pg_depend d
                 JOIN pg_class dc ON dc.oid = d.refobjid
                 JOIN pg_namespace dn ON dn.oid = dc.relnamespace
                 JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
                 WHERE d.classid = 'pg_class'::regclass AND d.objid = s.seqrelid
                   AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
                 LIMIT 1
             ) o ON true
             WHERE s.seqrelid = $1",
            &[&rel.oid],
        )
        .await
        .map_err(db)?;
    let owner_schema: Option<String> = get(&row, 7)?;
    let owner_table: Option<String> = get(&row, 8)?;
    let owner_column: Option<String> = get(&row, 9)?;
    let deptype: Option<String> = get(&row, 10)?;
    let owned_by = match (owner_schema, owner_table, owner_column, deptype) {
        (Some(s), Some(t), Some(c), Some(d)) => Some((s, t, c, d)),
        _ => None,
    };
    Ok(ddl::sequence_ddl(&SequenceDef {
        schema: object.schema.clone(),
        name: object.name.clone(),
        data_type: get(&row, 0)?,
        start: get(&row, 1)?,
        increment: get(&row, 2)?,
        min: get(&row, 3)?,
        max: get(&row, 4)?,
        cache: get(&row, 5)?,
        cycle: get(&row, 6)?,
        owned_by,
        comment: rel.comment.clone(),
    }))
}

async fn relation_details(client: &Client, object: &ObjectRef) -> Result<ObjectDetails, AppError> {
    let rel = resolve_relation(client, object).await?;
    let kind = relkind_to_kind(&rel.relkind).unwrap_or(object.kind);
    let mut d = empty_details(&object.schema, &object.name, kind);
    d.owner = rel.owner.clone();
    d.comment = rel.comment.clone();
    d.row_estimate = rel.row_estimate;
    d.total_bytes = rel.total_bytes;
    d.table_bytes = rel.table_bytes;
    d.index_bytes = rel.index_bytes;

    if kind == ObjectKind::Sequence {
        d.ddl = sequence(client, object, &rel).await?;
        return Ok(d);
    }

    let has_indexes = matches!(kind, ObjectKind::Table | ObjectKind::PartitionedTable | ObjectKind::MaterializedView);
    let has_constraints = matches!(kind, ObjectKind::Table | ObjectKind::PartitionedTable | ObjectKind::ForeignTable);
    let has_triggers = matches!(kind, ObjectKind::Table | ObjectKind::PartitionedTable | ObjectKind::ForeignTable | ObjectKind::View);
    let oid = rel.oid;
    // tokio-postgres pipelines these on the one connection.
    let (cols, pk, idx, cons, fks, refs, trgs, foreign) = tokio::try_join!(
        columns(client, oid),
        async { if has_indexes { primary_key(client, oid).await } else { Ok(Vec::new()) } },
        async { if has_indexes { indexes(client, oid).await } else { Ok(Vec::new()) } },
        async { if has_constraints { constraints(client, oid).await } else { Ok(Vec::new()) } },
        async { if has_constraints { foreign_keys(client, oid, true).await } else { Ok(Vec::new()) } },
        async { if has_indexes { foreign_keys(client, oid, false).await } else { Ok(Vec::new()) } },
        async { if has_triggers { triggers(client, oid).await } else { Ok(Vec::new()) } },
        async { if kind == ObjectKind::ForeignTable { foreign_table(client, oid).await } else { Ok(None) } },
    )?;

    let single_column_fks: BTreeMap<&str, &ForeignKeyInfo> = fks
        .iter()
        .filter(|fk| fk.columns.len() == 1 && fk.ref_columns.len() == 1)
        .map(|fk| (fk.columns[0].as_str(), fk))
        .collect();
    d.columns = cols
        .iter()
        .map(|c| {
            let mut info = c.info.clone();
            info.is_primary_key = pk.contains(&info.name);
            info.foreign_key = single_column_fks.get(info.name.as_str()).map(|fk| ColumnForeignKey {
                constraint: fk.name.clone(),
                schema: fk.ref_schema.clone(),
                table: fk.ref_table.clone(),
                column: fk.ref_columns[0].clone(),
            });
            info
        })
        .collect();
    d.primary_key = pk;

    let index_ddl: Vec<String> = idx.iter().filter(|(_, owned)| !owned).map(|(i, _)| i.definition.clone()).collect();
    let trigger_ddl: Vec<String> = trgs.iter().map(|t| t.definition.clone()).collect();
    let defs: Vec<ColumnDef> = cols.into_iter().map(|c| c.def).collect();

    d.ddl = match kind {
        ObjectKind::View | ObjectKind::MaterializedView => ddl::view_ddl(&ViewDef {
            schema: object.schema.clone(),
            name: object.name.clone(),
            query: rel.view_query.clone().unwrap_or_default(),
            materialized: kind == ObjectKind::MaterializedView,
            populated: rel.populated,
            columns: defs,
            indexes: index_ddl,
            triggers: trigger_ddl,
            comment: rel.comment.clone(),
        }),
        _ => {
            let partition_of = match (&rel.parent, &rel.partition_bound) {
                (Some((schema, name)), Some(bound)) => Some((schema.clone(), name.clone(), bound.clone())),
                _ => None,
            };
            ddl::table_ddl(&TableDef {
                schema: object.schema.clone(),
                name: object.name.clone(),
                columns: defs,
                constraints: cons
                    .iter()
                    .filter(|(_, local)| *local)
                    .map(|(c, _)| (c.name.clone(), c.definition.clone()))
                    .collect(),
                partition_by: rel.partition_key.clone(),
                partition_of,
                foreign,
                indexes: index_ddl,
                triggers: trigger_ddl,
                comment: rel.comment.clone(),
            })
        }
    };
    d.indexes = idx.into_iter().map(|(i, _)| i).collect();
    d.constraints = cons.into_iter().map(|(c, _)| c).collect();
    d.foreign_keys = fks;
    d.referenced_by = refs;
    d.triggers = trgs;
    Ok(d)
}

/// Load the lightweight database graph once so expansion can cross schemas.
/// Include system tables only when explicitly browsing their schema.
pub async fn diagram(client: &Client, schema: &str) -> Result<DiagramCatalog, AppError> {
    let sql = format!(
        "SELECT n.nspname::text, c.relname::text, c.relkind::text,
                has_schema_privilege(n.oid, 'USAGE') AND has_any_column_privilege(c.oid, 'SELECT'),
                ARRAY(SELECT a.attname::text FROM pg_attribute a
                      WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum),
                ARRAY(SELECT format_type(a.atttypid, a.atttypmod) FROM pg_attribute a
                      WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum),
                ARRAY(SELECT a.attname::text FROM pg_constraint pk
                      JOIN pg_attribute a ON a.attrelid = pk.conrelid AND a.attnum = ANY(pk.conkey)
                      WHERE pk.conrelid = c.oid AND pk.contype = 'p')
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind IN ('r', 'p', 'f') AND NOT c.relispartition AND {HIDDEN_SCHEMAS}
           AND (n.nspname = $1 OR n.nspname NOT IN ('pg_catalog', 'information_schema'))
         ORDER BY n.nspname, c.relname"
    );
    let rows = client.query(&sql, &[&schema]).await.map_err(db)?;
    let mut tables = Vec::with_capacity(rows.len());
    for row in &rows {
        let Some(kind) = relkind_to_kind(&get::<String>(row, 2)?) else { continue };
        let names: Vec<String> = get(row, 4)?;
        let types: Vec<String> = get(row, 5)?;
        tables.push(crate::model::DiagramTable {
            schema: get(row, 0)?,
            name: get(row, 1)?,
            kind,
            accessible: get(row, 3)?,
            columns: names.into_iter().zip(types).map(|(name, data_type)| CompletionColumn { name, data_type }).collect(),
            primary_key: get(row, 6)?,
        });
    }
    let foreign_keys = query_foreign_keys(client, "con.conparentid = 0", &[]).await?;
    Ok(DiagramCatalog { tables, foreign_keys })
}

pub async fn completion(client: &Client) -> Result<CompletionCatalog, AppError> {
    let schema_sql = format!(
        "SELECT COALESCE(current_schema()::text, 'public'),
                ARRAY(SELECT n.nspname::text FROM pg_namespace n
                      WHERE {HIDDEN_SCHEMAS} AND n.nspname NOT IN ('pg_catalog', 'information_schema')
                      ORDER BY 1)"
    );
    let relation_sql = format!(
        "SELECT n.nspname::text, c.relname::text, c.relkind::text,
                ARRAY(SELECT a.attname::text FROM pg_attribute a
                      WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum),
                ARRAY(SELECT format_type(a.atttypid, a.atttypmod) FROM pg_attribute a
                      WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum)
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind IN ('r', 'p', 'f', 'v', 'm') AND NOT c.relispartition
           AND {HIDDEN_SCHEMAS} AND n.nspname NOT IN ('pg_catalog', 'information_schema')
         ORDER BY n.nspname, c.relname
         LIMIT {COMPLETION_RELATION_CAP}"
    );
    let (schema_row, relations) =
        tokio::try_join!(client.query_one(&schema_sql, &[]), client.query(&relation_sql, &[])).map_err(db)?;
    let default_schema: String = get(&schema_row, 0)?;
    let names: Vec<String> = get(&schema_row, 1)?;
    let mut by_schema: BTreeMap<String, Vec<CompletionObject>> =
        names.into_iter().map(|n| (n, Vec::new())).collect();
    for r in &relations {
        let schema: String = get(r, 0)?;
        let relkind: String = get(r, 2)?;
        let Some(kind) = relkind_to_kind(&relkind) else { continue };
        let column_names: Vec<String> = get(r, 3)?;
        let column_types: Vec<String> = get(r, 4)?;
        by_schema.entry(schema).or_default().push(CompletionObject {
            name: get(r, 1)?,
            kind,
            columns: column_names
                .into_iter()
                .zip(column_types)
                .map(|(name, data_type)| CompletionColumn { name, data_type })
                .collect(),
        });
    }
    Ok(CompletionCatalog {
        default_schema,
        schemas: by_schema.into_iter().map(|(name, objects)| CompletionSchema { name, objects }).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trigger_bits() {
        // ROW | BEFORE | UPDATE
        assert_eq!(trigger_timing_events(1 | 2 | 16), ("BEFORE".into(), vec!["UPDATE".into()]));
        // AFTER INSERT OR DELETE
        assert_eq!(trigger_timing_events(4 | 8), ("AFTER".into(), vec!["INSERT".into(), "DELETE".into()]));
        // INSTEAD OF INSERT
        assert_eq!(trigger_timing_events(1 | 64 | 4), ("INSTEAD OF".into(), vec!["INSERT".into()]));
        assert_eq!(trigger_timing_events(32).1, vec!["TRUNCATE".to_string()]);
    }

    #[test]
    fn relkinds_and_actions() {
        assert_eq!(relkind_to_kind("m"), Some(ObjectKind::MaterializedView));
        assert_eq!(relkind_to_kind("proc"), Some(ObjectKind::Procedure));
        assert_eq!(relkind_to_kind("i"), None);
        assert_eq!(fk_action("c"), "CASCADE");
        assert_eq!(fk_action("a"), "NO ACTION");
    }
}
