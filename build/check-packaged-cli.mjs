import { execFileSync } from "node:child_process"
import { readFileSync, mkdtempSync, symlinkSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import assert from "node:assert/strict"

const version = JSON.parse(readFileSync("package.json")).version
const cli = resolve(process.argv[2])
const home = mkdtempSync(join(tmpdir(), "DataDan package "))
try {
  const windows = process.platform === "win32"
  const command = windows ? cli : join(home, "datadan")
  if (windows) {
    // The PE machine field immediately follows the signature at e_lfanew.
    const machine = path => {
      const binary = readFileSync(path)
      return binary.readUInt16LE(binary.readUInt32LE(0x3c) + 4)
    }
    assert.equal(machine(cli), machine(join(dirname(cli), "datadan.exe")))
  } else {
    symlinkSync(cli, command)
  }
  const run = (...args) => execFileSync(command, args, {
    encoding: "utf8", env: { ...process.env, HOME: home, XDG_DATA_HOME: home }
  })
  assert.equal(run("--version").trim(), "datadan " + version)
  assert.match(run("query", "--help"), /--connection/)
  assert.match(run("completions", windows ? "powershell" : "bash"), /datadan/)
  if (!windows) {
    const data = JSON.parse(run("connections", "list", "--json"))
    assert.equal(data.version, 1)
    assert.deepEqual(data.connections, [])
  }
  console.log("Packaged CLI passed", cli, version)
} finally {
  rmSync(home, { recursive: true })
}
