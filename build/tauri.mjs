// Keep externalBin out of cargo test, the dev bridge and tauri dev. Include
// it for both pnpm tauri build and a separate pnpm tauri bundle invocation.
import cli from "@tauri-apps/cli"
const args = process.argv.slice(2)
if (["build", "bundle"].includes(args[0])) {
  args.splice(1, 0, "--config", JSON.stringify({ bundle: { externalBin: ["binaries/datadan-cli"] } }))
}
await cli.run(args, "pnpm tauri")
