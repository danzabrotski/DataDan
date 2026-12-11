//! Identifier quoting and readable DDL text built from catalog data.
//! Server-side `pg_get_*def` functions supply the hard parts (constraint,
//! index, trigger, view and function definitions); this module assembles them.

/// Keywords that can't be used as a bare column/table name (reserved,
/// col-name and type-func-name categories of PostgreSQL 16/17).
const NON_UNRESERVED: &[&str] = &[
    // reserved
    "all", "analyse", "analyze", "and", "any", "array", "as", "asc", "asymmetric", "both", "case",
    "cast", "check", "collate", "column", "constraint", "create", "current_catalog", "current_date",
    "current_role", "current_time", "current_timestamp", "current_user", "default", "deferrable",
    "desc", "distinct", "do", "else", "end", "except", "false", "fetch", "for", "foreign", "from",
    "grant", "group", "having", "in", "initially", "intersect", "into", "lateral", "leading",
    "limit", "localtime", "localtimestamp", "not", "null", "offset", "on", "only", "or", "order",
    "placing", "primary", "references", "returning", "select", "session_user", "some", "symmetric",
    "system_user", "table", "then", "to", "trailing", "true", "union", "unique", "user", "using",
    "variadic", "when", "where", "window", "with",
    // col_name
    "between", "bigint", "bit", "boolean", "char", "character", "coalesce", "dec", "decimal",
    "exists", "extract", "float", "greatest", "grouping", "inout", "int", "integer", "interval",
    "json", "json_array", "json_arrayagg", "json_exists", "json_object", "json_objectagg",
    "json_query", "json_scalar", "json_serialize", "json_table", "json_value", "least",
    "merge_action", "national", "nchar", "none", "normalize", "nullif", "numeric", "out",
    "overlay", "position", "precision", "real", "row", "setof", "smallint", "substring", "time",
    "timestamp", "treat", "trim", "values", "varchar", "xmlattributes", "xmlconcat", "xmlelement",
    "xmlexists", "xmlforest", "xmlnamespaces", "xmlparse", "xmlpi", "xmlroot", "xmlserialize",
    "xmltable",
    // type_func_name
    "authorization", "binary", "collation", "concurrently", "cross", "current_schema", "freeze",
    "full", "ilike", "inner", "is", "isnull", "join", "left", "like", "natural", "notnull", "outer",
    "overlaps", "right", "similar", "tablesample", "verbose",
];

/// Quotes an identifier the way PostgreSQL's `quote_ident` does: only when it
/// isn't all lowercase letters, digits and underscores, or is a keyword.
pub fn quote_ident(ident: &str) -> String {
    let safe = ident
        .bytes()
        .next()
        .is_some_and(|c| c.is_ascii_lowercase() || c == b'_')
        && ident.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
        && !NON_UNRESERVED.contains(&ident);
    if safe {
        ident.to_owned()
    } else {
        format!("\"{}\"", ident.replace('"', "\"\""))
    }
}

/// `schema.name`, each part quoted as needed.
pub fn qualify(schema: &str, name: &str) -> String {
    format!("{}.{}", quote_ident(schema), quote_ident(name))
}

/// A standard SQL string literal (`standard_conforming_strings` is on).
pub fn quote_literal(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

fn ensure_semicolon(statement: &str) -> String {
    let trimmed = statement.trim_end();
    if trimmed.ends_with(';') { trimmed.to_owned() } else { format!("{trimmed};") }
}

fn comment_on(object: &str, target: &str, comment: &str) -> String {
    format!("COMMENT ON {object} {target} IS {};", quote_literal(comment))
}

/// One column of a table definition.
#[derive(Debug, Clone, Default)]
pub struct ColumnDef {
    pub name: String,
    pub data_type: String,
    /// Already-quoted collation when it differs from the type's default.
    pub collation: Option<String>,
    pub default: Option<String>,
    pub not_null: bool,
    /// `a` (ALWAYS) or `d` (BY DEFAULT) for identity columns.
    pub identity: Option<char>,
    /// The expression of a generated column.
    pub generated: Option<String>,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct ForeignTableDef {
    pub server: String,
    /// `key=value` pairs from `pg_foreign_table.ftoptions`.
    pub options: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct TableDef {
    pub schema: String,
    pub name: String,
    pub columns: Vec<ColumnDef>,
    /// `(name, pg_get_constraintdef)` of local constraints.
    pub constraints: Vec<(String, String)>,
    /// `pg_get_partkeydef` of a partitioned table.
    pub partition_by: Option<String>,
    /// `(parent schema, parent name, bound)` of a partition.
    pub partition_of: Option<(String, String, String)>,
    pub foreign: Option<ForeignTableDef>,
    /// `pg_get_indexdef` of indexes that don't back a constraint.
    pub indexes: Vec<String>,
    /// `pg_get_triggerdef` of user triggers.
    pub triggers: Vec<String>,
    pub comment: Option<String>,
}

fn column_line(c: &ColumnDef) -> String {
    let mut line = format!("    {} {}", quote_ident(&c.name), c.data_type);
    if let Some(collation) = &c.collation {
        line.push_str(&format!(" COLLATE {collation}"));
    }
    match (c.identity, &c.generated, &c.default) {
        (Some('a'), _, _) => line.push_str(" GENERATED ALWAYS AS IDENTITY"),
        (Some(_), _, _) => line.push_str(" GENERATED BY DEFAULT AS IDENTITY"),
        (None, Some(expr), _) => line.push_str(&format!(" GENERATED ALWAYS AS ({expr}) STORED")),
        (None, None, Some(default)) => line.push_str(&format!(" DEFAULT {default}")),
        (None, None, None) => {}
    }
    if c.not_null {
        line.push_str(" NOT NULL");
    }
    line
}

fn options_clause(options: &[String]) -> String {
    let parts: Vec<String> = options
        .iter()
        .map(|o| match o.split_once('=') {
            Some((k, v)) => format!("{} {}", quote_ident(k), quote_literal(v)),
            None => quote_ident(o),
        })
        .collect();
    format!("OPTIONS ({})", parts.join(", "))
}

fn trailing_statements(out: &mut Vec<String>, indexes: &[String], triggers: &[String]) {
    out.extend(indexes.iter().map(|d| ensure_semicolon(d)));
    out.extend(triggers.iter().map(|d| ensure_semicolon(d)));
}

fn column_comments(out: &mut Vec<String>, qualified: &str, columns: &[ColumnDef]) {
    for c in columns {
        if let Some(comment) = &c.comment {
            out.push(comment_on("COLUMN", &format!("{qualified}.{}", quote_ident(&c.name)), comment));
        }
    }
}

/// CREATE TABLE (or FOREIGN TABLE / PARTITION OF) plus indexes, triggers and comments.
pub fn table_ddl(t: &TableDef) -> String {
    let qualified = qualify(&t.schema, &t.name);
    let mut statements = Vec::new();
    let mut create = String::new();
    if let Some((parent_schema, parent, bound)) = &t.partition_of {
        create.push_str(&format!(
            "CREATE TABLE {qualified} PARTITION OF {}\n    {bound}",
            qualify(parent_schema, parent)
        ));
    } else {
        let keyword = if t.foreign.is_some() { "FOREIGN TABLE" } else { "TABLE" };
        create.push_str(&format!("CREATE {keyword} {qualified} (\n"));
        let mut lines: Vec<String> = t.columns.iter().map(column_line).collect();
        lines.extend(
            t.constraints
                .iter()
                .map(|(name, def)| format!("    CONSTRAINT {} {def}", quote_ident(name))),
        );
        create.push_str(&lines.join(",\n"));
        create.push_str("\n)");
    }
    if let Some(key) = &t.partition_by {
        create.push_str(&format!("\nPARTITION BY {key}"));
    }
    if let Some(foreign) = &t.foreign {
        create.push_str(&format!("\nSERVER {}", quote_ident(&foreign.server)));
        if !foreign.options.is_empty() {
            create.push_str(&format!("\n{}", options_clause(&foreign.options)));
        }
    }
    create.push(';');
    statements.push(create);
    trailing_statements(&mut statements, &t.indexes, &t.triggers);
    let object = if t.foreign.is_some() { "FOREIGN TABLE" } else { "TABLE" };
    if let Some(comment) = &t.comment {
        statements.push(comment_on(object, &qualified, comment));
    }
    column_comments(&mut statements, &qualified, &t.columns);
    statements.join("\n\n") + "\n"
}

#[derive(Debug, Clone, Default)]
pub struct ViewDef {
    pub schema: String,
    pub name: String,
    /// `pg_get_viewdef(oid, true)`.
    pub query: String,
    pub materialized: bool,
    pub populated: bool,
    pub columns: Vec<ColumnDef>,
    pub indexes: Vec<String>,
    pub triggers: Vec<String>,
    pub comment: Option<String>,
}

/// CREATE OR REPLACE VIEW / CREATE MATERIALIZED VIEW with indexes and comments.
pub fn view_ddl(v: &ViewDef) -> String {
    let qualified = qualify(&v.schema, &v.name);
    // pg_get_viewdef indents relative to its leading space; keep it.
    let query = v.query.trim_end().trim_end_matches(';').trim_end();
    let mut statements = Vec::new();
    if v.materialized {
        let data = if v.populated { "WITH DATA" } else { "WITH NO DATA" };
        statements.push(format!("CREATE MATERIALIZED VIEW {qualified} AS\n{query}\n{data};"));
    } else {
        statements.push(format!("CREATE OR REPLACE VIEW {qualified} AS\n{query};"));
    }
    trailing_statements(&mut statements, &v.indexes, &v.triggers);
    let object = if v.materialized { "MATERIALIZED VIEW" } else { "VIEW" };
    if let Some(comment) = &v.comment {
        statements.push(comment_on(object, &qualified, comment));
    }
    column_comments(&mut statements, &qualified, &v.columns);
    statements.join("\n\n") + "\n"
}

#[derive(Debug, Clone, Default)]
pub struct SequenceDef {
    pub schema: String,
    pub name: String,
    pub data_type: String,
    pub start: i64,
    pub increment: i64,
    pub min: i64,
    pub max: i64,
    pub cache: i64,
    pub cycle: bool,
    /// `(schema, table, column, deptype)` of the owning column.
    pub owned_by: Option<(String, String, String, String)>,
    pub comment: Option<String>,
}

pub fn sequence_ddl(s: &SequenceDef) -> String {
    let qualified = qualify(&s.schema, &s.name);
    let mut statements = Vec::new();
    let mut create = String::new();
    if let Some((schema, table, column, deptype)) = &s.owned_by
        && deptype == "i"
    {
        create.push_str(&format!(
            "-- Backs the identity column {}.{}; it is created with the table.\n",
            qualify(schema, table),
            quote_ident(column)
        ));
    }
    create.push_str(&format!(
        "CREATE SEQUENCE {qualified}\n    AS {}\n    START WITH {}\n    INCREMENT BY {}\n    MINVALUE {}\n    MAXVALUE {}\n    CACHE {}\n    {};",
        s.data_type,
        s.start,
        s.increment,
        s.min,
        s.max,
        s.cache,
        if s.cycle { "CYCLE" } else { "NO CYCLE" }
    ));
    statements.push(create);
    if let Some((schema, table, column, deptype)) = &s.owned_by
        && deptype == "a"
    {
        statements.push(format!(
            "ALTER SEQUENCE {qualified} OWNED BY {}.{};",
            qualify(schema, table),
            quote_ident(column)
        ));
    }
    if let Some(comment) = &s.comment {
        statements.push(comment_on("SEQUENCE", &qualified, comment));
    }
    statements.join("\n\n") + "\n"
}

pub fn enum_ddl(schema: &str, name: &str, labels: &[String], comment: Option<&str>) -> String {
    let qualified = qualify(schema, name);
    let values: Vec<String> = labels.iter().map(|l| format!("    {}", quote_literal(l))).collect();
    let mut out = format!("CREATE TYPE {qualified} AS ENUM (\n{}\n);", values.join(",\n"));
    if let Some(comment) = comment {
        out.push_str("\n\n");
        out.push_str(&comment_on("TYPE", &qualified, comment));
    }
    out + "\n"
}

/// `pg_get_functiondef` output plus a comment.
pub fn routine_ddl(
    definition: &str,
    procedure: bool,
    schema: &str,
    name: &str,
    signature: &str,
    comment: Option<&str>,
) -> String {
    let mut out = ensure_semicolon(definition);
    if let Some(comment) = comment {
        let object = if procedure { "PROCEDURE" } else { "FUNCTION" };
        out.push_str("\n\n");
        out.push_str(&comment_on(object, &format!("{}({signature})", qualify(schema, name)), comment));
    }
    out + "\n"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoting_follows_quote_ident() {
        assert_eq!(quote_ident("orders"), "orders");
        assert_eq!(quote_ident("_x1"), "_x1");
        assert_eq!(quote_ident("Orders"), "\"Orders\"");
        assert_eq!(quote_ident("order"), "\"order\"");
        assert_eq!(quote_ident("user"), "\"user\"");
        assert_eq!(quote_ident("left"), "\"left\"");
        assert_eq!(quote_ident("int"), "\"int\"");
        assert_eq!(quote_ident("name"), "name");
        assert_eq!(quote_ident("1abc"), "\"1abc\"");
        assert_eq!(quote_ident("a b"), "\"a b\"");
        assert_eq!(quote_ident("a$"), "\"a$\"");
        assert_eq!(quote_ident("say \"hi\""), "\"say \"\"hi\"\"\"");
        assert_eq!(quote_ident(""), "\"\"");
        assert_eq!(quote_ident("café"), "\"café\"");
        assert_eq!(qualify("Mixed Case", "select"), "\"Mixed Case\".\"select\"");
        assert_eq!(quote_literal("it's"), "'it''s'");
    }

    #[test]
    fn table_ddl_has_columns_constraints_and_extras() {
        let t = TableDef {
            schema: "shop".into(),
            name: "Order".into(),
            columns: vec![
                ColumnDef { name: "id".into(), data_type: "bigint".into(), identity: Some('a'), not_null: true, ..Default::default() },
                ColumnDef { name: "total".into(), data_type: "numeric(12,2)".into(), default: Some("0".into()), not_null: true, comment: Some("Gross".into()), ..Default::default() },
                ColumnDef { name: "with tax".into(), data_type: "numeric".into(), generated: Some("(total * 1.2)".into()), ..Default::default() },
                ColumnDef { name: "code".into(), data_type: "text".into(), collation: Some("pg_catalog.\"C\"".into()), ..Default::default() },
            ],
            constraints: vec![("Order_pkey".into(), "PRIMARY KEY (id)".into())],
            partition_by: Some("RANGE (id)".into()),
            indexes: vec!["CREATE INDEX x ON shop.\"Order\" USING btree (total)".into()],
            triggers: vec!["CREATE TRIGGER t BEFORE UPDATE ON shop.\"Order\" FOR EACH ROW EXECUTE FUNCTION f()".into()],
            comment: Some("It's orders".into()),
            ..Default::default()
        };
        let ddl = table_ddl(&t);
        let expected = "CREATE TABLE shop.\"Order\" (\n    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,\n    total numeric(12,2) DEFAULT 0 NOT NULL,\n    \"with tax\" numeric GENERATED ALWAYS AS ((total * 1.2)) STORED,\n    code text COLLATE pg_catalog.\"C\",\n    CONSTRAINT \"Order_pkey\" PRIMARY KEY (id)\n)\nPARTITION BY RANGE (id);\n\nCREATE INDEX x ON shop.\"Order\" USING btree (total);\n\nCREATE TRIGGER t BEFORE UPDATE ON shop.\"Order\" FOR EACH ROW EXECUTE FUNCTION f();\n\nCOMMENT ON TABLE shop.\"Order\" IS 'It''s orders';\n\nCOMMENT ON COLUMN shop.\"Order\".total IS 'Gross';\n";
        assert_eq!(ddl, expected);
    }

    #[test]
    fn partition_and_foreign_tables() {
        let p = TableDef {
            schema: "s".into(),
            name: "e_2025".into(),
            partition_of: Some(("s".into(), "e".into(), "FOR VALUES FROM ('2025-01-01') TO ('2026-01-01')".into())),
            ..Default::default()
        };
        assert_eq!(table_ddl(&p), "CREATE TABLE s.e_2025 PARTITION OF s.e\n    FOR VALUES FROM ('2025-01-01') TO ('2026-01-01');\n");
        let f = TableDef {
            schema: "s".into(),
            name: "remote".into(),
            columns: vec![ColumnDef { name: "id".into(), data_type: "integer".into(), ..Default::default() }],
            foreign: Some(ForeignTableDef { server: "Remote Srv".into(), options: vec!["table_name=t".into()] }),
            ..Default::default()
        };
        assert_eq!(table_ddl(&f), "CREATE FOREIGN TABLE s.remote (\n    id integer\n)\nSERVER \"Remote Srv\"\nOPTIONS (table_name 't');\n");
    }

    #[test]
    fn views_sequences_enums_routines() {
        let v = ViewDef { schema: "s".into(), name: "v".into(), query: " SELECT 1;".into(), ..Default::default() };
        assert_eq!(view_ddl(&v), "CREATE OR REPLACE VIEW s.v AS\n SELECT 1;\n");
        let m = ViewDef { materialized: true, populated: false, indexes: vec!["CREATE UNIQUE INDEX i ON s.m USING btree (a)".into()], name: "m".into(), ..v };
        assert_eq!(view_ddl(&m), "CREATE MATERIALIZED VIEW s.m AS\n SELECT 1\nWITH NO DATA;\n\nCREATE UNIQUE INDEX i ON s.m USING btree (a);\n");
        let s = SequenceDef {
            schema: "s".into(), name: "seq".into(), data_type: "bigint".into(), start: 1000, increment: 5,
            min: 1, max: i64::MAX, cache: 1, cycle: false,
            owned_by: Some(("s".into(), "t".into(), "id".into(), "a".into())), comment: None,
        };
        let ddl = sequence_ddl(&s);
        assert!(ddl.starts_with("CREATE SEQUENCE s.seq\n    AS bigint\n    START WITH 1000\n    INCREMENT BY 5\n"));
        assert!(ddl.contains("NO CYCLE;\n\nALTER SEQUENCE s.seq OWNED BY s.t.id;"));
        assert_eq!(
            enum_ddl("s", "mood", &["ok".into(), "it's".into()], Some("Moods")),
            "CREATE TYPE s.mood AS ENUM (\n    'ok',\n    'it''s'\n);\n\nCOMMENT ON TYPE s.mood IS 'Moods';\n"
        );
        assert_eq!(
            routine_ddl("CREATE OR REPLACE PROCEDURE s.p(a integer)\n LANGUAGE sql\nAS $p$ SELECT 1 $p$\n", true, "s", "p", "a integer", Some("Doc")),
            "CREATE OR REPLACE PROCEDURE s.p(a integer)\n LANGUAGE sql\nAS $p$ SELECT 1 $p$;\n\nCOMMENT ON PROCEDURE s.p(a integer) IS 'Doc';\n"
        );
    }
}
