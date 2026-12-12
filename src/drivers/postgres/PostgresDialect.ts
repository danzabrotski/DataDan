/**
 * PostgreSQL's dialect: identifier quoting, literals, the SQL the grid and
 * editor generate, a statement splitter that understands dollar quotes and
 * nested comments, and libpq URL / keyword-value parsing.
 */
import type { ObjectKind, TypeCategory } from "../../domain/Catalog.ts"
import type { SslMode } from "../../domain/Connection.ts"
import type { Cell } from "../../domain/Result.ts"
import type {
  ColumnFilter,
  ColumnValue,
  Dialect,
  FilterOp,
  KindGroup,
  ParseUrlResult,
  RelationQuery,
  Statement,
  TableRef
} from "../Dialect.ts"

// Reserved and type/function-name keywords that can't be bare identifiers.
const reserved = new Set(
  (
    "all analyse analyze and any array as asc asymmetric authorization binary both case cast check collate " +
    "collation column concurrently constraint create cross current_catalog current_date current_role " +
    "current_schema current_time current_timestamp current_user default deferrable desc distinct do else end " +
    "except false fetch for foreign freeze from full grant group having ilike in initially inner intersect into " +
    "is isnull join lateral leading left like limit localtime localtimestamp natural not notnull null offset on " +
    "only or order outer overlaps placing primary references returning right select session_user similar some " +
    "symmetric system_user table tablesample then to trailing true union unique user using variadic verbose when " +
    "where window with"
  ).split(" ")
)

const bareIdent = /^[a-z_][a-z0-9_$]*$/

export const quoteIdent = (name: string): string =>
  bareIdent.test(name) && !reserved.has(name) ? name : `"${name.replaceAll("\"", "\"\"")}"`

export const literal = (value: Cell): string => value === null ? "NULL" : `'${value.replaceAll("'", "''")}'`

const numericPattern = /^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/

export const typedLiteral = (value: Cell, category: TypeCategory): string => {
  if (value === null) return "NULL"
  switch (category) {
    case "integer":
    case "float":
    case "numeric":
      return numericPattern.test(value) ? value : literal(value)
    case "boolean":
      return value === "t" || value === "true" ? "TRUE" : value === "f" || value === "false" ? "FALSE" : literal(value)
    default:
      return literal(value)
  }
}

const qualify = (table: TableRef): string => `${quoteIdent(table.schema)}.${quoteIdent(table.name)}`

const escapeLike = (value: string): string =>
  value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")

const comparison: Record<Exclude<FilterOp, "contains" | "isNull" | "notNull">, string> = {
  eq: "=",
  ne: "<>",
  lt: "<",
  le: "<=",
  gt: ">",
  ge: ">="
}

const filterSql = (filter: ColumnFilter): string => {
  const column = quoteIdent(filter.column)
  switch (filter.op) {
    case "contains":
      return `${column}::text ILIKE ${literal(`%${escapeLike(filter.value)}%`)}`
    case "isNull":
      return `${column} IS NULL`
    case "notNull":
      return `${column} IS NOT NULL`
    default:
      return `${column} ${comparison[filter.op]} ${literal(filter.value)}`
  }
}

const whereClause = (query: RelationQuery): string => {
  const conditions = [
    ...query.filters.map(filterSql),
    ...(query.where.trim() === "" ? [] : [`(${query.where.trim()})`])
  ]
  return conditions.length === 0 ? "" : ` WHERE ${conditions.join(" AND ")}`
}

const orderClause = (query: RelationQuery): string => {
  const sorted = new Set(query.sort.map((key) => key.column))
  const keys = [
    ...query.sort.map((key) => `${quoteIdent(key.column)} ${key.direction === "asc" ? "ASC" : "DESC"}`),
    ...query.stableOrder.filter((column) => !sorted.has(column)).map((column) => `${quoteIdent(column)} ASC`)
  ]
  return keys.length === 0 ? "" : ` ORDER BY ${keys.join(", ")}`
}

const selectSql = (query: RelationQuery): string =>
  `SELECT * FROM ${qualify(query.table)}${whereClause(query)}${orderClause(query)}`

const keyClause = (key: ReadonlyArray<ColumnValue>): string =>
  key.map(({ column, value }) =>
    value === null ? `${quoteIdent(column)} IS NULL` : `${quoteIdent(column)} = ${literal(value)}`
  ).join(" AND ")

// ---------------------------------------------------------------------------
// Statement splitting
// ---------------------------------------------------------------------------

const isIdentStart = (c: string) => /[A-Za-z_\u0080-￿]/.test(c)
const isIdentPart = (c: string) => /[A-Za-z0-9_$\u0080-￿]/.test(c)

/**
 * Splits a script at top-level semicolons. Quotes ('…', E'…', "…"), dollar
 * quotes ($tag$…$tag$), line and nested block comments, and BEGIN ATOMIC
 * bodies keep their semicolons. Statements that are only comments are dropped.
 */
const scanStatements = (text: string, onWord?: (word: string) => void): ReadonlyArray<Statement> => {
  const statements: Array<Statement> = []
  let hasCode = false
  let codeStart = -1
  let lastCode = -1
  let i = 0
  // BEGIN ATOMIC … END nesting, counting CASE … END inside it.
  let atomicDepth = 0
  let previousWord = ""
  const n = text.length

  const push = () => {
    if (hasCode && codeStart >= 0) {
      statements.push({ sql: text.slice(codeStart, lastCode + 1), from: codeStart, to: lastCode + 1 })
    }
    hasCode = false
    codeStart = -1
    lastCode = -1
    atomicDepth = 0
    previousWord = ""
  }

  const markCode = (from: number, to: number) => {
    if (!hasCode) {
      hasCode = true
      codeStart = from
    }
    lastCode = to
  }

  while (i < n) {
    const c = text[i]!
    const next = text[i + 1]
    if (c === "-" && next === "-") {
      while (i < n && text[i] !== "\n") i++
      continue
    }
    if (c === "/" && next === "*") {
      let depth = 1
      i += 2
      while (i < n && depth > 0) {
        if (text[i] === "/" && text[i + 1] === "*") {
          depth++
          i += 2
        } else if (text[i] === "*" && text[i + 1] === "/") {
          depth--
          i += 2
        } else i++
      }
      continue
    }
    if (c === "'" || ((c === "E" || c === "e") && next === "'" && !isIdentPart(text[i - 1] ?? " "))) {
      const from = i
      const backslashes = c !== "'"
      i += c === "'" ? 1 : 2
      while (i < n) {
        if (backslashes && text[i] === "\\") i += 2
        else if (text[i] === "'" && text[i + 1] === "'") i += 2
        else if (text[i] === "'") {
          i++
          break
        } else i++
      }
      markCode(from, i - 1)
      previousWord = ""
      continue
    }
    if (c === "\"") {
      const from = i
      i++
      while (i < n) {
        if (text[i] === "\"" && text[i + 1] === "\"") i += 2
        else if (text[i] === "\"") {
          i++
          break
        } else i++
      }
      markCode(from, i - 1)
      previousWord = ""
      continue
    }
    if (c === "$") {
      const match = /^\$([A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/.exec(text.slice(i, i + 64))
      if (match !== null && !isIdentPart(text[i - 1] ?? " ")) {
        const tag = match[0]
        const from = i
        const close = text.indexOf(tag, i + tag.length)
        i = close === -1 ? n : close + tag.length
        markCode(from, i - 1)
        previousWord = ""
        continue
      }
    }
    if (isIdentStart(c)) {
      const from = i
      while (i < n && isIdentPart(text[i]!)) i++
      const word = text.slice(from, i).toLowerCase()
      onWord?.(word)
      if (word === "atomic" && previousWord === "begin") atomicDepth++
      else if (atomicDepth > 0 && word === "case") atomicDepth++
      else if (atomicDepth > 0 && word === "end") atomicDepth--
      previousWord = word
      markCode(from, i - 1)
      continue
    }
    if (c === ";" && atomicDepth === 0) {
      push()
      i++
      continue
    }
    if (!/\s/.test(c)) markCode(i, i)
    i++
  }
  push()
  return statements
}

export const splitStatements = (text: string) => scanStatements(text)

const writeKeywords = new Set([
  "insert",
  "update",
  "delete",
  "merge",
  "create",
  "alter",
  "drop",
  "truncate",
  "grant",
  "revoke",
  "comment",
  "copy",
  "reindex",
  "vacuum",
  "cluster",
  "refresh",
  "call",
  "do",
  "lock",
  "security",
  "import"
])

/** The first keyword of a statement, skipping comments and opening parentheses. */
const wordsOf = (sql: string) => {
  const words: string[] = []
  scanStatements(sql, word => words.push(word))
  return words
}

export const firstKeyword = (sql: string) => wordsOf(sql)[0] ?? ""

const isWrite = (sql: string): boolean => {
  const words = wordsOf(sql)
  const keyword = words[0] ?? ""
  if (writeKeywords.has(keyword)) return true
  // A modifying CTE or an explicitly typed EXPLAIN ANALYZE.
  return (keyword === "with" || (keyword === "explain" && words.includes("analyze"))) &&
    words.some(word => ["insert", "update", "delete", "merge"].includes(word))
}

// ---------------------------------------------------------------------------
// Connection URLs
// ---------------------------------------------------------------------------

const sslModeOf = (value: string | undefined): SslMode | null => {
  switch (value) {
    case "disable":
    case "allow":
      return "disable"
    case "prefer":
      return "prefer"
    case "require":
      return "require"
    case "verify-ca":
      return "verify-ca"
    case "verify-full":
      return "verify-full"
    default:
      return null
  }
}

const decode = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

const parseKeywordValue = (input: string): ParseUrlResult => {
  const pairs = new Map<string, string>()
  const pattern = /(\w+)\s*=\s*('(?:[^'\\]|\\.)*'|\S*)/g
  let consumed = 0
  for (const match of input.matchAll(pattern)) {
    const raw = match[2]!
    const value = raw.startsWith("'") ? raw.slice(1, -1).replace(/\\(.)/g, "$1") : raw
    pairs.set(match[1]!.toLowerCase(), value)
    consumed += match[0].length
  }
  if (pairs.size === 0 || consumed === 0) {
    return { _tag: "Invalid", reason: "Expected a postgres:// URL or host=… port=… settings." }
  }
  const port = pairs.has("port") ? Number(pairs.get("port")) : 5432
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return { _tag: "Invalid", reason: "The port isn't a number." }
  const timeout = pairs.get("connect_timeout")
  return {
    _tag: "Parsed",
    url: {
      host: pairs.get("host") ?? pairs.get("hostaddr") ?? "localhost",
      port,
      database: pairs.get("dbname") ?? pairs.get("user") ?? "postgres",
      user: pairs.get("user") ?? "postgres",
      password: pairs.get("password") ?? null,
      sslMode: sslModeOf(pairs.get("sslmode")),
      caCertPath: pairs.get("sslrootcert") ?? null,
      connectTimeoutSec: timeout === undefined ? null : Number(timeout) || null
    }
  }
}

/** Parses `postgres://user:pass@host:port/db?sslmode=…` or libpq `key=value` settings. */
export const parseUrl = (input: string): ParseUrlResult => {
  const text = input.trim()
  if (text === "") return { _tag: "Invalid", reason: "Paste a connection URL." }
  const scheme = /^(postgres|postgresql):\/\//i.exec(text)
  if (scheme === null) return parseKeywordValue(text)
  // The authority ends at the first "/" or "?" after the scheme.
  const rest = text.slice(scheme[0].length)
  const authorityEnd = rest.search(/[/?]/)
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd)
  const tail = authorityEnd === -1 ? "" : rest.slice(authorityEnd)
  const at = authority.lastIndexOf("@")
  const credentials = at === -1 ? "" : authority.slice(0, at)
  const hostPart = at === -1 ? authority : authority.slice(at + 1)
  if (hostPart.includes(",")) return { _tag: "Invalid", reason: "Multiple hosts aren't supported." }
  const colon = credentials.indexOf(":")
  const user = decode(colon === -1 ? credentials : credentials.slice(0, colon))
  const password = colon === -1 ? null : decode(credentials.slice(colon + 1))
  let host = hostPart
  let portText = ""
  const ipv6 = /^\[([^\]]+)\](?::(\d*))?$/.exec(hostPart)
  if (ipv6 !== null) {
    host = ipv6[1]!
    portText = ipv6[2] ?? ""
  } else {
    const portColon = hostPart.lastIndexOf(":")
    if (portColon !== -1) {
      host = hostPart.slice(0, portColon)
      portText = hostPart.slice(portColon + 1)
    }
  }
  const port = portText === "" ? 5432 : Number(portText)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return { _tag: "Invalid", reason: `"${portText}" isn't a valid port.` }
  }
  const query = tail.indexOf("?")
  const path = query === -1 ? tail : tail.slice(0, query)
  const params = new URLSearchParams(query === -1 ? "" : tail.slice(query + 1))
  const database = decode(path.replace(/^\//, ""))
  const timeout = params.get("connect_timeout")
  const resolvedUser = user !== "" ? user : params.get("user") ?? "postgres"
  return {
    _tag: "Parsed",
    url: {
      host: decode(host) || params.get("host") || "localhost",
      port,
      database: database !== "" ? database : params.get("dbname") ?? resolvedUser,
      user: resolvedUser,
      password: password ?? params.get("password"),
      sslMode: sslModeOf(params.get("sslmode") ?? undefined),
      caCertPath: params.get("sslrootcert"),
      connectTimeoutSec: timeout === null ? null : Number(timeout) || null
    }
  }
}

// ---------------------------------------------------------------------------
// Quick filters
// ---------------------------------------------------------------------------

const prefixes: ReadonlyArray<readonly [string, FilterOp]> = [
  [">=", "ge"],
  ["<=", "le"],
  ["<>", "ne"],
  ["!=", "ne"],
  [">", "gt"],
  ["<", "lt"],
  ["=", "eq"]
]

export const parseQuickFilter = (column: string, input: string): ColumnFilter | null => {
  const text = input.trim()
  if (text === "") return null
  const lower = text.toLowerCase()
  if (lower === "null" || lower === "is null") return { column, op: "isNull", value: "" }
  if (lower === "!null" || lower === "not null" || lower === "is not null") return { column, op: "notNull", value: "" }
  for (const [prefix, op] of prefixes) {
    if (text.startsWith(prefix)) {
      const value = text.slice(prefix.length).trim()
      return value === "" ? null : { column, op, value }
    }
  }
  return { column, op: "contains", value: text }
}

const kindGroups: ReadonlyArray<KindGroup> = [
  { id: "tables", label: "Tables", kinds: ["table", "partitionedTable", "foreignTable"] },
  { id: "views", label: "Views", kinds: ["view"] },
  { id: "materializedViews", label: "Materialized views", kinds: ["materializedView"] },
  { id: "functions", label: "Functions", kinds: ["function", "procedure"] },
  { id: "sequences", label: "Sequences", kinds: ["sequence"] },
  { id: "types", label: "Enum types", kinds: ["enum"] }
]

const kindLabels: Record<ObjectKind, string> = {
  table: "Table",
  partitionedTable: "Partitioned table",
  foreignTable: "Foreign table",
  view: "View",
  materializedView: "Materialized view",
  function: "Function",
  procedure: "Procedure",
  sequence: "Sequence",
  enum: "Enum type"
}

export const PostgresDialect: Dialect = {
  engine: "postgres",
  displayName: "PostgreSQL",
  defaultPort: 5432,
  defaultDatabase: "postgres",
  defaultUser: "postgres",
  kindGroups,
  kindLabel: (kind) => kindLabels[kind],
  quoteIdent,
  qualify,
  literal,
  typedLiteral,
  selectSql,
  pageSql: (query, offset, limit) => `${selectSql(query)} LIMIT ${limit} OFFSET ${offset}`,
  countSql: (query) => `SELECT count(*) FROM ${qualify(query.table)}${whereClause(query)}`,
  lookupWhere: keyClause,
  explainSql: (sql, { analyze }) =>
    analyze ? `EXPLAIN (ANALYZE, BUFFERS, VERBOSE, FORMAT JSON) ${sql}` : `EXPLAIN (VERBOSE, FORMAT JSON) ${sql}`,
  updateSql: (table, set, key) =>
    `UPDATE ${qualify(table)} SET ${
      set.map(({ column, value }) => `${quoteIdent(column)} = ${literal(value)}`).join(", ")
    } WHERE ${keyClause(key)};`,
  insertSql: (table, values) =>
    values.length === 0
      ? `INSERT INTO ${qualify(table)} DEFAULT VALUES;`
      : `INSERT INTO ${qualify(table)} (${values.map((v) => quoteIdent(v.column)).join(", ")}) VALUES (${
        values.map((v) => literal(v.value)).join(", ")
      });`,
  deleteSql: (table, key) => `DELETE FROM ${qualify(table)} WHERE ${keyClause(key)};`,
  insertRowsSql: (table, columns, rows) =>
    `INSERT INTO ${qualify(table)} (${columns.map((c) => quoteIdent(c.name)).join(", ")}) VALUES\n${
      rows.map((row) => `  (${row.map((cell, i) => typedLiteral(cell, columns[i]?.category ?? "text")).join(", ")})`)
        .join(",\n")
    };`,
  splitStatements,
  isWrite,
  parseUrl,
  parseQuickFilter
}
