/**
 * Turns `EXPLAIN (FORMAT JSON)` output into rows for a readable plan tree:
 * each node with its depth, estimates, actuals and its own (exclusive) time.
 */
import { Option, Predicate } from "effect"

export interface PlanNode {
  readonly depth: number
  readonly title: string
  readonly detail: ReadonlyArray<string>
  readonly estimatedRows: number | null
  readonly actualRows: number | null
  readonly loops: number | null
  readonly totalCost: number | null
  /** Time spent in this node alone, all loops (ms); null without ANALYZE. */
  readonly selfMs: number | null
  readonly totalMs: number | null
}

export interface Plan {
  readonly nodes: ReadonlyArray<PlanNode>
  readonly planningMs: number | null
  readonly executionMs: number | null
  readonly analyzed: boolean
}

type Json = Record<string, unknown>

const num = (value: unknown): number | null => (Predicate.isNumber(value) ? value : null)
const str = (value: unknown): string | null => (Predicate.isString(value) ? value : null)

const describe = (node: Json): { title: string; detail: Array<string> } => {
  const type = str(node["Node Type"]) ?? "Node"
  const join = str(node["Join Type"])
  const relation = str(node["Relation Name"])
  const alias = str(node["Alias"])
  const index = str(node["Index Name"])
  const title = [
    join !== null && type.includes("Join") ? `${join} ${type}` : type,
    index !== null ? `using ${index}` : null,
    relation !== null ? `on ${relation}${alias !== null && alias !== relation ? ` ${alias}` : ""}` : null
  ].filter(Predicate.isNotNull).join(" ")
  const detail: Array<string> = []
  for (const key of ["Index Cond", "Hash Cond", "Merge Cond", "Join Filter", "Filter", "Recheck Cond", "One-Time Filter"]) {
    const value = str(node[key])
    if (value !== null) detail.push(`${key}: ${value}`)
  }
  const sortKey = node["Sort Key"]
  if (Array.isArray(sortKey)) detail.push(`Sort Key: ${sortKey.join(", ")}`)
  const groupKey = node["Group Key"]
  if (Array.isArray(groupKey)) detail.push(`Group Key: ${groupKey.join(", ")}`)
  const removed = num(node["Rows Removed by Filter"])
  if (removed !== null && removed > 0) detail.push(`Rows removed by filter: ${removed}`)
  const method = str(node["Sort Method"])
  if (method !== null) detail.push(`Sort: ${method}${num(node["Sort Space Used"]) !== null ? `, ${num(node["Sort Space Used"])} kB` : ""}`)
  const hits = num(node["Shared Hit Blocks"])
  const reads = num(node["Shared Read Blocks"])
  if (hits !== null || reads !== null) detail.push(`Buffers: shared hit=${hits ?? 0} read=${reads ?? 0}`)
  return { title, detail }
}

const walk = (node: Json, depth: number, out: Array<PlanNode>) => {
  const { detail, title } = describe(node)
  const children = Array.isArray(node["Plans"]) ? (node["Plans"] as Array<Json>) : []
  const loops = num(node["Actual Loops"])
  const total = num(node["Actual Total Time"])
  const totalAll = total === null ? null : total * (loops ?? 1)
  const childrenTime = children.reduce((sum, child) => {
    const t = num(child["Actual Total Time"])
    return sum + (t === null ? 0 : t * (num(child["Actual Loops"]) ?? 1))
  }, 0)
  out.push({
    depth,
    title,
    detail,
    estimatedRows: num(node["Plan Rows"]),
    actualRows: num(node["Actual Rows"]),
    loops,
    totalCost: num(node["Total Cost"]),
    selfMs: totalAll === null ? null : Math.max(0, totalAll - childrenTime),
    totalMs: totalAll
  })
  for (const child of children) walk(child, depth + 1, out)
}

/** Parses the single JSON cell of an EXPLAIN (FORMAT JSON) result. */
export const parsePlan = (text: string): Option.Option<Plan> => {
  try {
    const parsed: unknown = JSON.parse(text)
    const root = Array.isArray(parsed) ? parsed[0] : parsed
    if (!Predicate.isObject(root) || !("Plan" in root) || !Predicate.isObject(root["Plan"])) return Option.none()
    const nodes: Array<PlanNode> = []
    walk(root["Plan"] as Json, 0, nodes)
    const planningMs = num((root as Json)["Planning Time"])
    const executionMs = num((root as Json)["Execution Time"])
    return Option.some({ nodes, planningMs, executionMs, analyzed: executionMs !== null })
  } catch {
    return Option.none()
  }
}
