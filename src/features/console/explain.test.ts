import { describe, expect, it } from "@effect/vitest"
import { Option } from "effect"
import { parsePlan } from "./explain.ts"

describe("parsePlan", () => {
  it("flattens the plan tree with exclusive times", () => {
    const plan = parsePlan(JSON.stringify([{
      Plan: {
        "Node Type": "Hash Join",
        "Join Type": "Inner",
        "Hash Cond": "(o.user_id = u.id)",
        "Total Cost": 120,
        "Plan Rows": 100,
        "Actual Total Time": 10,
        "Actual Rows": 90,
        "Actual Loops": 1,
        Plans: [
          { "Node Type": "Seq Scan", "Relation Name": "orders", Alias: "o", "Actual Total Time": 4, "Actual Loops": 1, "Plan Rows": 1000, "Actual Rows": 1000 },
          { "Node Type": "Hash", "Actual Total Time": 3, "Actual Loops": 1, Plans: [{ "Node Type": "Index Scan", "Index Name": "users_pkey", "Relation Name": "users", Alias: "u", "Actual Total Time": 2.5, "Actual Loops": 1 }] }
        ]
      },
      "Planning Time": 0.2,
      "Execution Time": 10.5
    }]))
    expect(Option.isSome(plan)).toBe(true)
    const value = Option.getOrThrow(plan)
    expect(value.analyzed).toBe(true)
    expect(value.nodes.map((n) => [n.depth, n.title])).toEqual([
      [0, "Inner Hash Join"],
      [1, "Seq Scan on orders o"],
      [1, "Hash"],
      [2, "Index Scan using users_pkey on users u"]
    ])
    expect(value.nodes[0]!.selfMs).toBeCloseTo(3)
    expect(value.nodes[0]!.detail).toContain("Hash Cond: (o.user_id = u.id)")
  })

  it("rejects text that isn't a JSON plan", () => {
    expect(Option.isNone(parsePlan("Seq Scan on t"))).toBe(true)
  })
})
