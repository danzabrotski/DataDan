/**
 * Projects: named groups of connections with an optional image icon. One
 * project is active at a time; there is always at least one, and the
 * Default project (id `default`) holds what had no project before 0.2.
 */
import { Schema } from "effect"

/** The Default project's fixed id. */
export const DEFAULT_PROJECT_ID = "default"

/** The longest project name, in characters (the backend checks it too). */
export const PROJECT_NAME_MAX = 64

/** Where an icon came from. The image itself is stored by the backend; the source is shown, never fetched again. */
export const ProjectIconSource = Schema.Union([
  Schema.TaggedStruct("File", { fileName: Schema.String }),
  Schema.TaggedStruct("Url", { url: Schema.String })
])
export type ProjectIconSource = typeof ProjectIconSource.Type

/** The stored icon as a `data:` URL (PNG or SVG), so the CSP stays `img-src 'self' data:`. */
export const ProjectIcon = Schema.Struct({
  dataUrl: Schema.String,
  source: ProjectIconSource
})
export type ProjectIcon = typeof ProjectIcon.Type

export const Project = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  icon: Schema.NullOr(ProjectIcon),
  createdAt: Schema.String,
  updatedAt: Schema.String
})
export type Project = typeof Project.Type

/** Where an icon is read from: a file chosen in the dialog, or an address (an image, or a website). */
export const IconInput = Schema.Union([
  Schema.TaggedStruct("File", { path: Schema.String }),
  Schema.TaggedStruct("Url", { url: Schema.String })
])
export type IconInput = typeof IconInput.Type

/** What the editor sends to create or rename a project. */
export const ProjectInput = Schema.Struct({
  id: Schema.String,
  name: Schema.String
})
export type ProjectInput = typeof ProjectInput.Type

/** The first letter of the name, for the monogram tile shown when there is no icon. */
export const monogram = (name: string): string => {
  const first = Array.from(name.trim())[0]
  return first === undefined ? "?" : first.toLocaleUpperCase()
}

/** Projects in a stable order: Default project first, then by name. */
export const sortProjects = (projects: ReadonlyArray<Project>): ReadonlyArray<Project> =>
  [...projects].sort((a, b) =>
    a.id === DEFAULT_PROJECT_ID ? -1 : b.id === DEFAULT_PROJECT_ID ? 1 : a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  )
