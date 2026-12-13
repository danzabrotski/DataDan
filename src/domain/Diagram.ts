import { Effect, Option, Schema } from "effect"

const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })
export type Point = typeof Point.Type
export const Layout = Schema.Struct({
  positions: Schema.Record(Schema.String, Point),
  viewport: Schema.Struct({ ...Point.fields, zoom: Schema.Finite.check(Schema.isGreaterThan(0)) }),
  initial: Schema.Array(Schema.String)
})
export type Layout = typeof Layout.Type

export const DiagramLayouts = Schema.Struct({
  current: Schema.NullOr(Layout),
  named: Schema.Record(Schema.String, Layout)
})
export type DiagramLayouts = typeof DiagramLayouts.Type
export const emptyDiagram: DiagramLayouts = { current: null, named: {} }

// A corrupt diagram should never cost someone their console drafts.
export const Diagrams = Schema.Record(Schema.String, Schema.Record(Schema.String,
  DiagramLayouts.pipe(Schema.catchDecoding(() => Effect.succeed(Option.some(emptyDiagram))))
)).pipe(Schema.catchDecoding(() => Effect.succeed(Option.some({}))))
