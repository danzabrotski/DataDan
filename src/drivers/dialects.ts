import type { Engine } from "../domain/Connection.ts"
import type { Dialect } from "./Dialect.ts"
import { PostgresDialect } from "./postgres/PostgresDialect.ts"

const dialects: Record<Engine, Dialect> = {
  postgres: PostgresDialect
}

/** The dialect of an engine. Every engine in `Engine` must have one. */
export const dialectFor = (engine: Engine): Dialect => dialects[engine]
