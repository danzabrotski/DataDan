//! Public v1 projections. Keep desktop IPC structures off the wire.
use crate::error::{Failure, LIMIT};
use datadan_core::model::{ForeignKeyInfo, ObjectDetails, ObjectKind};
use datadan_core::operations::{MAX_BYTES, MAX_ROWS, Response};
use serde_json::{Value, json};

fn clean(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}') {
            out.extend(c.escape_default())
        } else {
            out.push(c)
        }
    }
    out
}

fn cell(v: &Value) -> String {
    match v {
        Value::Null => "NULL".into(),
        Value::String(s) => clean(s),
        _ => clean(&v.to_string()),
    }
}

fn table(headers: &[String], rows: &[Vec<String>], truncated: bool, limit: usize) -> Result<Vec<u8>, Failure> {
    let widths: Vec<_> = headers
        .iter()
        .enumerate()
        .map(|(i, h)| {
            rows.iter()
                .map(|r| r[i].chars().count())
                .max()
                .unwrap_or(0)
                .max(h.chars().count())
                .min(48)
        })
        .collect();
    let mut out = String::new();
    for row in std::iter::once(headers).chain(rows.iter().map(Vec::as_slice)) {
        for (i, s) in row.iter().enumerate() {
            if i > 0 {
                out.push_str("  ")
            }
            out.push_str(s);
            if i + 1 < row.len() {
                out.extend(std::iter::repeat_n(' ', widths[i].saturating_sub(s.chars().count())))
            }
            if out.len() > limit {
                return Err(LIMIT);
            }
        }
        out.push('\n');
    }
    out.push_str(&format!(
        "{} row{}{}\n",
        rows.len(),
        if rows.len() == 1 { "" } else { "s" },
        if truncated { " (truncated)" } else { "" }
    ));
    if out.len() > limit {
        return Err(LIMIT);
    }
    Ok(out.into_bytes())
}

fn encode(value: Value, limit: usize) -> Result<Vec<u8>, Failure> {
    let mut out = value.to_string().into_bytes();
    out.push(b'\n');
    if out.len() > limit {
        return Err(LIMIT);
    }
    Ok(out)
}

pub fn list(name: &str, fields: &[&str], mut items: Vec<Value>, json: bool) -> Result<Vec<u8>, Failure> {
    let truncated = items.len() > MAX_ROWS;
    items.truncate(MAX_ROWS);
    if json {
        return encode(
            json!({"version":1,"rowCount":items.len(),"truncated":truncated,(name):items}),
            MAX_BYTES,
        );
    }
    let headers = fields.iter().map(|f| f.to_string()).collect::<Vec<_>>();
    let rows = items
        .iter()
        .map(|v| fields.iter().map(|f| cell(&v[f])).collect())
        .collect::<Vec<_>>();
    table(&headers, &rows, truncated, MAX_BYTES)
}

fn kind(k: ObjectKind) -> &'static str {
    match k {
        ObjectKind::Table => "table",
        ObjectKind::PartitionedTable => "partitionedTable",
        ObjectKind::ForeignTable => "foreignTable",
        ObjectKind::View => "view",
        ObjectKind::MaterializedView => "materializedView",
        ObjectKind::Function => "function",
        ObjectKind::Procedure => "procedure",
        ObjectKind::Enum => "enum",
        ObjectKind::Sequence => "sequence",
    }
}

fn relationship(f: &ForeignKeyInfo, direction: &str) -> Value {
    json!({"direction":direction,"name":f.name,"schema":f.schema,"table":f.table,"columns":f.columns,
        "refSchema":f.ref_schema,"refTable":f.ref_table,"refColumns":f.ref_columns,"onDelete":f.on_delete,"onUpdate":f.on_update})
}

pub enum View {
    Default,
    Indexes,
    Relationships,
}

fn details(d: ObjectDetails, view: View, json: bool) -> Result<Vec<u8>, Failure> {
    let indexes=d.indexes.iter().map(|i|json!({"name":i.name,"columns":i.columns,"unique":i.is_unique,"primary":i.is_primary,"definition":i.definition})).collect::<Vec<_>>();
    let relationships = d
        .foreign_keys
        .iter()
        .map(|f| relationship(f, "outgoing"))
        .chain(d.referenced_by.iter().map(|f| relationship(f, "incoming")))
        .collect::<Vec<_>>();
    let keys = &[
        "direction",
        "name",
        "schema",
        "table",
        "columns",
        "refSchema",
        "refTable",
        "refColumns",
    ];
    let index_fields = &["name", "unique", "definition"];
    match view {
        View::Indexes => return list("indexes", index_fields, indexes, json),
        View::Relationships => return list("relationships", keys, relationships, json),
        View::Default => {}
    }
    let columns=d.columns.iter().map(|c|json!({"name":c.name,"type":c.data_type,"nullable":c.nullable,"primary":c.is_primary_key,"default":c.default})).collect::<Vec<_>>();
    if json {
        return encode(
            json!({"version":1,"schema":d.schema,"name":d.name,"kind":kind(d.kind),"columns":columns,
        "primaryKey":d.primary_key,"indexes":indexes,"relationships":relationships,"ddl":d.ddl,"rowCount":columns.len(),"truncated":false}),
            MAX_BYTES,
        );
    }
    let mut out = format!("{}.{} ({})\n", clean(&d.schema), clean(&d.name), kind(d.kind)).into_bytes();
    out.extend(list(
        "columns",
        &["name", "type", "nullable", "primary", "default"],
        columns,
        false,
    )?);
    if !indexes.is_empty() {
        out.extend(list("indexes", index_fields, indexes, false)?)
    }
    if !relationships.is_empty() {
        out.extend(list("relationships", keys, relationships, false)?)
    }
    out.extend(format!("{}\n", clean(&d.ddl)).into_bytes());
    if out.len() > MAX_BYTES {
        return Err(LIMIT);
    }
    Ok(out)
}

pub fn render(response: Response, view: View, json: bool, limit: usize) -> Result<Vec<u8>, Failure> {
    match response {
        Response::Schemas(s) => list(
            "schemas",
            &["name", "system"],
            s.iter().map(|s| json!({"name":s.name,"system":s.is_system})).collect(),
            json,
        ),
        Response::Objects(o) => list(
            "objects",
            &["schema", "name", "kind", "signature"],
            o.iter()
                .map(|o| json!({"schema":o.schema,"name":o.name,"kind":kind(o.kind),"signature":o.signature}))
                .collect(),
            json,
        ),
        Response::Details(d) => details(*d, view, json),
        Response::Query(q) => {
            let columns = q
                .columns
                .iter()
                .map(|c| json!({"name":c.name,"type":c.type_name}))
                .collect::<Vec<_>>();
            let names = q.columns.iter().map(|c| clean(&c.name)).collect::<Vec<_>>();
            let rows = if json {
                vec![]
            } else {
                q.rows
                    .iter()
                    .map(|r| {
                        r.iter()
                            .map(|v| v.as_deref().map(clean).unwrap_or_else(|| "NULL".into()))
                            .collect()
                    })
                    .collect::<Vec<Vec<_>>>()
            };
            let build = |n: usize| {
                let truncated = q.truncated || n < q.rows.len();
                if json {
                    encode(
                        json!({"version":1,"columns":columns,"rows":&q.rows[..n],"rowCount":n,"truncated":truncated}),
                        limit,
                    )
                } else {
                    table(&names, &rows[..n], truncated, limit)
                }
            };
            // Account for JSON escaping and table padding before writing anything.
            if let Ok(out) = build(q.rows.len()) {
                return Ok(out);
            }
            if q.rows.len() < 2 {
                return Err(LIMIT);
            }
            let mut low = 1;
            let mut high = q.rows.len();
            while low + 1 < high {
                let mid = (low + high) / 2;
                if build(mid).is_ok() { low = mid } else { high = mid }
            }
            build(low)
        }
    }
}
