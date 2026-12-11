/**
 * A deterministic demo catalog for the in-memory backend: a few schemas,
 * tables with foreign keys in both directions, a view, a materialized view,
 * an enum, a function and a sequence, and `public.events` with a million
 * rows generated on demand.
 */
import type { ColumnInfo, ForeignKeyInfo, ObjectDetails, ObjectInfo, TypeCategory } from "../domain/Catalog.ts"
import type { ConnectionProfile } from "../domain/Connection.ts"
import { DEFAULT_PROJECT_ID, type Project } from "../domain/Project.ts"
import type { Cell, ResultColumn } from "../domain/Result.ts"

export interface MemoryTable {
  readonly info: ObjectInfo
  readonly columns: ReadonlyArray<ColumnInfo>
  readonly rowCount: number
  readonly row: (index: number) => ReadonlyArray<Cell>
  readonly foreignKeys: ReadonlyArray<ForeignKeyInfo>
  readonly ddl: string
}

const column = (
  name: string,
  position: number,
  dataType: string,
  typeCategory: TypeCategory,
  extra: Partial<ColumnInfo> = {}
): ColumnInfo => ({
  name,
  position,
  dataType,
  typeCategory,
  nullable: true,
  default: null,
  isPrimaryKey: false,
  isIdentity: false,
  generated: null,
  comment: null,
  foreignKey: null,
  enumValues: null,
  ...extra
})

const pk = { isPrimaryKey: true, nullable: false } as const

// A small deterministic PRNG so rows are stable across fetches.
const hash = (n: number): number => {
  let x = (n + 0x9e3779b9) | 0
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b)
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35)
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296
}

const pick = <A>(items: ReadonlyArray<A>, n: number): A => items[Math.floor(hash(n) * items.length)]!

const uuid = (n: number): string => {
  const hex = (k: number) => Math.floor(hash(n * 7 + k) * 0xffffffff).toString(16).padStart(8, "0")
  const a = hex(1) + hex(2) + hex(3) + hex(4)
  return `${a.slice(0, 8)}-${a.slice(8, 12)}-4${a.slice(13, 16)}-a${a.slice(17, 20)}-${a.slice(20, 32)}`
}

const timestamp = (n: number, tz: boolean): string => {
  const date = new Date(Date.UTC(2024, 0, 1) + n * 37_000)
  const iso = date.toISOString().replace("T", " ").replace("Z", "")
  return tz ? `${iso.slice(0, 19)}+00` : iso.slice(0, 19)
}

const firstNames = ["Ada", "Grace", "Linus", "Margaret", "Ken", "Barbara", "Dennis", "Frances", "Edsger", "Radia"]
const lastNames = ["Lovelace", "Hopper", "Torvalds", "Hamilton", "Thompson", "Liskov", "Ritchie", "Allen", "Dijkstra"]
const eventKinds = ["signup", "login", "purchase", "refund", "logout"]

const eventColumns = [
  column("id", 1, "bigint", "integer", { ...pk, isIdentity: true }),
  column("occurred_at", 2, "timestamp with time zone", "timestamptz", { nullable: false, default: "now()" }),
  column("kind", 3, "public.event_kind", "enum", { nullable: false, enumValues: eventKinds }),
  column("user_id", 4, "integer", "integer", {
    foreignKey: { constraint: "events_user_id_fkey", schema: "public", table: "users", column: "id" }
  }),
  column("session", 5, "uuid", "uuid"),
  column("payload", 6, "jsonb", "json"),
  column("amount", 7, "numeric(12,2)", "numeric"),
  column("tags", 8, "text[]", "array"),
  column("is_test", 9, "boolean", "boolean", { nullable: false, default: "false" }),
  column("note", 10, "text", "text"),
  column("ip", 11, "inet", "network"),
  column("raw", 12, "bytea", "bytea")
]

const eventRow = (i: number): ReadonlyArray<Cell> => {
  const kind = pick(eventKinds, i)
  const note = hash(i * 3) < 0.2 ? null : hash(i * 5) < 0.1 ? "" : hash(i * 11) < 0.05 ?
    "A long note that keeps going so the grid has to truncate it and offer an expand view. ".repeat(4) :
    `Event ${i + 1} from the demo dataset`
  return [
    String(i + 1),
    timestamp(i, true),
    kind,
    hash(i * 13) < 0.05 ? null : String(1 + Math.floor(hash(i * 17) * 500)),
    uuid(i),
    JSON.stringify({ path: `/app/${pick(["home", "cart", "settings"], i * 19)}`, ms: Math.floor(hash(i * 23) * 900) }),
    kind === "purchase" || kind === "refund" ? (hash(i * 29) * 400).toFixed(2) : null,
    `{${pick(["web", "ios", "android"], i * 31)},${pick(["eu", "us"], i * 37)}}`,
    hash(i * 41) < 0.02 ? "t" : "f",
    note,
    `10.${Math.floor(hash(i) * 255)}.${Math.floor(hash(i * 43) * 255)}.${Math.floor(hash(i * 47) * 255)}`,
    hash(i * 53) < 0.5 ? null : `\\x${Math.floor(hash(i * 59) * 0xffffffff).toString(16).padStart(8, "0")}cafe`
  ]
}

const userColumns = [
  column("id", 1, "integer", "integer", { ...pk, isIdentity: true }),
  column("email", 2, "text", "text", { nullable: false }),
  column("name", 3, "text", "text"),
  column("created_at", 4, "timestamp with time zone", "timestamptz", { nullable: false, default: "now()" }),
  column("settings", 5, "jsonb", "json", { default: "'{}'::jsonb" })
]

const userRow = (i: number): ReadonlyArray<Cell> => {
  const first = pick(firstNames, i)
  const last = pick(lastNames, i * 7)
  return [
    String(i + 1),
    `${first.toLowerCase()}.${last.toLowerCase()}${i}@example.com`,
    hash(i * 3) < 0.1 ? null : `${first} ${last}`,
    timestamp(i * 400, true),
    JSON.stringify({ theme: pick(["light", "dark"], i), beta: hash(i * 5) < 0.3 })
  ]
}

const orderStatuses = ["pending", "paid", "shipped", "cancelled"]

const orderColumns = [
  column("id", 1, "integer", "integer", { ...pk, isIdentity: true }),
  column("user_id", 2, "integer", "integer", {
    nullable: false,
    foreignKey: { constraint: "orders_user_id_fkey", schema: "public", table: "users", column: "id" }
  }),
  column("status", 3, "sales.order_status", "enum", { nullable: false, default: "'pending'", enumValues: orderStatuses }),
  column("total", 4, "numeric(12,2)", "numeric", { nullable: false }),
  column("placed_at", 5, "timestamp without time zone", "timestamp", { nullable: false }),
  column("shipped_on", 6, "date", "date")
]

const orderRow = (i: number): ReadonlyArray<Cell> => [
  String(i + 1),
  String(1 + Math.floor(hash(i * 3) * 500)),
  pick(orderStatuses, i),
  (hash(i * 5) * 900 + 5).toFixed(2),
  timestamp(i * 900, false),
  hash(i * 7) < 0.4 ? null : timestamp(i * 900 + 200_000, false).slice(0, 10)
]

const usersFk: ForeignKeyInfo = {
  name: "orders_user_id_fkey",
  schema: "sales",
  table: "orders",
  columns: ["user_id"],
  refSchema: "public",
  refTable: "users",
  refColumns: ["id"],
  onUpdate: "NO ACTION",
  onDelete: "CASCADE"
}

const eventsFk: ForeignKeyInfo = {
  name: "events_user_id_fkey",
  schema: "public",
  table: "events",
  columns: ["user_id"],
  refSchema: "public",
  refTable: "users",
  refColumns: ["id"],
  onUpdate: "NO ACTION",
  onDelete: "SET NULL"
}

export const demoTables: ReadonlyArray<MemoryTable> = [
  {
    info: { schema: "public", name: "events", kind: "table", signature: null, rowEstimate: 1_000_000, comment: "Product events" },
    columns: eventColumns,
    rowCount: 1_000_000,
    row: eventRow,
    foreignKeys: [eventsFk],
    ddl:
      "CREATE TABLE public.events (\n  id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,\n  occurred_at timestamp with time zone DEFAULT now() NOT NULL,\n  kind public.event_kind NOT NULL,\n  user_id integer,\n  session uuid,\n  payload jsonb,\n  amount numeric(12,2),\n  tags text[],\n  is_test boolean DEFAULT false NOT NULL,\n  note text,\n  ip inet,\n  raw bytea,\n  CONSTRAINT events_pkey PRIMARY KEY (id),\n  CONSTRAINT events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL\n);\n\nCREATE INDEX events_occurred_at_idx ON public.events USING btree (occurred_at);\n\nCOMMENT ON TABLE public.events IS 'Product events';"
  },
  {
    info: { schema: "public", name: "users", kind: "table", signature: null, rowEstimate: 500, comment: null },
    columns: userColumns,
    rowCount: 500,
    row: userRow,
    foreignKeys: [],
    ddl:
      "CREATE TABLE public.users (\n  id integer GENERATED ALWAYS AS IDENTITY NOT NULL,\n  email text NOT NULL,\n  name text,\n  created_at timestamp with time zone DEFAULT now() NOT NULL,\n  settings jsonb DEFAULT '{}'::jsonb,\n  CONSTRAINT users_pkey PRIMARY KEY (id),\n  CONSTRAINT users_email_key UNIQUE (email)\n);"
  },
  {
    info: { schema: "public", name: "active_users", kind: "view", signature: null, rowEstimate: null, comment: null },
    columns: userColumns.map((c) => ({ ...c, isPrimaryKey: false, isIdentity: false })),
    rowCount: 120,
    row: userRow,
    foreignKeys: [],
    ddl: "CREATE OR REPLACE VIEW public.active_users AS\n SELECT * FROM public.users\n  WHERE created_at > now() - '30 days'::interval;"
  },
  {
    info: { schema: "sales", name: "orders", kind: "table", signature: null, rowEstimate: 2400, comment: "Customer orders" },
    columns: orderColumns,
    rowCount: 2400,
    row: orderRow,
    foreignKeys: [usersFk],
    ddl:
      "CREATE TABLE sales.orders (\n  id integer GENERATED ALWAYS AS IDENTITY NOT NULL,\n  user_id integer NOT NULL,\n  status sales.order_status DEFAULT 'pending' NOT NULL,\n  total numeric(12,2) NOT NULL,\n  placed_at timestamp without time zone NOT NULL,\n  shipped_on date,\n  CONSTRAINT orders_pkey PRIMARY KEY (id),\n  CONSTRAINT orders_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE\n);"
  },
  {
    info: { schema: "sales", name: "daily_revenue", kind: "materializedView", signature: null, rowEstimate: 365, comment: null },
    columns: [column("day", 1, "date", "date"), column("revenue", 2, "numeric", "numeric")],
    rowCount: 365,
    row: (i) => [timestamp(i * 2336, false).slice(0, 10), (hash(i) * 20000).toFixed(2)],
    foreignKeys: [],
    ddl:
      "CREATE MATERIALIZED VIEW sales.daily_revenue AS\n SELECT placed_at::date AS day, sum(total) AS revenue\n   FROM sales.orders\n  GROUP BY 1\nWITH DATA;"
  }
]

export const demoOtherObjects: ReadonlyArray<ObjectInfo> = [
  { schema: "public", name: "event_kind", kind: "enum", signature: null, rowEstimate: null, comment: null },
  { schema: "public", name: "touch_updated_at", kind: "function", signature: "", rowEstimate: null, comment: null },
  { schema: "public", name: "events_id_seq", kind: "sequence", signature: null, rowEstimate: null, comment: null },
  { schema: "sales", name: "order_status", kind: "enum", signature: null, rowEstimate: null, comment: null }
]

/** An SVG icon as a `data:` URL, like the ones the backend returns. */
export const svgIcon = (fill: string, letter: string): string =>
  `data:image/svg+xml,${
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${fill}"/>` +
        `<text x="16" y="22" font-family="system-ui,sans-serif" font-size="17" font-weight="600" fill="#fff" text-anchor="middle">${letter}</text></svg>`
    )
  }`

export const DEMO_PROJECT_ID = "demo-analytics-project"

export const demoProjects: ReadonlyArray<Project> = [
  {
    id: DEFAULT_PROJECT_ID,
    name: "Default project",
    icon: null,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-01T10:00:00Z"
  },
  {
    id: DEMO_PROJECT_ID,
    name: "Acme Analytics",
    icon: { dataUrl: svgIcon("#7c3aed", "A"), source: { _tag: "Url", url: "https://acme.example/logo.svg" } },
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-01T10:00:00Z"
  }
]

export const demoProfiles: ReadonlyArray<ConnectionProfile> = [
  {
    id: "demo-local",
    projectId: DEFAULT_PROJECT_ID,
    engine: "postgres",
    name: "Local dev",
    color: "green",
    host: "localhost",
    port: 54329,
    database: "sample",
    user: "datadan",
    ssl: { mode: "prefer", caCertPath: null },
    connectTimeoutSec: 10,
    readOnly: false,
    transport: { _tag: "Direct" },
    hasPassword: true,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-01T10:00:00Z"
  },
  {
    id: "demo-analytics",
    projectId: DEMO_PROJECT_ID,
    engine: "postgres",
    name: "Analytics replica",
    color: "purple",
    host: "analytics.internal",
    port: 5432,
    database: "warehouse",
    user: "reader",
    ssl: { mode: "verify-full", caCertPath: null },
    connectTimeoutSec: 10,
    readOnly: true,
    transport: { _tag: "Direct" },
    hasPassword: true,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-01T10:00:00Z"
  },
  {
    id: "demo-reporting",
    projectId: DEMO_PROJECT_ID,
    engine: "postgres",
    name: "Reporting",
    color: "orange",
    host: "reporting.internal",
    port: 5432,
    database: "reports",
    user: "reporter",
    ssl: { mode: "require", caCertPath: null },
    connectTimeoutSec: 10,
    readOnly: true,
    transport: { _tag: "Direct" },
    hasPassword: false,
    createdAt: "2026-12-02T10:00:00Z",
    updatedAt: "2026-12-02T10:00:00Z"
  }
]

export const resultColumns = (columns: ReadonlyArray<ColumnInfo>): ReadonlyArray<ResultColumn> =>
  columns.map((c, i) => ({
    name: c.name,
    typeName: c.dataType,
    typeOid: 1000 + i,
    category: c.typeCategory,
    tableOid: 16_000,
    columnId: c.position
  }))

export const detailsOf = (table: MemoryTable, all: ReadonlyArray<MemoryTable>): ObjectDetails => ({
  schema: table.info.schema,
  name: table.info.name,
  kind: table.info.kind,
  signature: null,
  owner: "datadan",
  comment: table.info.comment,
  rowEstimate: table.info.rowEstimate,
  totalBytes: table.rowCount * 180,
  tableBytes: table.rowCount * 150,
  indexBytes: table.rowCount * 30,
  columns: table.columns,
  primaryKey: table.columns.filter((c) => c.isPrimaryKey).map((c) => c.name),
  indexes: table.columns.some((c) => c.isPrimaryKey)
    ? [{
      name: `${table.info.name}_pkey`,
      definition: `CREATE UNIQUE INDEX ${table.info.name}_pkey ON ${table.info.schema}.${table.info.name} USING btree (id)`,
      columns: ["id"],
      isUnique: true,
      isPrimary: true,
      method: "btree",
      sizeBytes: table.rowCount * 22
    }]
    : [],
  constraints: table.columns.some((c) => c.isPrimaryKey)
    ? [{ name: `${table.info.name}_pkey`, type: "primaryKey", definition: "PRIMARY KEY (id)", columns: ["id"] }]
    : [],
  foreignKeys: table.foreignKeys,
  referencedBy: all.flatMap((other) =>
    other.foreignKeys.filter((fk) => fk.refSchema === table.info.schema && fk.refTable === table.info.name)
  ),
  triggers: [],
  enumValues: null,
  ddl: table.ddl
})
