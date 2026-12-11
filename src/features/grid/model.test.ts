import { describe, expect, it } from "@effect/vitest"
import type { ColumnInfo, ForeignKeyInfo } from "../../domain/Catalog.ts"
import { PostgresDialect } from "../../drivers/postgres/PostgresDialect.ts"
import {
  booleanChoices,
  booleanDraft,
  booleanValue,
  boundsOf,
  dateOf,
  display,
  displayColumns,
  emptyStaged,
  enumChoices,
  enumHighlight,
  foreignKeyWhere,
  formatRows,
  formInputOf,
  formRows,
  pickerOf,
  timeOf,
  jsonTokens,
  keyId,
  keyOf,
  moveEnumHighlight,
  normalizeRanges,
  pagesFor,
  parseTsv,
  rangesSize,
  selectedRanges,
  selectionContains,
  stagedCount,
  stagedStatements,
  toggleRow,
  withDate,
  withTime
} from "./model.ts"

const column = (name: string, typeCategory: ColumnInfo["typeCategory"] = "text"): ColumnInfo => ({
  name,
  position: 1,
  dataType: "text",
  typeCategory,
  nullable: true,
  default: null,
  isPrimaryKey: name === "id",
  isIdentity: false,
  generated: null,
  comment: null,
  foreignKey: null,
  enumValues: null
})

const table = { schema: "public", name: "t" }

describe("columns", () => {
  it("puts pinned columns first, honours the order and drops hidden ones", () => {
    const columns = ["id", "a", "b", "c"].map((n) => column(n))
    expect(displayColumns(columns, ["c", "a"], ["b"], ["id"]).map((c) => c.name)).toEqual(["id", "c", "a"])
  })
})

describe("pages", () => {
  it("covers the visible rows with a page of overscan near the edges", () => {
    expect(pagesFor(0, 30, 1_000_000)).toEqual([0])
    expect(pagesFor(190, 230, 1_000_000)).toEqual([0, 1])
    expect(pagesFor(410, 450, 1_000_000)).toEqual([1, 2])
    expect(pagesFor(999_990, 999_999, 1_000_000)).toEqual([4999])
    expect(pagesFor(0, 10, 0)).toEqual([])
  })
})

describe("display", () => {
  it("tells NULL from an empty string and formats by type", () => {
    expect(display(null, "text")).toEqual({ kind: "null", text: "NULL", truncated: false })
    expect(display("", "text")).toEqual({ kind: "empty", text: "", truncated: false })
    expect(display("t", "boolean").text).toBe("true")
    expect(display("\\x0102", "bytea").text).toBe("\\x0102 (2 B)")
    expect(display("a\nb", "text")).toMatchObject({ text: "a ⏎ b", truncated: true })
    expect(display("x".repeat(400), "text").truncated).toBe(true)
    expect(display("12.50", "numeric").kind).toBe("number")
  })
})

describe("selection", () => {
  it("normalises a selection made in any direction, and whole rows", () => {
    expect(boundsOf({ anchor: { row: 5, col: 3 }, focus: { row: 2, col: 1 }, rows: false }, 10))
      .toEqual({ top: 2, bottom: 5, left: 1, right: 3 })
    expect(boundsOf({ anchor: { row: 1, col: 3 }, focus: { row: 2, col: 3 }, rows: true }, 10))
      .toEqual({ top: 1, bottom: 2, left: 0, right: 9 })
  })

  it("merges overlapping and touching row ranges", () => {
    expect(normalizeRanges([{ top: 8, bottom: 9 }, { top: 1, bottom: 3 }, { top: 4, bottom: 5 }, { top: 2, bottom: 2 }]))
      .toEqual([{ top: 1, bottom: 5 }, { top: 8, bottom: 9 }])
    expect(rangesSize([{ top: 1, bottom: 5 }, { top: 8, bottom: 9 }])).toBe(7)
  })

  it("adds rows to a row selection with ⌘-click and takes them out again", () => {
    const first = toggleRow(null, 2)
    expect(first).toEqual({ anchor: { row: 2, col: 0 }, focus: { row: 2, col: 0 }, rows: true, extra: [] })
    const two = toggleRow(first, 5)!
    expect(selectedRanges(two)).toEqual([{ top: 2, bottom: 2 }, { top: 5, bottom: 5 }])
    expect(selectionContains(two, 4, 5, 3)).toBe(true)
    expect(selectionContains(two, 4, 3, 0)).toBe(false)
    // ⇧ extends the active range only; the ⌘-picked row stays.
    const extended = { ...two, focus: { row: 7, col: 0 } }
    expect(selectedRanges(extended)).toEqual([{ top: 2, bottom: 2 }, { top: 5, bottom: 7 }])
    // Taking a row out of the middle splits its range; the cursor lands next to it.
    const split = toggleRow(extended, 6)!
    expect(selectedRanges(split)).toEqual([{ top: 2, bottom: 2 }, { top: 5, bottom: 5 }, { top: 7, bottom: 7 }])
    expect(split.focus.row).toBe(7)
    expect(toggleRow(toggleRow(first, 2), 2)).toEqual(first)
    expect(toggleRow(first, 2)).toBeNull()
  })

  it("starts a new row selection when ⌘-clicking from a cell selection", () => {
    const cells = { anchor: { row: 1, col: 1 }, focus: { row: 3, col: 2 }, rows: false }
    expect(selectedRanges(toggleRow(cells, 9)!)).toEqual([{ top: 9, bottom: 9 }])
  })
})

describe("copy formats", () => {
  const columns = [{ name: "id", category: "integer" as const }, { name: "note", category: "text" as const }, {
    name: "data",
    category: "json" as const
  }]
  const rows = [["1", "a,b", "{\"x\":1}"], ["2", null, null]]
  const options = { header: true, dialect: PostgresDialect, table }

  it("writes TSV and CSV with a header and quoting", () => {
    expect(formatRows("tsv", columns, rows, options)).toBe("id\tnote\tdata\n1\ta,b\t{\"x\":1}\n2\t\t")
    expect(formatRows("csv", columns, rows, options)).toBe("id,note,data\n1,\"a,b\",\"{\"\"x\"\":1}\"\n2,,")
  })

  it("writes typed JSON and SQL INSERT", () => {
    expect(JSON.parse(formatRows("json", columns, rows, options))).toEqual([
      { id: 1, note: "a,b", data: { x: 1 } },
      { id: 2, note: null, data: null }
    ])
    expect(formatRows("sql", columns, rows, options)).toBe(
      "INSERT INTO public.t (id, note, data) VALUES\n  (1, 'a,b', '{\"x\":1}'),\n  (2, NULL, NULL);"
    )
  })
})

describe("staged edits", () => {
  const columns = [column("id", "integer"), column("name")]
  it("keys rows by their primary key", () => {
    expect(keyOf(["7", "x"], columns, ["id"])).toEqual([{ column: "id", value: "7" }])
    expect(keyOf(["7", "x"], columns, [])).toBeNull()
    expect(keyOf([null, "x"], columns, ["id"])).toBeNull()
  })

  it("turns updates, deletes and inserts into statements that each expect one row", () => {
    const key = [{ column: "id", value: "7" }]
    const other = [{ column: "id", value: "8" }]
    const staged = {
      ...emptyStaged,
      updates: { [keyId(key)]: { key, set: { name: "y" } }, [keyId(other)]: { key: other, set: { name: "gone" } } },
      deletes: { [keyId(other)]: other },
      inserts: [{ id: "n1", values: { name: "new" } }]
    }
    expect(stagedCount(staged)).toBe(3)
    expect(stagedStatements(staged, PostgresDialect, table)).toEqual([
      { sql: "UPDATE public.t SET name = 'y' WHERE id = '7';", expectedRows: 1 },
      { sql: "DELETE FROM public.t WHERE id = '8';", expectedRows: 1 },
      { sql: "INSERT INTO public.t (name) VALUES ('new');", expectedRows: 1 }
    ])
  })
})

describe("boolean editor", () => {
  it("lists true and false, and NULL only when the column takes it", () => {
    expect(booleanChoices(false)).toEqual(["true", "false"])
    expect(booleanChoices(true)).toEqual(["true", "false", "NULL"])
  })

  it("shows a value as its choice and stages a choice as t, f or NULL", () => {
    expect(booleanDraft("t", false)).toBe("true")
    expect(booleanDraft("f", true)).toBe("false")
    expect(booleanDraft(null, true)).toBe("NULL")
    expect(booleanDraft(null, false)).toBe("")
    expect(booleanValue("true")).toBe("t")
    expect(booleanValue("False")).toBe("f")
    expect(booleanValue("NULL")).toBeNull()
    expect(booleanValue("")).toBeNull()
    expect(booleanValue("yes")).toBe("yes")
  })
})

describe("foreign keys", () => {
  const fk: ForeignKeyInfo = {
    name: "orders_user_fk",
    schema: "sales",
    table: "orders",
    columns: ["user_id"],
    refSchema: "public",
    refTable: "users",
    refColumns: ["id"],
    onUpdate: "NO ACTION",
    onDelete: "CASCADE"
  }
  it("builds the lookup for both directions and skips NULL keys", () => {
    expect(foreignKeyWhere(fk, ["1", "42"], [{ name: "id" }, { name: "user_id" }], PostgresDialect, "outgoing")).toBe("id = '42'")
    expect(foreignKeyWhere(fk, ["42"], [{ name: "id" }], PostgresDialect, "incoming")).toBe("user_id = '42'")
    expect(foreignKeyWhere(fk, ["1", null], [{ name: "id" }, { name: "user_id" }], PostgresDialect, "outgoing")).toBeNull()
  })
})

describe("jsonTokens", () => {
  it("tells keys from string values and keeps every character", () => {
    const text = '{\n  "id": "Lx9",\n  "n": -1.5e3,\n  "ok": true,\n  "x": null\n}'
    const tokens = jsonTokens(text)
    expect(tokens.map((t) => t.text).join("")).toBe(text)
    const kinds = tokens.filter((t) => t.kind !== "plain" && t.kind !== "punct").map((t) => [t.kind, t.text])
    expect(kinds).toEqual([
      ["key", '"id"'],
      ["string", '"Lx9"'],
      ["key", '"n"'],
      ["number", "-1.5e3"],
      ["key", '"ok"'],
      ["literal", "true"],
      ["key", '"x"'],
      ["literal", "null"]
    ])
  })

  it("handles escapes, unterminated strings and non-JSON text", () => {
    const text = '{"a\\"b": "say \\"hi\\"", "open: nullish 12ab'
    const tokens = jsonTokens(text)
    expect(tokens.map((t) => t.text).join("")).toBe(text)
    expect(tokens.find((t) => t.kind === "key")?.text).toBe('"a\\"b"')
    expect(tokens.some((t) => t.kind === "literal")).toBe(false)
  })
})

describe("row form", () => {
  it("picks a control from the column type and the value the form opened with", () => {
    expect(formInputOf("boolean", "t")).toBe("boolean")
    expect(formInputOf("json", "{}")).toBe("multiline")
    expect(formInputOf("text", "short")).toBe("line")
    expect(formInputOf("text", null)).toBe("line")
    expect(formInputOf("text", "a\nb")).toBe("multiline")
    expect(formInputOf("text", "x".repeat(81))).toBe("multiline")
  })

  it("sizes a text area to its lines, between 3 and 12", () => {
    expect(formRows("one")).toBe(3)
    expect(formRows("1\n2\n3\n4\n5")).toBe(5)
    expect(formRows("\n".repeat(40))).toBe(12)
  })
})

describe("parseTsv", () => {
  it("splits rows and fields, ignoring one trailing newline", () => {
    expect(parseTsv("a\tb\r\nc\t\n")).toEqual([["a", "b"], ["c", ""]])
  })
  it("reads NULL as a NULL and a quoted \"NULL\" as text", () => {
    expect(parseTsv("NULL\t\"NULL\"\tnull")).toEqual([[null, "NULL", "null"]])
  })
  it("keeps tabs, newlines and quotes inside a quoted field", () => {
    expect(parseTsv("\"a\tb\nc \"\"q\"\"\"\tx")).toEqual([["a\tb\nc \"q\"", "x"]])
  })
  it("takes a stray quote literally", () => {
    expect(parseTsv("\"open\tx\n5\" tall")).toEqual([["\"open", "x"], ["5\" tall"]])
  })
})

describe("enums", () => {
  const labels = ["NEW", "READY", "FAILED", "ALREADY_SENT"]

  it("lists every label until the draft stops naming one, then those containing it", () => {
    expect(enumChoices(labels, "")).toEqual(labels)
    expect(enumChoices(labels, "READY")).toEqual(labels)
    expect(enumChoices(labels, "read")).toEqual(["READY", "ALREADY_SENT"])
    expect(enumChoices(labels, "zzz")).toEqual([])
  })

  it("highlights the moved-to choice, else the named one, else a typed draft's first match", () => {
    expect(enumHighlight(labels, "FAILED", null)).toBe(2)
    expect(enumHighlight(["READY", "ALREADY_SENT"], "read", null)).toBe(0)
    expect(enumHighlight(labels, "", null)).toBeNull()
    expect(enumHighlight([], "zzz", null)).toBeNull()
    expect(enumHighlight(labels, "FAILED", 0)).toBe(0)
    expect(enumHighlight(["READY"], "re", 3)).toBe(0)
  })

  it("moves the highlight with wraparound", () => {
    expect(moveEnumHighlight(labels, 3, 1)).toBe(0)
    expect(moveEnumHighlight(labels, 0, -1)).toBe(3)
    expect(moveEnumHighlight(labels, null, 1)).toBe(0)
    expect(moveEnumHighlight(labels, null, -1)).toBe(3)
    expect(moveEnumHighlight([], null, 1)).toBeNull()
  })
})

describe("dates", () => {
  it("picks a day, a time or both, by column type", () => {
    expect(pickerOf("date")).toEqual({ date: true, time: false })
    expect(pickerOf("timestamp")).toEqual({ date: true, time: true })
    expect(pickerOf("timestamptz")).toEqual({ date: true, time: true })
    expect(pickerOf("time")).toEqual({ date: false, time: true })
    expect(pickerOf("interval")).toBe(null)
    expect(pickerOf("text")).toBe(null)
  })

  it("reads the day a value starts with", () => {
    expect(dateOf("2026-11-24 14:45:16.8743")).toBe("2026-11-24")
    expect(dateOf("2026-11-24")).toBe("2026-11-24")
    expect(dateOf("2026-02-30")).toBe(null)
    expect(dateOf("")).toBe(null)
    expect(dateOf("now")).toBe(null)
  })

  it("changes the day and keeps the time and zone", () => {
    expect(withDate("2026-11-24 14:45:16.8743", "timestamp", "2026-12-01")).toBe("2026-12-01 14:45:16.8743")
    expect(withDate("2026-11-24 14:45:16+00", "timestamptz", "2026-12-01")).toBe("2026-12-01 14:45:16+00")
    expect(withDate("2026-11-24", "date", "2026-12-01")).toBe("2026-12-01")
  })

  it("starts a value with no date at midnight", () => {
    expect(withDate("", "date", "2026-12-01")).toBe("2026-12-01")
    expect(withDate("", "timestamp", "2026-12-01")).toBe("2026-12-01 00:00:00")
    expect(withDate("garbage", "timestamptz", "2026-12-01")).toBe("2026-12-01 00:00:00+00")
  })
})

describe("times", () => {
  it("reads the time of a timestamp or a time", () => {
    expect(timeOf("2026-11-24 14:45:16.8743", "timestamp")).toEqual({ hour: 14, minute: 45, second: 16 })
    expect(timeOf("2026-11-24 14:45:16+00", "timestamptz")).toEqual({ hour: 14, minute: 45, second: 16 })
    expect(timeOf("09:30", "time")).toEqual({ hour: 9, minute: 30, second: 0 })
    expect(timeOf("2026-11-24", "timestamp")).toBe(null)
    expect(timeOf("25:00", "time")).toBe(null)
  })

  it("changes the time and keeps the date, fraction and zone", () => {
    const time = { hour: 9, minute: 5, second: 16 }
    expect(withTime("2026-11-24 14:45:16.8743", "timestamp", time, "2000-01-01")).toBe("2026-11-24 09:05:16.8743")
    expect(withTime("2026-11-24 14:45:16.87+02", "timestamptz", time, "2000-01-01")).toBe("2026-11-24 09:05:16.87+02")
    expect(withTime("14:45:16+02", "time", time, "2000-01-01")).toBe("09:05:16+02")
  })

  it("drops the fraction when the second changes", () => {
    expect(withTime("2026-11-24 14:45:16.8743+00", "timestamptz", { hour: 14, minute: 45, second: 30 }, "2000-01-01"))
      .toBe("2026-11-24 14:45:30+00")
  })

  it("adds a time to a value with none", () => {
    const time = { hour: 8, minute: 0, second: 0 }
    expect(withTime("2026-11-24", "timestamp", time, "2000-01-01")).toBe("2026-11-24 08:00:00")
    expect(withTime("", "timestamptz", time, "2000-01-01")).toBe("2000-01-01 08:00:00+00")
    expect(withTime("", "time", time, "2000-01-01")).toBe("08:00:00")
  })
})
