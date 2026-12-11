import { assert, describe, it } from "@effect/vitest"
import { Schema } from "effect"
import { DEFAULT_PROJECT_ID, monogram, Project, sortProjects } from "./Project.ts"

/** A real `projects_list` answer from the Rust backend (through the dev bridge). */
const fromRust: unknown = JSON.parse(
  `[{"createdAt":"2026-12-11T19:26:01.049Z","icon":null,"id":"default","name":"Default project","updatedAt":"2026-12-11T19:26:01.049Z"},` +
    `{"createdAt":"2026-12-11T19:26:04.470Z","icon":{"dataUrl":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAHUlEQVR4AQESAO3/AJidnTSYnaI0AKeTkzSnk5M0S3kIFAMpnw4AAAAASUVORK5CYII=","source":{"_tag":"File","fileName":"tiny.png"}},` +
    `"id":"7d1c0b9e-3f6a-4c55-9a3e-2b8f1e0d4c21","name":"Shop","updatedAt":"2026-12-11T19:26:04.487Z"}]`
)

describe("Project", () => {
  it("decodes the Rust shape, with and without an icon", () => {
    const [plain, withIcon] = Schema.decodeUnknownSync(Schema.Array(Project))(fromRust)
    assert.strictEqual(plain?.id, DEFAULT_PROJECT_ID)
    assert.isNull(plain?.icon)
    assert.deepStrictEqual(withIcon?.icon?.source, { _tag: "File", fileName: "tiny.png" })
    assert.match(withIcon?.icon?.dataUrl ?? "", /^data:image\/png;base64,/)
  })

  it("decodes a URL source and refuses an unknown one", () => {
    const decode = Schema.decodeUnknownSync(Project)
    const project = {
      id: "p",
      name: "P",
      icon: { dataUrl: "data:image/svg+xml;base64,PHN2Zz4=", source: { _tag: "Url", url: "https://x.test/a.svg" } },
      createdAt: "t",
      updatedAt: "t"
    }
    assert.deepStrictEqual(decode(project).icon?.source, { _tag: "Url", url: "https://x.test/a.svg" })
    assert.throws(() => decode({ ...project, icon: { ...project.icon, source: { _tag: "Clipboard" } } }))
  })

  it("monograms and order", () => {
    assert.strictEqual(monogram("  shop"), "S")
    assert.strictEqual(monogram("élan"), "É")
    assert.strictEqual(monogram(""), "?")
    const p = (id: string, name: string) => ({ id, name, icon: null, createdAt: "", updatedAt: "" })
    assert.deepStrictEqual(
      sortProjects([p("b", "beta"), p(DEFAULT_PROJECT_ID, "Zed"), p("a", "Alpha")]).map((x) => x.id),
      [DEFAULT_PROJECT_ID, "a", "b"]
    )
  })
})
