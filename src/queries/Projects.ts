import { Query } from "effect/ui"
import { Effect, Schema } from "effect"
import { BackendError } from "../domain/Errors.ts"
import { Project, sortProjects } from "../domain/Project.ts"
import { Backend } from "../services/Backend.ts"

/**
 * Commands that change projects invalidate this tag; deleting a project also
 * deletes its connections, so that Command invalidates `ConnectionsTag` too.
 */
export const ProjectsTag = Query.Tag("projects")

/** Every project, Default project first, then by name. */
export class ListProjects extends Query.Service<ListProjects>()("datadan/ListProjects", {
  success: Schema.Array(Project),
  error: BackendError,
  staleTime: "Infinity",
  tags: [ProjectsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return () => Effect.map(backend.listProjects, sortProjects)
  }))
}
