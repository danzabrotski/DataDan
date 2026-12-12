import { Schema } from "effect"

export const SavedQuery = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  favorite: Schema.optionalKey(Schema.Boolean),
  folder: Schema.String,
  sql: Schema.String
})
export type SavedQuery = typeof SavedQuery.Type

export const Library = Schema.Struct({
  serial: Schema.Int,
  folders: Schema.Array(Schema.String),
  queries: Schema.Array(SavedQuery)
})
export type Library = typeof Library.Type
export const Libraries = Schema.Record(Schema.String, Library)
export const emptyLibrary: Library = { serial: 0, folders: [], queries: [] }

export const putQuery = (library: Library, project: string, query: SavedQuery) => {
  const creating = query.id === ""
  const serial = library.serial + Number(creating)
  const saved = creating ? { ...query, id: JSON.stringify([project, serial]) } : query
  const queries = creating ? [...library.queries, saved] : library.queries.map(q => q.id === saved.id ? saved : q)
  return { library: { ...library, serial, queries }, saved }
}
