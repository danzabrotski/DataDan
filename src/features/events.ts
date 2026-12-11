/**
 * Event payloads shared by several features (explorer, grid, palette): what
 * to open, and where.
 */
import { Schema } from "effect"
import { ObjectTarget, ObjectView } from "../domain/Workspace.ts"

export const OpenObjectRequest = {
  target: ObjectTarget,
  view: ObjectView,
  /** A condition for a data view, e.g. from following a foreign key; "" for none. */
  where: Schema.String
}

export const NewConsoleRequest = {
  connectionId: Schema.String,
  database: Schema.String,
  /** SQL to start the console with. */
  sql: Schema.String
}
