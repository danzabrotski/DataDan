//! Schema explorer: databases, schemas, objects, details and DDL for a small
//! fixture schema (tables, FKs both ways and across schemas, views, a
//! materialized view, enums, functions, a procedure, sequences, partitions).

mod common;

use common::*;
use datadan_lib::error::ErrorKind;
use datadan_lib::model::*;

const FIXTURE: &str = r#"
CREATE SCHEMA crm;
CREATE SCHEMA shop;
CREATE SCHEMA "Mixed Case";
COMMENT ON SCHEMA shop IS 'Orders and products';
CREATE TYPE shop.order_status AS ENUM ('new', 'paid', 'shipped', 'it''s done');
COMMENT ON TYPE shop.order_status IS 'Lifecycle of an order';
CREATE TABLE crm.customers (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email text NOT NULL UNIQUE,
    "Display Name" text,
    created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE crm.customers IS 'People who buy things';
COMMENT ON COLUMN crm.customers.email IS 'Login e-mail';
CREATE TABLE shop.orders (
    id bigserial PRIMARY KEY,
    customer_id bigint NOT NULL REFERENCES crm.customers (id) ON DELETE CASCADE,
    status shop.order_status NOT NULL DEFAULT 'new',
    total numeric(12,2) NOT NULL CHECK (total >= 0),
    total_with_tax numeric(12,2) GENERATED ALWAYS AS (total * 1.2) STORED,
    updated_at timestamptz
);
CREATE INDEX orders_customer_idx ON shop.orders (customer_id);
CREATE INDEX orders_open_idx ON shop.orders (status, customer_id) WHERE status <> 'shipped';
CREATE TABLE shop.order_lines (
    order_id bigint NOT NULL REFERENCES shop.orders (id),
    line_no int NOT NULL,
    sku text NOT NULL,
    qty int NOT NULL DEFAULT 1,
    PRIMARY KEY (order_id, line_no)
);
CREATE TABLE shop.shipments (
    id serial PRIMARY KEY,
    order_id bigint NOT NULL,
    line_no int NOT NULL,
    CONSTRAINT shipments_line_fkey FOREIGN KEY (order_id, line_no)
        REFERENCES shop.order_lines (order_id, line_no) ON UPDATE CASCADE ON DELETE RESTRICT
);
CREATE FUNCTION shop.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
CREATE TRIGGER orders_touch BEFORE UPDATE ON shop.orders
    FOR EACH ROW EXECUTE FUNCTION shop.touch_updated_at();
CREATE VIEW shop.open_orders AS SELECT id, customer_id, total FROM shop.orders WHERE status <> 'shipped';
COMMENT ON VIEW shop.open_orders IS 'Orders not shipped yet';
CREATE MATERIALIZED VIEW shop.customer_totals AS
    SELECT customer_id, sum(total) AS total FROM shop.orders GROUP BY customer_id;
CREATE UNIQUE INDEX customer_totals_customer_idx ON shop.customer_totals (customer_id);
CREATE SEQUENCE shop.invoice_seq START 1000 INCREMENT 5;
CREATE FUNCTION shop.order_count(p_customer bigint) RETURNS bigint LANGUAGE sql STABLE
    AS $$ SELECT count(*) FROM shop.orders WHERE customer_id = p_customer $$;
CREATE FUNCTION shop.order_count(p_customer bigint, p_status shop.order_status) RETURNS bigint LANGUAGE sql STABLE
    AS $$ SELECT count(*) FROM shop.orders WHERE customer_id = p_customer AND status = p_status $$;
COMMENT ON FUNCTION shop.order_count(bigint, shop.order_status) IS 'Orders of a customer in a status';
CREATE PROCEDURE shop.archive_orders(p_before timestamptz) LANGUAGE sql
    AS $$ DELETE FROM shop.orders WHERE updated_at < p_before $$;
CREATE TABLE shop.events (id bigint NOT NULL, at date NOT NULL, payload jsonb) PARTITION BY RANGE (at);
CREATE TABLE shop.events_2025 PARTITION OF shop.events FOR VALUES FROM ('2025-01-01') TO ('2026-01-01');
CREATE TABLE "Mixed Case"."order" ("select" int PRIMARY KEY, "Camel" text, plain text);
INSERT INTO crm.customers (email) SELECT 'c' || g || '@example.com' FROM generate_series(1, 50) g;
INSERT INTO shop.orders (customer_id, total) SELECT (g % 50) + 1, g FROM generate_series(1, 200) g;
INSERT INTO shop.events SELECT g, date '2025-01-01' + g % 300, '{}' FROM generate_series(1, 1000) g;
REFRESH MATERIALIZED VIEW shop.customer_totals;
ANALYZE;
-- Rows written after the last ANALYZE, and a table never analyzed: row counts
-- must follow them, not the stale planner estimate (reltuples).
CREATE TABLE crm.notes (id int);
INSERT INTO crm.customers (email) SELECT 'late' || g || '@example.com' FROM generate_series(1, 20) g;
INSERT INTO crm.notes SELECT generate_series(1, 30);
SELECT pg_stat_force_next_flush();
"#;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn catalog() {
    let pg = start(Server::Ssl).await;
    exec(pg.port, FIXTURE).await;
    let port = pg.port;
    run_cases(vec![
        case!(databases_and_schemas, port),
        case!(objects_of_a_schema, port),
        case!(table_details, port),
        case!(diagram_catalog, port),
        case!(foreign_keys_both_ways, port),
        case!(identity_comments_and_quoting, port),
        case!(views_and_materialized_views, port),
        case!(enums_functions_procedures_sequences, port),
        case!(partitioned_tables, port),
        case!(row_counts_follow_writes_after_analyze, port),
        case!(completion_names, port),
        case!(missing_objects, port),
    ])
    .await;
    drop(pg);
}

async fn open(port: u16) -> (Ctx, SessionInfo) {
    let c = ctx(port);
    let session = c.session("cat", SslMode::Prefer, false).await;
    (c, session)
}

async fn details(c: &Ctx, s: &SessionInfo, schema: &str, name: &str, kind: ObjectKind, signature: Option<&str>) -> ObjectDetails {
    c.core
        .catalog_details(CatalogDetailsRequest {
            session_id: s.session_id.clone(),
            schema: schema.into(),
            name: name.into(),
            kind,
            signature: signature.map(str::to_owned),
        })
        .await
        .unwrap_or_else(|e| panic!("details of {schema}.{name}: {e:?}"))
}

fn column<'a>(d: &'a ObjectDetails, name: &str) -> &'a ColumnInfo {
    d.columns.iter().find(|c| c.name == name).unwrap_or_else(|| panic!("column {name}"))
}

fn assert_contains(haystack: &str, needle: &str) {
    assert!(haystack.contains(needle), "expected to find:\n{needle}\nin:\n{haystack}");
}

async fn databases_and_schemas(port: u16) {
    let (c, s) = open(port).await;
    let dbs = c.core.catalog_databases(SessionRequest { session_id: s.session_id.clone() }).await.unwrap();
    let app = dbs.iter().find(|d| d.name == DB).unwrap();
    assert!(app.is_current);
    assert!(app.size_bytes.unwrap() > 0);
    assert!(dbs.iter().any(|d| d.name == "postgres" && !d.is_current));
    assert!(!dbs.iter().any(|d| d.name.starts_with("template")));

    let schemas = c.core.catalog_schemas(SessionRequest { session_id: s.session_id.clone() }).await.unwrap();
    let find = |n: &str| schemas.iter().find(|x| x.name == n);
    assert!(!find("shop").unwrap().is_system);
    assert_eq!(find("shop").unwrap().comment.as_deref(), Some("Orders and products"));
    assert_eq!(find("shop").unwrap().owner.as_deref(), Some(USER));
    assert!(find("Mixed Case").is_some());
    assert!(find("public").is_some());
    assert!(find("pg_catalog").unwrap().is_system);
    assert!(find("information_schema").unwrap().is_system);
    assert!(!schemas.iter().any(|x| x.name.starts_with("pg_toast") || x.name.starts_with("pg_temp")));
    // User schemas come before system schemas.
    let first_system = schemas.iter().position(|x| x.is_system).unwrap();
    assert!(schemas[..first_system].iter().all(|x| !x.is_system));
}

async fn objects_of_a_schema(port: u16) {
    let (c, s) = open(port).await;
    let objects = c
        .core
        .catalog_objects(CatalogObjectsRequest { session_id: s.session_id.clone(), schema: "shop".into() })
        .await
        .unwrap();
    let listed: Vec<(ObjectKind, &str)> = objects.iter().map(|o| (o.kind, o.name.as_str())).collect();
    assert_eq!(
        listed,
        vec![
            (ObjectKind::Table, "order_lines"),
            (ObjectKind::Table, "orders"),
            (ObjectKind::Table, "shipments"),
            (ObjectKind::PartitionedTable, "events"),
            (ObjectKind::View, "open_orders"),
            (ObjectKind::MaterializedView, "customer_totals"),
            (ObjectKind::Function, "order_count"),
            (ObjectKind::Function, "order_count"),
            (ObjectKind::Function, "touch_updated_at"),
            (ObjectKind::Procedure, "archive_orders"),
            (ObjectKind::Sequence, "invoice_seq"),
            (ObjectKind::Sequence, "orders_id_seq"),
            (ObjectKind::Sequence, "shipments_id_seq"),
            (ObjectKind::Enum, "order_status"),
        ],
        "partitions are hidden; kinds then names"
    );
    let orders = objects.iter().find(|o| o.name == "orders").unwrap();
    assert_eq!(orders.row_estimate, Some(200));
    assert_eq!(orders.signature, None);
    let events = objects.iter().find(|o| o.name == "events").unwrap();
    assert_eq!(events.row_estimate, Some(1000), "sum of leaf partitions");
    let view = objects.iter().find(|o| o.name == "open_orders").unwrap();
    assert_eq!(view.row_estimate, None);
    assert_eq!(view.comment.as_deref(), Some("Orders not shipped yet"));
    let signatures: Vec<Option<&str>> =
        objects.iter().filter(|o| o.name == "order_count").map(|o| o.signature.as_deref()).collect();
    assert_eq!(signatures, vec![Some("p_customer bigint"), Some("p_customer bigint, p_status shop.order_status")]);
    let procedure = objects.iter().find(|o| o.kind == ObjectKind::Procedure).unwrap();
    assert_eq!(procedure.signature.as_deref(), Some("IN p_before timestamp with time zone"));
}

async fn table_details(port: u16) {
    let (c, s) = open(port).await;
    let d = details(&c, &s, "shop", "orders", ObjectKind::Table, None).await;
    assert_eq!(d.kind, ObjectKind::Table);
    assert_eq!(d.owner.as_deref(), Some(USER));
    assert_eq!(d.row_estimate, Some(200));
    assert!(d.total_bytes.unwrap() > 0 && d.table_bytes.unwrap() > 0 && d.index_bytes.unwrap() > 0);
    assert_eq!(d.primary_key, vec!["id"]);
    assert_eq!(d.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["id", "customer_id", "status", "total", "total_with_tax", "updated_at"]);

    let id = column(&d, "id");
    assert!(id.is_primary_key && !id.nullable);
    assert_eq!(id.data_type, "bigint");
    assert_eq!(id.type_category, TypeCategory::Integer);
    assert_eq!(id.default.as_deref(), Some("nextval('shop.orders_id_seq'::regclass)"));
    let customer = column(&d, "customer_id");
    let fk = customer.foreign_key.as_ref().unwrap();
    assert_eq!((fk.schema.as_str(), fk.table.as_str(), fk.column.as_str()), ("crm", "customers", "id"));
    assert_eq!(fk.constraint, "orders_customer_id_fkey");
    let status = column(&d, "status");
    assert_eq!(status.type_category, TypeCategory::Enum);
    assert_eq!(status.data_type, "shop.order_status");
    assert_eq!(status.enum_values, Some(vec!["new".into(), "paid".into(), "shipped".into(), "it's done".into()]));
    assert_eq!(column(&d, "total").enum_values, None);
    assert_eq!(column(&d, "total").type_category, TypeCategory::Numeric);
    assert_eq!(column(&d, "total").data_type, "numeric(12,2)");
    let generated = column(&d, "total_with_tax");
    assert_eq!(generated.generated.as_deref(), Some("(total * 1.2)"));
    assert_eq!(generated.default, None);
    assert_eq!(column(&d, "updated_at").type_category, TypeCategory::Timestamptz);
    assert!(column(&d, "updated_at").nullable);

    let index_names: Vec<&str> = d.indexes.iter().map(|i| i.name.as_str()).collect();
    assert_eq!(index_names, ["orders_pkey", "orders_customer_idx", "orders_open_idx"]);
    assert!(d.indexes[0].is_primary && d.indexes[0].is_unique);
    assert_eq!(d.indexes[0].method, "btree");
    let open_idx = &d.indexes[2];
    assert_eq!(open_idx.columns, vec!["status", "customer_id"]);
    assert_contains(&open_idx.definition, "WHERE (status <> 'shipped'::shop.order_status)");

    let constraint_types: Vec<(ConstraintType, &str)> =
        d.constraints.iter().map(|c| (c.constraint_type, c.name.as_str())).collect();
    assert_eq!(
        constraint_types,
        vec![
            (ConstraintType::PrimaryKey, "orders_pkey"),
            (ConstraintType::Check, "orders_total_check"),
            (ConstraintType::ForeignKey, "orders_customer_id_fkey"),
        ]
    );

    assert_eq!(d.triggers.len(), 1);
    let trigger = &d.triggers[0];
    assert_eq!((trigger.name.as_str(), trigger.timing.as_str()), ("orders_touch", "BEFORE"));
    assert_eq!(trigger.events, vec!["UPDATE"]);
    assert!(trigger.enabled);

    let ddl = &d.ddl;
    assert!(ddl.starts_with("CREATE TABLE shop.orders (\n"), "{ddl}");
    assert_contains(ddl, "    id bigint DEFAULT nextval('shop.orders_id_seq'::regclass) NOT NULL,\n");
    assert_contains(ddl, "    status shop.order_status DEFAULT 'new'::shop.order_status NOT NULL,\n");
    assert_contains(ddl, "    total_with_tax numeric(12,2) GENERATED ALWAYS AS ((total * 1.2)) STORED,\n");
    assert_contains(ddl, "    CONSTRAINT orders_pkey PRIMARY KEY (id),\n");
    assert_contains(ddl, "    CONSTRAINT orders_total_check CHECK (total >= 0::numeric),\n");
    assert_contains(ddl, "    CONSTRAINT orders_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES crm.customers(id) ON DELETE CASCADE\n);");
    assert_contains(ddl, "CREATE INDEX orders_open_idx ON shop.orders USING btree (status, customer_id) WHERE (status <> 'shipped'::shop.order_status);");
    assert_contains(ddl, "CREATE TRIGGER orders_touch BEFORE UPDATE ON shop.orders FOR EACH ROW EXECUTE FUNCTION shop.touch_updated_at();");
    assert!(!ddl.contains("CREATE UNIQUE INDEX orders_pkey"), "constraint indexes are not repeated");
}

async fn diagram_catalog(port: u16) {
    let (c, s) = open(port).await;
    let graph = c.core.catalog_diagram(CatalogObjectsRequest {
        session_id: s.session_id, schema: "shop".into(),
    }).await.unwrap();
    let orders = graph.tables.iter().find(|t| t.schema == "shop" && t.name == "orders").unwrap();
    assert_eq!(orders.primary_key, ["id"]);
    assert!(orders.accessible);
    assert_eq!(orders.columns[1].name, "customer_id");
    assert_eq!(orders.columns[1].data_type, "bigint");
    assert!(graph.tables.iter().any(|t| t.schema == "crm" && t.name == "customers"));
    assert!(!graph.tables.iter().any(|t| t.name == "open_orders" || t.name == "events_2025"));
    let fk = graph.foreign_keys.iter().find(|fk| fk.name == "shipments_line_fkey").unwrap();
    assert_eq!(fk.columns, ["order_id", "line_no"]);
    assert_eq!(fk.ref_columns, fk.columns);
}

async fn foreign_keys_both_ways(port: u16) {
    let (c, s) = open(port).await;
    let orders = details(&c, &s, "shop", "orders", ObjectKind::Table, None).await;
    assert_eq!(orders.foreign_keys.len(), 1);
    let out = &orders.foreign_keys[0];
    assert_eq!((out.schema.as_str(), out.table.as_str(), out.ref_schema.as_str(), out.ref_table.as_str()), ("shop", "orders", "crm", "customers"));
    assert_eq!((out.on_delete.as_str(), out.on_update.as_str()), ("CASCADE", "NO ACTION"));
    let incoming: Vec<(&str, &str)> = orders.referenced_by.iter().map(|f| (f.table.as_str(), f.name.as_str())).collect();
    assert_eq!(incoming, vec![("order_lines", "order_lines_order_id_fkey")]);

    let lines = details(&c, &s, "shop", "order_lines", ObjectKind::Table, None).await;
    assert_eq!(lines.primary_key, vec!["order_id", "line_no"]);
    assert!(column(&lines, "order_id").is_primary_key && column(&lines, "line_no").is_primary_key);
    assert!(column(&lines, "order_id").foreign_key.is_some());
    assert_eq!(lines.referenced_by.len(), 1);
    let multi = &lines.referenced_by[0];
    assert_eq!(multi.name, "shipments_line_fkey");
    assert_eq!((multi.schema.as_str(), multi.table.as_str()), ("shop", "shipments"));
    assert_eq!(multi.columns, vec!["order_id", "line_no"]);
    assert_eq!(multi.ref_columns, vec!["order_id", "line_no"]);
    assert_eq!((multi.on_update.as_str(), multi.on_delete.as_str()), ("CASCADE", "RESTRICT"));

    let shipments = details(&c, &s, "shop", "shipments", ObjectKind::Table, None).await;
    assert_eq!(shipments.foreign_keys.len(), 1);
    assert!(column(&shipments, "order_id").foreign_key.is_none(), "multi-column FKs aren't column FKs");

    let customers = details(&c, &s, "crm", "customers", ObjectKind::Table, None).await;
    let incoming: Vec<(&str, &str)> = customers.referenced_by.iter().map(|f| (f.schema.as_str(), f.table.as_str())).collect();
    assert_eq!(incoming, vec![("shop", "orders")], "cross-schema incoming FK");
}

async fn identity_comments_and_quoting(port: u16) {
    let (c, s) = open(port).await;
    let d = details(&c, &s, "crm", "customers", ObjectKind::Table, None).await;
    assert_eq!(d.comment.as_deref(), Some("People who buy things"));
    let id = column(&d, "id");
    assert!(id.is_identity);
    assert_eq!(id.default, None);
    assert_eq!(column(&d, "email").comment.as_deref(), Some("Login e-mail"));
    assert_eq!(d.constraints.iter().filter(|c| c.constraint_type == ConstraintType::Unique).count(), 1);
    assert_contains(&d.ddl, "    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,\n");
    assert_contains(&d.ddl, "    \"Display Name\" text,\n");
    assert_contains(&d.ddl, "    CONSTRAINT customers_email_key UNIQUE (email)");
    assert_contains(&d.ddl, "COMMENT ON TABLE crm.customers IS 'People who buy things';");
    assert_contains(&d.ddl, "COMMENT ON COLUMN crm.customers.email IS 'Login e-mail';");

    let mixed = details(&c, &s, "Mixed Case", "order", ObjectKind::Table, None).await;
    assert_eq!(mixed.primary_key, vec!["select"]);
    assert!(mixed.ddl.starts_with("CREATE TABLE \"Mixed Case\".\"order\" (\n    \"select\" integer NOT NULL,\n    \"Camel\" text,\n    plain text,\n"), "{}", mixed.ddl);
}

async fn views_and_materialized_views(port: u16) {
    let (c, s) = open(port).await;
    let v = details(&c, &s, "shop", "open_orders", ObjectKind::View, None).await;
    assert_eq!(v.kind, ObjectKind::View);
    assert_eq!(v.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["id", "customer_id", "total"]);
    assert!(v.indexes.is_empty() && v.constraints.is_empty());
    assert!(v.ddl.starts_with("CREATE OR REPLACE VIEW shop.open_orders AS\n SELECT id,"), "{}", v.ddl);
    assert_contains(&v.ddl, "FROM shop.orders");
    assert_contains(&v.ddl, "COMMENT ON VIEW shop.open_orders IS 'Orders not shipped yet';");

    let m = details(&c, &s, "shop", "customer_totals", ObjectKind::MaterializedView, None).await;
    assert_eq!(m.kind, ObjectKind::MaterializedView);
    assert_eq!(m.indexes.len(), 1);
    assert!(m.total_bytes.unwrap() > 0);
    assert!(m.ddl.starts_with("CREATE MATERIALIZED VIEW shop.customer_totals AS\n"), "{}", m.ddl);
    assert_contains(&m.ddl, "\nWITH DATA;");
    assert_contains(&m.ddl, "CREATE UNIQUE INDEX customer_totals_customer_idx ON shop.customer_totals USING btree (customer_id);");
}

async fn enums_functions_procedures_sequences(port: u16) {
    let (c, s) = open(port).await;
    let e = details(&c, &s, "shop", "order_status", ObjectKind::Enum, None).await;
    assert_eq!(e.enum_values, Some(vec!["new".into(), "paid".into(), "shipped".into(), "it's done".into()]));
    assert_eq!(e.comment.as_deref(), Some("Lifecycle of an order"));
    assert_eq!(
        e.ddl,
        "CREATE TYPE shop.order_status AS ENUM (\n    'new',\n    'paid',\n    'shipped',\n    'it''s done'\n);\n\nCOMMENT ON TYPE shop.order_status IS 'Lifecycle of an order';\n"
    );

    let sig = "p_customer bigint, p_status shop.order_status";
    let f = details(&c, &s, "shop", "order_count", ObjectKind::Function, Some(sig)).await;
    assert_eq!(f.signature.as_deref(), Some(sig));
    assert_eq!(f.comment.as_deref(), Some("Orders of a customer in a status"));
    assert!(f.ddl.starts_with("CREATE OR REPLACE FUNCTION shop.order_count(p_customer bigint, p_status shop.order_status)\n"), "{}", f.ddl);
    assert_contains(&f.ddl, "AND status = p_status");
    assert_contains(&f.ddl, "COMMENT ON FUNCTION shop.order_count(p_customer bigint, p_status shop.order_status) IS 'Orders of a customer in a status';");
    let single = details(&c, &s, "shop", "order_count", ObjectKind::Function, Some("p_customer bigint")).await;
    assert!(!single.ddl.contains("p_status"));

    let p = details(&c, &s, "shop", "archive_orders", ObjectKind::Procedure, None).await;
    assert_eq!(p.kind, ObjectKind::Procedure);
    assert!(p.ddl.starts_with("CREATE OR REPLACE PROCEDURE shop.archive_orders(IN p_before timestamp with time zone)"), "{}", p.ddl);

    let seq = details(&c, &s, "shop", "invoice_seq", ObjectKind::Sequence, None).await;
    assert_contains(&seq.ddl, "CREATE SEQUENCE shop.invoice_seq\n    AS bigint\n    START WITH 1000\n    INCREMENT BY 5\n");
    assert_contains(&seq.ddl, "NO CYCLE;");
    let owned = details(&c, &s, "shop", "orders_id_seq", ObjectKind::Sequence, None).await;
    assert_contains(&owned.ddl, "ALTER SEQUENCE shop.orders_id_seq OWNED BY shop.orders.id;");
}

async fn partitioned_tables(port: u16) {
    let (c, s) = open(port).await;
    let d = details(&c, &s, "shop", "events", ObjectKind::PartitionedTable, None).await;
    assert_eq!(d.kind, ObjectKind::PartitionedTable);
    assert_eq!(d.row_estimate, Some(1000));
    assert!(d.total_bytes.unwrap() > 0);
    assert_contains(&d.ddl, "\n)\nPARTITION BY RANGE (at);");
    let part = details(&c, &s, "shop", "events_2025", ObjectKind::Table, None).await;
    assert!(part.ddl.starts_with("CREATE TABLE shop.events_2025 PARTITION OF shop.events\n    FOR VALUES FROM ('2025-01-01') TO ('2026-01-01');"), "{}", part.ddl);
}

async fn row_counts_follow_writes_after_analyze(port: u16) {
    let (c, s) = open(port).await;
    let objects = c
        .core
        .catalog_objects(CatalogObjectsRequest { session_id: s.session_id.clone(), schema: "crm".into() })
        .await
        .unwrap();
    let estimate = |n: &str| objects.iter().find(|o| o.name == n).unwrap().row_estimate;
    assert_eq!(estimate("customers"), Some(70), "50 analyzed + 20 inserted since");
    assert_eq!(estimate("notes"), Some(30), "never analyzed");
    assert_eq!(details(&c, &s, "crm", "customers", ObjectKind::Table, None).await.row_estimate, Some(70));
}

async fn completion_names(port: u16) {
    let (c, s) = open(port).await;
    let completion = c.core.catalog_completion(SessionRequest { session_id: s.session_id.clone() }).await.unwrap();
    assert_eq!(completion.default_schema, "public");
    let names: Vec<&str> = completion.schemas.iter().map(|x| x.name.as_str()).collect();
    assert!(names.contains(&"shop") && names.contains(&"crm") && names.contains(&"Mixed Case") && names.contains(&"public"));
    assert!(!names.contains(&"pg_catalog") && !names.contains(&"information_schema"));
    let shop = completion.schemas.iter().find(|x| x.name == "shop").unwrap();
    let orders = shop.objects.iter().find(|o| o.name == "orders").unwrap();
    assert_eq!(orders.kind, ObjectKind::Table);
    assert_eq!(orders.columns[3].name, "total");
    assert_eq!(orders.columns[3].data_type, "numeric(12,2)");
    assert!(shop.objects.iter().any(|o| o.name == "open_orders" && o.kind == ObjectKind::View));
    assert!(!shop.objects.iter().any(|o| o.name == "events_2025"));
}

async fn missing_objects(port: u16) {
    let (c, s) = open(port).await;
    let err = c
        .core
        .catalog_details(CatalogDetailsRequest {
            session_id: s.session_id.clone(),
            schema: "shop".into(),
            name: "nope".into(),
            kind: ObjectKind::Table,
            signature: None,
        })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Query);
    assert_eq!(err.code.as_deref(), Some("42P01"));
    let empty = c
        .core
        .catalog_objects(CatalogObjectsRequest { session_id: s.session_id.clone(), schema: "no_such_schema".into() })
        .await
        .unwrap();
    assert!(empty.is_empty());
}
