/**
 * Connection profiles: the non-secret metadata of a saved connection, and
 * the password changes that travel next to it. A password never appears in a
 * profile; it lives in the OS keychain and only the Rust side reads it.
 */
import { Redacted, Schema } from "effect"

/** Database engines DataDan can talk to. Adding one means a Dialect and a Rust driver. */
export const Engine = Schema.Literals(["postgres"])
export type Engine = typeof Engine.Type

export const SslMode = Schema.Literals(["disable", "prefer", "require", "verify-ca", "verify-full"])
export type SslMode = typeof SslMode.Type

export const sslModes: ReadonlyArray<SslMode> = SslMode.literals

export const ColorTag = Schema.Literals(["gray", "red", "orange", "yellow", "green", "teal", "blue", "purple"])
export type ColorTag = typeof ColorTag.Type

export const colorTags: ReadonlyArray<ColorTag> = ColorTag.literals

export const SslSettings = Schema.Struct({
  mode: SslMode,
  /** A PEM file with the CA certificate(s) used by verify-ca / verify-full. */
  caCertPath: Schema.NullOr(Schema.String)
})
export type SslSettings = typeof SslSettings.Type

/**
 * How DataDan reaches the server. v1 connects directly; an SSH tunnel will
 * be another member, so profiles saved today keep decoding.
 */
export const Transport = Schema.Union([Schema.TaggedStruct("Direct", {})])
export type Transport = typeof Transport.Type

export const Environment = Schema.Struct({
  label: Schema.String, confirmSql: Schema.Boolean, confirmEdits: Schema.Boolean
})
export const production = (p?: ConnectionProfile) =>
  p?.environment?.label.trim().toLowerCase() === "production" ? p.environment : undefined

/** What the editor sends when saving or testing a profile. */
export const ConnectionProfileInput = Schema.Struct({
  id: Schema.String,
  /** The project the connection belongs to; it must exist. */
  projectId: Schema.String,
  engine: Engine,
  name: Schema.String,
  environment: Schema.optionalKey(Environment),
  color: ColorTag,
  host: Schema.String,
  port: Schema.Int,
  database: Schema.String,
  user: Schema.String,
  ssl: SslSettings,
  connectTimeoutSec: Schema.Int,
  readOnly: Schema.Boolean,
  transport: Transport
})
export type ConnectionProfileInput = typeof ConnectionProfileInput.Type

export const CliAccess = Schema.Literals(["disabled", "catalog", "readOnly"])
export type CliAccess = typeof CliAccess.Type

export const sameCliTarget = (a: ConnectionProfileInput, b: ConnectionProfileInput) =>
  a.id === b.id && a.projectId === b.projectId && a.engine === b.engine && a.host === b.host &&
  a.port === b.port && a.user === b.user && a.database === b.database && a.readOnly === b.readOnly &&
  a.ssl.mode === b.ssl.mode && a.ssl.caCertPath === b.ssl.caCertPath && a.transport._tag === b.transport._tag &&
  a.environment?.label === b.environment?.label && a.environment?.confirmSql === b.environment?.confirmSql &&
  a.environment?.confirmEdits === b.environment?.confirmEdits

/** A saved profile as the backend returns it. */
export const ConnectionProfile = Schema.Struct({
  ...ConnectionProfileInput.fields,
  cliAccess: Schema.optionalKey(CliAccess),
  /** Whether the keychain holds a password for this profile. */
  hasPassword: Schema.Boolean,
  createdAt: Schema.String,
  updatedAt: Schema.String
})
export type ConnectionProfile = typeof ConnectionProfile.Type

/**
 * The password part of a save or a test. `Keep` uses whatever the keychain
 * already holds for the profile's id, so the editor never needs to read it.
 */
export const PasswordChange = Schema.Union([
  Schema.TaggedStruct("Keep", {}),
  Schema.TaggedStruct("Set", { value: Schema.Redacted(Schema.String) }),
  Schema.TaggedStruct("Clear", {})
])
export type PasswordChange = typeof PasswordChange.Type

export const PasswordChanges = {
  keep: (): PasswordChange => ({ _tag: "Keep" }),
  clear: (): PasswordChange => ({ _tag: "Clear" }),
  set: (value: Redacted.Redacted<string>): PasswordChange => ({ _tag: "Set", value })
}

/** The JSON shape of a PasswordChange on the IPC wire (the only place it is unwrapped). */
export type PasswordChangeWire =
  | { readonly _tag: "Keep" }
  | { readonly _tag: "Set"; readonly value: string }
  | { readonly _tag: "Clear" }

export const passwordChangeToWire = (change: PasswordChange): PasswordChangeWire =>
  change._tag === "Set" ? { _tag: "Set", value: Redacted.value(change.value) } : change

export const TestResult = Schema.Struct({
  serverVersion: Schema.String,
  latencyMs: Schema.Number,
  tls: Schema.Boolean
})
export type TestResult = typeof TestResult.Type

/** An open connection to one database of a profile. */
export const SessionInfo = Schema.Struct({
  sessionId: Schema.String,
  connectionId: Schema.String,
  database: Schema.String,
  serverVersion: Schema.String,
  user: Schema.String,
  readOnly: Schema.Boolean
})
export type SessionInfo = typeof SessionInfo.Type

export const defaultProfile = (id: string, projectId: string): ConnectionProfileInput => ({
  id,
  projectId,
  engine: "postgres",
  name: "",
  color: "blue",
  host: "localhost",
  port: 5432,
  database: "postgres",
  user: "postgres",
  ssl: { mode: "prefer", caCertPath: null },
  connectTimeoutSec: 10,
  readOnly: false,
  transport: { _tag: "Direct" }
})

export const toInput = (profile: ConnectionProfile): ConnectionProfileInput => ({
  id: profile.id,
  projectId: profile.projectId,
  engine: profile.engine,
  name: profile.name,
  ...(profile.environment && { environment: profile.environment }),
  color: profile.color,
  host: profile.host,
  port: profile.port,
  database: profile.database,
  user: profile.user,
  ssl: profile.ssl,
  connectTimeoutSec: profile.connectTimeoutSec,
  readOnly: profile.readOnly,
  transport: profile.transport
})
