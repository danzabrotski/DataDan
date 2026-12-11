/**
 * Errors that cross the IPC boundary. The Rust side serialises `AppError`;
 * the Backend service decodes it into `BackendError`, whose `kind` the UI
 * turns into a sentence a person can act on.
 */
import { Schema } from "effect"

export const ErrorKind = Schema.Literals([
  "auth",
  "unreachable",
  "timeout",
  "tls",
  "tlsRequired",
  "databaseNotFound",
  "query",
  "cancelled",
  "readOnly",
  "notConnected",
  "connectionLost",
  "secretStore",
  "storage",
  "invalidInput",
  "internal"
])
export type ErrorKind = typeof ErrorKind.Type

/** The serialised error of every Tauri command. */
export const AppErrorWire = Schema.Struct({
  kind: ErrorKind,
  message: Schema.String,
  detail: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String),
  /** SQLSTATE for server errors. */
  code: Schema.NullOr(Schema.String),
  /** 1-based character position in the statement, for syntax errors. */
  position: Schema.NullOr(Schema.Number),
  /** Which statement of a batch failed (edits). */
  statementIndex: Schema.NullOr(Schema.Number)
})
export type AppErrorWire = typeof AppErrorWire.Type

export class BackendError extends Schema.TaggedError<BackendError>()("BackendError", {
  command: Schema.String,
  kind: ErrorKind,
  message: Schema.String,
  detail: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String),
  code: Schema.NullOr(Schema.String),
  position: Schema.NullOr(Schema.Number),
  statementIndex: Schema.NullOr(Schema.Number)
}) {}

/** A short title for an error, for headings and toasts. */
export const errorTitle = (kind: ErrorKind): string => {
  switch (kind) {
    case "auth":
      return "Authentication failed"
    case "unreachable":
      return "Can't reach the server"
    case "timeout":
      return "Timed out"
    case "tls":
      return "Secure connection failed"
    case "tlsRequired":
      return "The server requires SSL"
    case "databaseNotFound":
      return "Database not found"
    case "query":
      return "Query failed"
    case "cancelled":
      return "Cancelled"
    case "readOnly":
      return "This connection is read-only"
    case "notConnected":
      return "Not connected"
    case "connectionLost":
      return "Connection lost"
    case "secretStore":
      return "Keychain error"
    case "storage":
      return "Couldn't save settings"
    case "invalidInput":
      return "Invalid input"
    case "internal":
      return "Something went wrong"
  }
}

/** What the person can do about an error, when the server gave no hint. */
export const errorAdvice = (kind: ErrorKind): string | null => {
  switch (kind) {
    case "auth":
      return "Check the user name and password, then test again."
    case "unreachable":
      return "Check the host and port, and that the server is running and reachable from this machine."
    case "timeout":
      return "The server didn't answer in time. Check the network, or raise the timeout."
    case "tls":
      return "Check the SSL mode and CA certificate. verify-full also checks the host name."
    case "tlsRequired":
      return "Set SSL mode to require (or verify-ca / verify-full) and test again."
    case "databaseNotFound":
      return "Check the database name; it is case-sensitive."
    case "connectionLost":
      return "Reconnect and try again."
    case "secretStore":
      return "DataDan couldn't use the system keychain. Unlock it and try again."
    default:
      return null
  }
}

/** A decode failure at the IPC boundary: the backend answered with an unexpected shape. */
export const decodeFailure = (command: string, message: string): BackendError =>
  new BackendError({
    command,
    kind: "internal",
    message: `Unexpected response from ${command}: ${message}`,
    detail: null,
    hint: null,
    code: null,
    position: null,
    statementIndex: null
  })
