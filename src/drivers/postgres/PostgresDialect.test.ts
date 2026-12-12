import { describe, expect, it } from "@effect/vitest"
import { statementAt } from "../Dialect.ts"
import { firstKeyword, literal, parseQuickFilter, parseUrl, PostgresDialect, quoteIdent, splitStatements } from "./PostgresDialect.ts"

describe("quoting", () => {
  it("leaves plain lower-case identifiers bare and quotes the rest", () => {
    expect(quoteIdent("users")).toBe("users")
    expect(quoteIdent("user")).toBe("\"user\"")
    expect(quoteIdent("CamelCase")).toBe("\"CamelCase\"")
    expect(quoteIdent("has space")).toBe("\"has space\"")
    expect(quoteIdent("we\"ird")).toBe("\"we\"\"ird\"")
  })

  it("writes literals with doubled quotes and NULL", () => {
    expect(literal(null)).toBe("NULL")
    expect(literal("it's")).toBe("'it''s'")
    expect(literal("")).toBe("''")
    expect(literal("back\\slash")).toBe("'back\\slash'")
  })

  it("keeps numbers and booleans unquoted in typed literals", () => {
    expect(PostgresDialect.typedLiteral("42", "integer")).toBe("42")
    expect(PostgresDialect.typedLiteral("1.5e3", "float")).toBe("1.5e3")
    expect(PostgresDialect.typedLiteral("NaN", "float")).toBe("'NaN'")
    expect(PostgresDialect.typedLiteral("t", "boolean")).toBe("TRUE")
    expect(PostgresDialect.typedLiteral("x", "text")).toBe("'x'")
  })
})

describe("generated SQL", () => {
  const query = {
    table: { schema: "sales", name: "Orders" },
    sort: [{ column: "created_at", direction: "desc" as const }],
    filters: [
      { column: "status", op: "contains" as const, value: "50%_off" },
      { column: "total", op: "gt" as const, value: "10" },
      { column: "note", op: "isNull" as const, value: "" }
    ],
    where: "customer_id = 7",
    stableOrder: ["id"]
  }

  it("builds a page with filters, the raw WHERE, sort and the stable order", () => {
    expect(PostgresDialect.pageSql(query, 400, 200)).toBe(
      "SELECT * FROM sales.\"Orders\" WHERE status::text ILIKE '%50\\%\\_off%' AND total > '10' AND note IS NULL " +
        "AND (customer_id = 7) ORDER BY created_at DESC, id ASC LIMIT 200 OFFSET 400"
    )
  })

  it("counts with the same filters and no order", () => {
    expect(PostgresDialect.countSql(query)).toBe(
      "SELECT count(*) FROM sales.\"Orders\" WHERE status::text ILIKE '%50\\%\\_off%' AND total > '10' AND note IS NULL " +
        "AND (customer_id = 7)"
    )
  })

  it("does not repeat a sorted key in the stable order", () => {
    const sql = PostgresDialect.selectSql({ ...query, filters: [], where: "", sort: [{ column: "id", direction: "desc" }] })
    expect(sql).toBe("SELECT * FROM sales.\"Orders\" ORDER BY id DESC")
  })

  it("builds UPDATE, INSERT and DELETE keyed by the primary key", () => {
    const table = { schema: "public", name: "users" }
    expect(PostgresDialect.updateSql(table, [{ column: "name", value: "O'Hara" }, { column: "bio", value: null }], [
      { column: "id", value: "3" }
    ])).toBe("UPDATE public.users SET name = 'O''Hara', bio = NULL WHERE id = '3';")
    expect(PostgresDialect.insertSql(table, [{ column: "name", value: "Ann" }])).toBe(
      "INSERT INTO public.users (name) VALUES ('Ann');"
    )
    expect(PostgresDialect.insertSql(table, [])).toBe("INSERT INTO public.users DEFAULT VALUES;")
    expect(PostgresDialect.deleteSql(table, [{ column: "id", value: "3" }, { column: "org", value: "a" }])).toBe(
      "DELETE FROM public.users WHERE id = '3' AND org = 'a';"
    )
  })

  it("copies rows as one multi-row INSERT", () => {
    expect(PostgresDialect.insertRowsSql({ schema: "public", name: "t" }, [
      { name: "id", category: "integer" },
      { name: "name", category: "text" }
    ], [["1", "a"], ["2", null]])).toBe("INSERT INTO public.t (id, name) VALUES\n  (1, 'a'),\n  (2, NULL);")
  })
})

describe("splitStatements", () => {
  it("splits at top-level semicolons and records offsets", () => {
    const text = "select 1;\n  select 2 ;\n\n-- trailing comment"
    const statements = splitStatements(text)
    expect(statements.map((s) => s.sql)).toEqual(["select 1", "select 2"])
    expect(text.slice(statements[1]!.from, statements[1]!.to)).toBe("select 2")
  })

  it("keeps semicolons inside strings, identifiers, comments and dollar quotes", () => {
    const text = [
      "select ';' as a, \"semi;colon\" from t; -- x;y",
      "/* outer /* nested; */ still; */ select E'it\\'s;' ;",
      "create function f() returns int language plpgsql as $body$ begin return 1; end; $body$;",
      "select $$a;b$$"
    ].join("\n")
    expect(splitStatements(text).map((s) => s.sql)).toEqual([
      "select ';' as a, \"semi;colon\" from t",
      "select E'it\\'s;'",
      "create function f() returns int language plpgsql as $body$ begin return 1; end; $body$",
      "select $$a;b$$"
    ])
  })

  it("keeps BEGIN ATOMIC bodies whole", () => {
    const text = "create function g(a int) returns int begin atomic select case when a > 0 then 1 else 2 end; end; select 3"
    expect(splitStatements(text).map((s) => s.sql)).toEqual([
      "create function g(a int) returns int begin atomic select case when a > 0 then 1 else 2 end; end",
      "select 3"
    ])
  })

  it("finds the statement under the cursor", () => {
    const text = "select 1;\nselect 2;\nselect 3"
    const statements = splitStatements(text)
    expect(statementAt(statements, 0)?.sql).toBe("select 1")
    expect(statementAt(statements, text.indexOf("2"))?.sql).toBe("select 2")
    // Just after a semicolon, the statement before it.
    expect(statementAt(statements, text.indexOf(";") + 1)?.sql).toBe("select 1")
    expect(statementAt(statements, text.length)?.sql).toBe("select 3")
  })
})

describe("parseUrl", () => {
  it("reads a full postgres URL", () => {
    expect(parseUrl("postgres://app%40corp:p%40ss@db.example.com:6543/shop?sslmode=verify-full&connect_timeout=5"))
      .toEqual({
        _tag: "Parsed",
        url: {
          host: "db.example.com",
          port: 6543,
          database: "shop",
          user: "app@corp",
          password: "p@ss",
          sslMode: "verify-full",
          caCertPath: null,
          connectTimeoutSec: 5
        }
      })
  })

  it("defaults the port and database and reads IPv6 hosts", () => {
    const parsed = parseUrl("postgresql://bob@[::1]/")
    expect(parsed._tag === "Parsed" && parsed.url).toMatchObject({ host: "::1", port: 5432, database: "bob", user: "bob" })
  })

  it("reads libpq keyword=value settings", () => {
    const parsed = parseUrl("host=localhost port=5433 dbname=app user=me password='a b' sslmode=require")
    expect(parsed._tag === "Parsed" && parsed.url).toMatchObject({
      host: "localhost",
      port: 5433,
      database: "app",
      user: "me",
      password: "a b",
      sslMode: "require"
    })
  })

  it("rejects bad ports and multiple hosts", () => {
    expect(parseUrl("postgres://h:99999/db")._tag).toBe("Invalid")
    expect(parseUrl("postgres://a,b/db")._tag).toBe("Invalid")
    expect(parseUrl("")._tag).toBe("Invalid")
  })
})

describe("quick filters and keywords", () => {
  it("reads operators, null checks and substrings", () => {
    expect(parseQuickFilter("n", ">= 10")).toEqual({ column: "n", op: "ge", value: "10" })
    expect(parseQuickFilter("n", "!=x")).toEqual({ column: "n", op: "ne", value: "x" })
    expect(parseQuickFilter("n", "null")).toEqual({ column: "n", op: "isNull", value: "" })
    expect(parseQuickFilter("n", "!null")).toEqual({ column: "n", op: "notNull", value: "" })
    expect(parseQuickFilter("n", "abc")).toEqual({ column: "n", op: "contains", value: "abc" })
    expect(parseQuickFilter("n", "  ")).toBeNull()
  })

  it("classifies statements that write", () => {
    expect(firstKeyword("/* c */ -- x\n (select 1)")).toBe("select")
    expect(PostgresDialect.isWrite("update t set a = 1")).toBe(true)
    expect(PostgresDialect.isWrite("with d as (delete from t returning *) select * from d")).toBe(true)
    expect(PostgresDialect.isWrite("select * from t")).toBe(false)
  })
})

it("classifies production writes using unquoted words", () => {
  for (const sql of ["update t set a=1", "-- example\n delete from t", "truncate t", "/* a /* nested */ b */ DROP table t"]) {
    expect(PostgresDialect.isWrite(sql)).toBe(true)
  }
  expect(PostgresDialect.isWrite("with a as (select 'update', $$delete$$) select * from a /* merge */")).toBe(false)
})
