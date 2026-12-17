import { validationError } from './errors.js'
import { isIP } from 'node:net'

export const CONNECTION_KINDS = Object.freeze(['sqlite', 'postgres', 'mysql'])
// No unverified "encrypt only" mode in the first version: either verify the
// certificate and hostname, or make the user explicitly disable TLS.
export const SSL_MODES = Object.freeze(['verify-full', 'disable'])
export const DEFAULT_PORTS = Object.freeze({ postgres: 5432, mysql: 3306 })

const NAME_MAX = 80
const PATH_MAX = 1024
const HOST_MAX = 253
const DATABASE_MAX = 128
const USERNAME_MAX = 128
const PASSWORD_MAX = 2048

const HOSTNAME_PATTERN = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/
const CONTROL = /[\u0000-\u001f\u007f]/

function bad(message) {
  return validationError(message)
}

function text(value, field, max, { min = 1, trim = true } = {}) {
  if (typeof value !== 'string') throw bad(`${field} must be a string.`)
  const normalized = trim ? value.trim() : value
  if (normalized.length < min || normalized.length > max || normalized.includes('\0') || CONTROL.test(normalized)) {
    throw bad(`${field} is invalid.`)
  }
  return normalized
}

function onlyKeys(object, allowed, label) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw bad(`${label} must be an object.`)
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) throw bad(`Unexpected field "${key}" in ${label}.`)
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw bad(`Invalid field "${key}".`)
  }
}

export function normalizeSqlitePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > PATH_MAX) {
    throw bad('sqlitePath must be a relative path up to 1024 characters.')
  }
  if (value.includes('\0') || CONTROL.test(value)) throw bad('sqlitePath contains invalid characters.')
  if (/^[A-Za-z]:/.test(value) || value.startsWith('/') || value.startsWith('\\')) {
    throw bad('sqlitePath must be relative to the selected registered workspace.')
  }
  const parts = value.split(/[\\/]/)
  if (parts.some((part) => part === '' || part === '.' || part === '..' || part.includes(':'))) {
    throw bad('sqlitePath must not contain empty, dot, parent or drive segments.')
  }
  return parts.join('/')
}

export function validatePassword(value, field = 'password') {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.length > PASSWORD_MAX || value.includes('\0')) {
    throw bad(`${field} is invalid.`)
  }
  return value
}

export function normalizeCredentials(input, { allowClear = false } = {}) {
  if (input === undefined) return { password: undefined, changed: false, cleared: false, remember: undefined }
  onlyKeys(input, allowClear ? ['password', 'clearPassword', 'remember'] : ['password', 'remember'], 'credentials')
  const password = input.password === undefined ? undefined : validatePassword(input.password)
  if (allowClear && input.clearPassword !== undefined && typeof input.clearPassword !== 'boolean') {
    throw bad('clearPassword must be a boolean.')
  }
  if (input.remember !== undefined && typeof input.remember !== 'boolean') {
    throw bad('remember must be a boolean.')
  }
  return {
    password,
    changed: password !== undefined,
    cleared: allowClear && input.clearPassword === true,
    remember: input.remember,
  }
}

/** Validate and canonicalize a browser draft. Credentials are never part of this object. */
export function normalizeConnectionInput(input) {
  onlyKeys(input, ['kind', 'name', 'sqlitePath', 'host', 'port', 'database', 'username', 'sslMode'], 'connection')
  if (typeof input.kind !== 'string' || !CONNECTION_KINDS.includes(input.kind)) {
    throw bad('kind must be sqlite, postgres or mysql.')
  }
  const name = text(input.name, 'name', NAME_MAX)
  if (input.kind === 'sqlite') {
    for (const field of ['host', 'port', 'database', 'username', 'sslMode']) {
      if (Object.hasOwn(input, field)) throw bad(`${field} is not valid for a SQLite connection.`)
    }
    return Object.freeze({ kind: 'sqlite', name, sqlitePath: normalizeSqlitePath(input.sqlitePath) })
  }
  if (Object.hasOwn(input, 'sqlitePath')) throw bad('sqlitePath is only valid for a SQLite connection.')
  if (typeof input.host !== 'string') throw bad('host must be a string.')
  const host = input.host.trim().toLowerCase()
  if (host.length < 1 || host.length > HOST_MAX || host.includes('%') || (isIP(host) === 0 && !HOSTNAME_PATTERN.test(host))) {
    throw bad('host must be a hostname or IP address without scheme, path or credentials.')
  }
  const port = input.port === undefined || input.port === null ? DEFAULT_PORTS[input.kind] : input.port
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw bad('port must be an integer from 1 to 65535.')
  // A database is no longer mandatory for a network connection. MySQL may be
  // saved without a default database and the user chooses one per operation;
  // PostgreSQL uses the stored value as its editable guide/maintenance DB and
  // falls back to the always-present "postgres" maintenance database.
  let database
  if (input.database !== undefined && input.database !== null) {
    if (typeof input.database !== 'string') throw bad('database must be a string.')
    if (input.database.trim().length > 0) database = text(input.database, 'database', DATABASE_MAX)
  }
  if (database === undefined && input.kind === 'postgres') database = 'postgres'
  const username = text(input.username, 'username', USERNAME_MAX)
  const sslMode = input.sslMode === undefined ? 'verify-full' : input.sslMode
  if (typeof sslMode !== 'string' || !SSL_MODES.includes(sslMode)) {
    throw bad('sslMode must be verify-full or disable.')
  }
  return Object.freeze({
    kind: input.kind,
    name,
    host,
    port,
    ...(database === undefined ? {} : { database }),
    username,
    sslMode,
  })
}

export function normalizeStoredConnection(value) {
  onlyKeys(value, ['id', 'workspaceId', 'createdAt', 'updatedAt', 'kind', 'name', 'sqlitePath', 'host', 'port', 'database', 'username', 'sslMode'], 'stored connection')
  if (typeof value.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(value.id)) throw bad('Stored connection id is invalid.')
  if (typeof value.workspaceId !== 'string' || value.workspaceId.length === 0 || value.workspaceId.length > 160) {
    throw bad('Stored connection workspaceId is invalid.')
  }
  for (const field of ['createdAt', 'updatedAt']) {
    if (typeof value[field] !== 'string' || Number.isNaN(Date.parse(value[field]))) throw bad(`Stored ${field} is invalid.`)
  }
  const draft = {}
  for (const field of ['kind', 'name', 'sqlitePath', 'host', 'port', 'database', 'username', 'sslMode']) {
    if (Object.hasOwn(value, field)) draft[field] = value[field]
  }
  const normalized = normalizeConnectionInput(draft)
  // Stored records are always canonical; per-kind optional fields must be absent.
  if (normalized.kind === 'sqlite') {
    for (const field of ['host', 'port', 'database', 'username', 'sslMode']) {
      if (Object.hasOwn(value, field)) throw bad(`Stored SQLite connection has unexpected ${field}.`)
    }
  } else if (Object.hasOwn(value, 'sqlitePath')) {
    throw bad('Stored network connection has unexpected sqlitePath.')
  }
  return Object.freeze({
    id: value.id,
    workspaceId: value.workspaceId,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    ...normalized,
  })
}

export function publicConnection(record, hasPassword = false, credential = null) {
  const result = {
    id: record.id,
    name: record.name,
    kind: record.kind,
    ...(record.kind === 'sqlite'
      ? { sqlitePath: record.sqlitePath }
      : {
          host: record.host,
          port: record.port,
          ...(record.database === undefined ? {} : { database: record.database }),
          username: record.username,
          sslMode: record.sslMode,
          hasPassword,
        }),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
  if (record.kind !== 'sqlite' && credential && typeof credential === 'object') {
    // Presence-only, credential-safe DTO fields: no envelope, ciphertext,
    // fingerprint, binding input or plaintext ever crosses the Host route.
    result.rememberCredential = credential.rememberCredential === true
    result.remembered = credential.remembered === true
    result.credentialUnreadable = credential.credentialUnreadable === true
    result.credentialStorage = credential.credentialStorage === 'windows-dpapi' ? 'windows-dpapi' : 'unavailable'
  }
  return result
}
