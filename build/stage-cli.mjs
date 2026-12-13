import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const cargo = (...args) => execFileSync("cargo", args, { encoding: "utf8" })
const metadata = JSON.parse(cargo("metadata", "--no-deps", "--locked", "--format-version", "1"))
const version = JSON.parse(readFileSync("package.json")).version
const packages = metadata.packages.filter(p => metadata.workspace_members.includes(p.id))
if (packages.some(p => p.version !== version) || JSON.parse(readFileSync("src-tauri/tauri.conf.json")).version !== version) {
  throw new Error("Desktop, CLI, core and package versions must match")
}
if (process.argv.includes("--check")) process.exit(0)

const host = execFileSync("rustc", ["-vV"], { encoding: "utf8" }).match(/^host: (.+)$/m)[1]
const triple = process.env.TAURI_ENV_TARGET_TRIPLE || host
const debug = process.env.TAURI_ENV_DEBUG === "true"
const name = "datadan-cli" + (triple.includes("windows") ? ".exe" : "")
const build = target => {
  const args = ["build", "--locked", "-p", "datadan-cli"]
  if (!debug) args.push("--release")
  if (target !== host) args.push("--target", target)
  execFileSync("cargo", args, { stdio: "inherit" })
  return join(metadata.target_directory, target === host ? "" : target, debug ? "debug" : "release", name)
}
mkdirSync("src-tauri/binaries", { recursive: true })
const stage = target => {
  const binary = build(target)
  const dest = join("src-tauri/binaries", "datadan-cli-" + target + (target.includes("windows") ? ".exe" : ""))
  copyFileSync(binary, dest)
  return dest
}
if (triple === "universal-apple-darwin") {
  const slices = ["aarch64-apple-darwin", "x86_64-apple-darwin"].map(stage)
  execFileSync("lipo", ["-create", ...slices, "-output", "src-tauri/binaries/datadan-cli-" + triple])
} else {
  const staged = stage(triple)
  if (triple === host && execFileSync(staged, ["--version"], { encoding: "utf8" }).trim() !== "datadan " + version) {
    throw new Error("Bundled CLI version mismatch")
  }
}
