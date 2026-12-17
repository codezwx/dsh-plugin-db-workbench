/**
 * Whole-database native transfer helpers.
 *
 * Network databases are transferred with vendor CLI tools and argv arrays
 * (shell: false). Credentials are passed only through the child environment.
 * SQLite transfers use Node's built-in DatabaseSync. Every client path is
 * relative to a registered workspace and every destination is published
 * atomically after the source operation has succeeded.
 *
 * Public operations return a plain result object or throw a WorkbenchError.
 * Failures that may have executed part of a script carry
 * `error.details.mayHavePartialEffect === true`; callers must not retry
 * writes automatically.
 */

import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  accessSync,
  constants as fsConstants,
  createReadStream,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs'
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  unlink,
} from 'node:fs/promises'
import { isIP } from 'node:net'
import {
  basename,
  dirname,
  delimiter as pathDelimiter,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
  win32 as winPath,
} from 'node:path'
import { performance } from 'node:perf_hooks'
import { backup as sqliteBackup, DatabaseSync, constants as sqliteConstants } from 'node:sqlite'
import { StringDecoder } from 'node:string_decoder'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { WorkbenchError } from './errors.js'

const MAX_LOG_CHARS = 64 * 1024
const MAX_PATH_CHARS = 1024
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000
const MAX_TIMEOUT_MS = 24 * 60 * 60 * 1000
const DEFAULT_CHARSET = 'utf8mb4'
const DEFAULT_PG_ENCODING = 'UTF8'
const MYSQL_TOOLS = Object.freeze(['mysqldump', 'mysql'])
const POSTGRES_TOOLS = Object.freeze(['pg_dump', 'pg_restore', 'psql'])
const NETWORK_KINDS = new Set(['mysql', 'postgres'])
const OPERATIONS = new Set(['export', 'import', 'runSql'])
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/
const HOST_PATTERN = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/
const PG_CUSTOM_MAGIC = Buffer.from('PGDMP')
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'latin1')
const TMP_PREFIX = '.dsh-native-transfer-'

// ---------------------------------------------------------------------------
// Errors and small validators
// ---------------------------------------------------------------------------

function fail(code, message, { status = 400, details = undefined } = {}) {
  return new WorkbenchError(code, message, { status, details })
}

function failPath(code, message, status = 403) {
  return fail(code, message, { status })
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeKind(value) {
  const kind = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (kind === 'postgresql') return 'postgres'
  if (kind === 'postgres' || kind === 'mysql' || kind === 'sqlite') return kind
  throw fail('NATIVE_KIND_UNSUPPORTED', 'kind must be mysql, postgres or sqlite.')
}

function normalizeOperation(value) {
  if (typeof value !== 'string' || !OPERATIONS.has(value)) {
    throw fail('NATIVE_OPERATION_UNSUPPORTED', 'operation must be export, import or runSql.')
  }
  return value
}

function normalizeTimeout(value) {
  if (value === undefined || value === null) return DEFAULT_TIMEOUT_MS
  if (!Number.isInteger(value) || value <= 0 || value > MAX_TIMEOUT_MS) {
    throw fail('NATIVE_TIMEOUT_INVALID', `timeoutMs must be an integer from 1 to ${MAX_TIMEOUT_MS}.`)
  }
  return value
}

function normalizeCharset(value, label, fallback) {
  const normalized = value === undefined || value === null ? fallback : value
  if (typeof normalized !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(normalized)) {
    throw fail('NATIVE_CHARSET_INVALID', `${label} is not a valid character set name.`)
  }
  return normalized
}

function networkError(message) {
  return fail('NATIVE_CONNECTION_INVALID', message)
}

function validateHost(value) {
  if (typeof value !== 'string') throw networkError('host must be a hostname or IP address.')
  const host = value.trim().toLowerCase()
  if (host.length < 1 || host.length > 253 || host.includes('%') || (isIP(host) === 0 && !HOST_PATTERN.test(host))) {
    throw networkError('host must be a hostname or IP address without scheme, path or credentials.')
  }
  return host
}

function validatePort(value, kind) {
  const port = value === undefined || value === null ? (kind === 'mysql' ? 3306 : 5432) : value
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw networkError('port must be an integer from 1 to 65535.')
  return port
}

function validateUsername(value) {
  if (typeof value !== 'string') throw networkError('username must be a string.')
  const username = value.trim()
  if (username.length < 1 || username.length > 128 || CONTROL_CHARS.test(username)) {
    throw networkError('username is invalid.')
  }
  return username
}

function validatePassword(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string' || value.length > 2048 || value.includes('\0')) {
    throw networkError('password is invalid.')
  }
  return value
}

function validateDatabaseName(value, label = 'database') {
  if (typeof value !== 'string' || value.length < 1 || value.length > 128 || CONTROL_CHARS.test(value)) {
    throw networkError(`${label} must be a non-empty database name.`)
  }
  return value
}

function validateSslMode(value) {
  if (value === undefined || value === null) return 'verify-full'
  if (value !== 'verify-full' && value !== 'disable') {
    throw fail('NATIVE_SSL_MODE_UNSUPPORTED', 'Native transfer supports only verify-full (default) and explicit disable TLS modes.')
  }
  return value
}

function pickOption(options, connection, keys) {
  for (const key of keys) {
    if (options[key] !== undefined && options[key] !== null) return options[key]
  }
  for (const key of keys) {
    if (connection[key] !== undefined && connection[key] !== null) return connection[key]
  }
  return undefined
}

function normalizeNetworkConnection(options, kind) {
  const connection = isObject(options.connection) ? options.connection : {}
  const host = validateHost(pickOption(options, connection, ['host']))
  const port = validatePort(pickOption(options, connection, ['port']), kind)
  const username = validateUsername(pickOption(options, connection, ['username', 'user']))
  const password = validatePassword(pickOption(options, connection, ['password']))
  const sslMode = validateSslMode(pickOption(options, connection, ['sslMode']))
  const database = pickOption(options, connection, ['database'])
  const sourceDatabase = pickOption(options, connection, ['sourceDatabase'])
  const targetDatabase = pickOption(options, connection, ['targetDatabase'])
  return {
    host,
    port,
    username,
    password,
    sslMode,
    database: database === undefined ? undefined : validateDatabaseName(database),
    sourceDatabase: sourceDatabase === undefined ? undefined : validateDatabaseName(sourceDatabase, 'sourceDatabase'),
    targetDatabase: targetDatabase === undefined ? undefined : validateDatabaseName(targetDatabase, 'targetDatabase'),
  }
}

function databaseFor(connection, operation) {
  if (operation === 'export') {
    return validateDatabaseName(connection.sourceDatabase ?? connection.database, 'database')
  }
  return validateDatabaseName(connection.targetDatabase ?? connection.database, 'database')
}

function toolOverridesFrom(options) {
  const value = options.toolOverrides ?? options.tools ?? options.overrides
  return value === undefined || value === null ? {} : value
}

function abortError(message = 'The native transfer was cancelled.') {
  return fail('NATIVE_TRANSFER_ABORTED', message, { status: 499 })
}

function samePath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function isInside(root, candidate) {
  const rel = relative(root, candidate)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../') && !isAbsolute(rel)
}

function relativePosix(root, absolute) {
  return relative(root, absolute).split(sep).join('/')
}

// ---------------------------------------------------------------------------
// Tool discovery
// ---------------------------------------------------------------------------

function expectedToolBase(tool) {
  return process.platform === 'win32' ? `${tool}.exe` : tool
}

function toolBaseMatches(filePath, tool) {
  const base = basename(filePath)
  const expected = expectedToolBase(tool)
  return process.platform === 'win32' ? base.toLowerCase() === expected.toLowerCase() : base === expected
}

function asExecutableFile(candidate, tool = null) {
  try {
    const info = statSync(candidate)
    if (!info.isFile()) return null
    if (process.platform !== 'win32') accessSync(candidate, fsConstants.X_OK)
    const resolved = realpathSync(candidate)
    // Never let a configured directory, symlink or explicit override turn
    // `mysql`/`pg_dump` into an arbitrary executable with another name.
    if (tool && (!toolBaseMatches(candidate, tool) || !toolBaseMatches(resolved, tool))) return null
    return resolved
  } catch {
    return null
  }
}

function isAbsoluteHostPath(value) {
  return isAbsolute(value) || winPath.isAbsolute(value) || /^[A-Za-z]:/.test(value)
}

function explicitDirectory(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0') || !isAbsoluteHostPath(value)) {
    throw fail('NATIVE_TOOL_OVERRIDE_INVALID', `${label} must be an absolute directory path.`)
  }
  try {
    const canonical = realpathSync(value)
    if (!statSync(canonical).isDirectory()) throw new Error('not a directory')
    return canonical
  } catch {
    throw fail('NATIVE_TOOL_OVERRIDE_INVALID', `${label} is not an existing directory.`)
  }
}

function explicitToolFile(value, tool) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0') || !isAbsoluteHostPath(value)) {
    throw fail('NATIVE_TOOL_OVERRIDE_INVALID', `The explicit ${tool} path must be an absolute file path.`)
  }
  const found = asExecutableFile(value, tool)
  if (!found) throw fail('NATIVE_TOOL_OVERRIDE_INVALID', `The explicit ${tool} path is not an existing executable file.`)
  return found
}

function envDirectory(env, ...names) {
  for (const name of names) {
    const value = env[name]
    if (typeof value === 'string' && value.length > 0 && isAbsoluteHostPath(value)) return value
  }
  return undefined
}

function knownToolDirectories(kind, env = process.env) {
  const dirs = []
  if (kind === 'mysql') {
    const programFiles = envDirectory(env, 'ProgramFiles', 'ProgramW6432') ?? 'C:\\Program Files'
    dirs.push(join(programFiles, 'MySQL', 'MySQL Server 8.0', 'bin'))
    dirs.push('C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin')
    dirs.push(join(programFiles, 'MySQL', 'MySQL Server 8.4', 'bin'))
  } else if (kind === 'postgres') {
    const roots = new Set([
      envDirectory(env, 'ProgramFiles', 'ProgramW6432')
        ? join(envDirectory(env, 'ProgramFiles', 'ProgramW6432'), 'PostgreSQL')
        : undefined,
      'C:\\Program Files\\PostgreSQL',
    ])
    for (const root of roots) {
      if (!root) continue
      try {
        const versions = readdirSync(root, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && /^\d+(?:\.\d+)*$/.test(entry.name))
          .map((entry) => entry.name)
          .sort((a, b) => Number(b.split('.')[0]) - Number(a.split('.')[0]))
        for (const version of versions) dirs.push(join(root, version, 'bin'))
      } catch {
        // Not installed in the conventional location.
      }
    }
  }
  return [...new Set(dirs)]
}

function pathDirectories(env = process.env) {
  if (typeof env.PATH !== 'string' && typeof env.Path !== 'string') return []
  const raw = env.PATH ?? env.Path
  const dirs = []
  for (let entry of raw.split(pathDelimiter)) {
    entry = entry.trim().replace(/^"(.*)"$/, '$1')
    if (!entry || !isAbsoluteHostPath(entry)) continue
    dirs.push(entry)
  }
  return [...new Set(dirs)]
}

function findToolInDirectories(tool, directories) {
  const names = [expectedToolBase(tool)]
  for (const directory of directories) {
    for (const name of names) {
      const found = asExecutableFile(join(directory, name), tool)
      if (found) return found
    }
  }
  return null
}

/**
 * Resolve the native executables for a connection kind.
 *
 * `overrides` accepts tool-specific absolute file paths
 * (`{ mysqldump, mysql, pg_dump, pg_restore, psql }`) and/or an absolute
 * tools directory (`dir`, `toolDir`, `binDir`, `pgDir`, `mysqlDir`, ...).
 * Invalid explicit overrides throw; missing auto-discovered tools are null
 * in the result with a description under `errors`. SQLite needs no process
 * and resolves to `{ sqlite: 'node:sqlite', errors: {} }`.
 */
export function resolveNativeTools(kind, overrides = {}) {
  const normalized = normalizeKind(kind)
  if (normalized === 'sqlite') return { sqlite: 'node:sqlite', errors: {} }
  if (!isObject(overrides)) throw fail('NATIVE_TOOL_OVERRIDE_INVALID', 'Tool overrides must be an object.')
  const raw = isObject(overrides.tools) ? { ...overrides, ...overrides.tools } : overrides
  const names = normalized === 'mysql' ? MYSQL_TOOLS : POSTGRES_TOOLS

  const explicitDirs = []
  const addDirectory = (value, label) => {
    if (value !== undefined && value !== null) explicitDirs.push({ dir: explicitDirectory(value, label), label })
  }
  addDirectory(raw.dir, 'dir')
  addDirectory(raw.toolDir, 'toolDir')
  addDirectory(raw.binDir, 'binDir')
  if (normalized === 'mysql') {
    addDirectory(raw.mysqlDir, 'mysqlDir')
    addDirectory(raw.mysqlBinDir, 'mysqlBinDir')
  } else {
    addDirectory(raw.pgDir, 'pgDir')
    addDirectory(raw.postgresDir, 'postgresDir')
    addDirectory(raw.pgBinDir, 'pgBinDir')
  }

  const explicitTools = new Map()
  for (const name of names) {
    if (raw[name] !== undefined && raw[name] !== null) explicitTools.set(name, explicitToolFile(raw[name], name))
  }

  const searchDirs = [
    ...explicitDirs.map((entry) => entry.dir),
    ...knownToolDirectories(normalized, process.env),
    ...pathDirectories(process.env),
  ]
  const result = {}
  const errors = {}
  for (const name of names) {
    let found = explicitTools.get(name) ?? null
    if (!found) {
      // An explicitly supplied tool-specific binary always wins; if it was
      // given it has already been validated above and is never null here.
      found = findToolInDirectories(name, searchDirs)
    }
    result[name] = found
    if (!found) {
      errors[name] = normalized === 'mysql'
        ? 'MySQL 8 client tools were not found. Install MySQL 8 client tools or configure an explicit tools directory or binary path.'
        : 'PostgreSQL client tools were not found. Install PostgreSQL client tools or configure an explicit tools directory or binary path.'
    }
  }
  result.errors = errors
  return result
}

function requireTool(tools, name) {
  if (typeof tools[name] === 'string' && tools[name].length > 0) return tools[name]
  const message = tools.errors?.[name] ?? `The native ${name} tool is unavailable.`
  throw fail('NATIVE_TOOL_MISSING', message, { status: 503, details: { tool: name } })
}

// ---------------------------------------------------------------------------
// Workspace path safety
// ---------------------------------------------------------------------------

async function canonicalWorkspace(workspacePath) {
  if (typeof workspacePath !== 'string' || !isAbsolute(workspacePath) || workspacePath.length > MAX_PATH_CHARS) {
    throw fail('WORKSPACE_INVALID', 'workspacePath must be an absolute workspace directory.', { status: 400 })
  }
  let root
  let info
  try {
    root = await realpath(workspacePath)
    info = await stat(root)
  } catch {
    throw fail('WORKSPACE_UNAVAILABLE', 'The registered workspace directory is unavailable.', { status: 409 })
  }
  if (!info.isDirectory()) throw fail('WORKSPACE_UNAVAILABLE', 'The registered workspace is not a directory.', { status: 409 })
  return root
}

function parseWorkspaceRelative(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_CHARS) {
    throw fail('NATIVE_PATH_INVALID', `${label} must be a workspace-relative path.`, { status: 400 })
  }
  if (CONTROL_CHARS.test(value)) throw fail('NATIVE_PATH_INVALID', `${label} contains invalid characters.`, { status: 400 })
  if (isAbsoluteHostPath(value) || value.startsWith('/') || value.startsWith('\\')) {
    throw fail('NATIVE_PATH_NOT_RELATIVE', `${label} must be relative to the registered workspace; absolute paths are not accepted.`, { status: 400 })
  }
  const parts = value.split(/[\\/]/)
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') {
      throw fail('NATIVE_PATH_INVALID', `${label} must not contain empty, dot or parent segments.`, { status: 400 })
    }
    if (/[<>:"|?*\u0000-\u001f\u007f]/.test(part) || /[ .]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part)) {
      throw fail('NATIVE_PATH_INVALID', `${label} contains a segment that is not a safe workspace file name.`, { status: 400 })
    }
  }
  return { normalized: parts.join('/'), parts }
}

async function resolveInputFile(root, relativePath, label = 'inputPath') {
  const parsed = parseWorkspaceRelative(relativePath, label)
  const candidate = join(root, ...parsed.parts)
  let canonical
  try {
    canonical = await realpath(candidate)
  } catch {
    throw fail('NATIVE_INPUT_NOT_FOUND', `${label} was not found inside the registered workspace.`, { status: 404 })
  }
  if (!isInside(root, canonical)) {
    throw failPath('NATIVE_PATH_ESCAPE', `${label} resolves outside the registered workspace.`)
  }
  let info
  try {
    info = await stat(canonical)
  } catch {
    throw fail('NATIVE_INPUT_INVALID', `${label} is not readable.`, { status: 400 })
  }
  if (!info.isFile()) throw fail('NATIVE_INPUT_INVALID', `${label} is not a regular file.`, { status: 400 })
  return { absolute: canonical, relative: relativePosix(root, canonical), size: info.size }
}

async function resolveOutputFile(root, relativePath, label = 'outputPath') {
  const parsed = parseWorkspaceRelative(relativePath, label)
  const lexical = join(root, ...parsed.parts)
  const parentLexical = dirname(lexical)
  const base = basename(lexical)
  let parentReal
  try {
    parentReal = await realpath(parentLexical)
  } catch {
    throw fail('NATIVE_OUTPUT_DIRECTORY_UNAVAILABLE', `${label} must name a file inside an existing workspace directory.`, { status: 400 })
  }
  if (!samePath(parentReal, root) && !isInside(root, parentReal)) {
    throw failPath('NATIVE_PATH_ESCAPE', `${label} resolves outside the registered workspace.`)
  }
  const absolute = join(parentReal, base)
  if (!isInside(root, absolute)) throw failPath('NATIVE_PATH_ESCAPE', `${label} resolves outside the registered workspace.`)
  let exists = false
  let size = 0
  try {
    const info = await lstat(absolute)
    if (info.isSymbolicLink() || !info.isFile()) {
      throw fail('NATIVE_TARGET_INVALID', `${label} already exists and is not a regular file.`, { status: 409 })
    }
    exists = true
    size = info.size
  } catch (error) {
    if (error instanceof WorkbenchError) throw error
    if (error?.code !== 'ENOENT') {
      throw fail('NATIVE_TARGET_INVALID', `${label} could not be inspected safely.`, { status: 400 })
    }
  }
  return { absolute, relative: relativePosix(root, absolute), parentReal, exists, size }
}

function assertDistinctTarget(target, protectedPaths, label = 'outputPath') {
  for (const entry of protectedPaths) {
    if (entry && samePath(target.absolute, entry)) {
      throw fail('NATIVE_OUTPUT_CONFLICTS_SOURCE', `${label} must not be the source database, dump input or one of its sidecar files.`, { status: 400 })
    }
  }
}

async function assertParentUnchanged(root, target) {
  let current
  try {
    current = await realpath(target.parentReal)
  } catch {
    throw failPath('NATIVE_PATH_ESCAPE', `${target.relative} no longer resolves inside the registered workspace.`)
  }
  if (!samePath(current, target.parentReal) || (!samePath(current, root) && !isInside(root, current))) {
    throw failPath('NATIVE_PATH_ESCAPE', `${target.relative} no longer resolves inside the registered workspace.`)
  }
}

async function inspectFinalTarget(target) {
  try {
    const info = await lstat(target.absolute)
    if (info.isSymbolicLink() || !info.isFile()) {
      throw fail('NATIVE_TARGET_INVALID', `${target.relative} already exists and is not a regular file.`, { status: 409 })
    }
    return { exists: true, size: info.size }
  } catch (error) {
    if (error instanceof WorkbenchError) throw error
    if (error?.code === 'ENOENT') return { exists: false, size: 0 }
    throw fail('NATIVE_TARGET_INVALID', `${target.relative} could not be inspected safely.`, { status: 400 })
  }
}

async function reserveTempFile(parentReal) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = join(parentReal, `${TMP_PREFIX}${randomBytes(12).toString('hex')}.tmp`)
    try {
      const handle = await open(candidate, 'wx', 0o600)
      await handle.close()
      return candidate
    } catch (error) {
      if (error?.code !== 'EEXIST') {
        throw fail('NATIVE_TEMP_FAILED', 'Could not create a private temporary file inside the workspace.', { status: 500 })
      }
    }
  }
  throw fail('NATIVE_TEMP_FAILED', 'Could not allocate a unique temporary file inside the workspace.', { status: 500 })
}

async function reserveNonexistentTempFile(parentReal) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = join(parentReal, `${TMP_PREFIX}${randomBytes(12).toString('hex')}.tmp`)
    try {
      await lstat(candidate)
    } catch (error) {
      if (error?.code === 'ENOENT') return candidate
    }
  }
  throw fail('NATIVE_TEMP_FAILED', 'Could not allocate a unique temporary file inside the workspace.', { status: 500 })
}

async function safeUnlink(file) {
  if (!file) return
  try {
    await unlink(file)
  } catch {
    // Best-effort cleanup; the original failure is more useful to the caller.
  }
}

/**
 * Publish a fully written file. Without `overwrite`, a hard link makes the
 * no-clobber publication atomic; an explicit overwrite uses rename. The
 * destination directory is re-resolved after the long-running operation so a
 * directory symlink swapped in during a transfer cannot redirect the result.
 */
async function publishTempFile(tempPath, target, { root, overwrite, requireMagic = null }) {
  await assertParentUnchanged(root, target)
  const current = await inspectFinalTarget(target)
  if (current.exists && !overwrite) {
    throw fail('NATIVE_TARGET_EXISTS', `${target.relative} already exists. Choose a new output name or explicitly replace it.`, { status: 409 })
  }
  if (requireMagic) {
    let header
    try {
      const handle = await open(tempPath, 'r')
      try {
        header = Buffer.alloc(requireMagic.length)
        const { bytesRead } = await handle.read(header, 0, header.length, 0)
        if (bytesRead !== header.length) header = Buffer.alloc(0)
      } finally {
        await handle.close()
      }
    } catch {
      throw fail('NATIVE_EXPORT_INVALID', 'The native tool did not produce a readable export file.', { status: 500 })
    }
    if (!header.subarray(0, requireMagic.length).equals(requireMagic)) {
      throw fail('NATIVE_EXPORT_INVALID', 'The native tool produced an unexpected export format.', { status: 500 })
    }
  }
  if (overwrite) {
    await rename(tempPath, target.absolute)
    return
  }
  try {
    await link(tempPath, target.absolute)
    await safeUnlink(tempPath)
  } catch (error) {
    if (error?.code === 'EEXIST') {
      throw fail('NATIVE_TARGET_EXISTS', `${target.relative} already exists. Choose a new output name or explicitly replace it.`, { status: 409 })
    }
    if (['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EINVAL'].includes(error?.code)) {
      // Some filesystems do not support hard links. Keep the no-clobber
      // guarantee with a final check before rename on the same volume.
      const again = await inspectFinalTarget(target)
      if (again.exists) {
        throw fail('NATIVE_TARGET_EXISTS', `${target.relative} already exists. Choose a new output name or explicitly replace it.`, { status: 409 })
      }
      await rename(tempPath, target.absolute)
      return
    }
    throw fail('NATIVE_PUBLISH_FAILED', `Could not publish ${target.relative} atomically.`, { status: 500 })
  }
}

async function makePrivateTempDirectory(root) {
  try {
    const dir = await mkdtemp(join(root, TMP_PREFIX))
    try {
      await chmod(dir, 0o700)
    } catch {
      // chmod is best-effort on Windows; mkdtemp still creates an exclusive path.
    }
    return dir
  } catch {
    throw fail('NATIVE_TEMP_FAILED', 'Could not create a private temporary directory inside the workspace.', { status: 500 })
  }
}

// ---------------------------------------------------------------------------
// Log capture and credential redaction
// ---------------------------------------------------------------------------

class BoundedLog {
  constructor(limit = MAX_LOG_CHARS) {
    this.limit = limit
    this.text = ''
    this.truncated = false
  }

  append(value) {
    if (!value) return
    this.text += value
    if (this.text.length > this.limit) {
      this.text = this.text.slice(this.text.length - this.limit)
      this.truncated = true
    }
  }
}

/** Redact secrets even when a tool splits one across two output chunks. */
class SecretRedactor {
  constructor(secrets) {
    this.secrets = [...new Set(secrets.filter((secret) => typeof secret === 'string' && secret.length > 0))]
      .sort((a, b) => b.length - a.length)
    this.maxLength = this.secrets.reduce((max, secret) => Math.max(max, secret.length), 0)
    this.pending = ''
  }

  push(value) {
    if (!value) return ''
    if (this.secrets.length === 0) return value
    let buffer = this.pending + value
    let output = ''
    for (;;) {
      let bestIndex = -1
      let bestSecret = null
      for (const secret of this.secrets) {
        const index = buffer.indexOf(secret)
        if (index === -1) continue
        if (bestIndex === -1 || index < bestIndex || (index === bestIndex && secret.length > bestSecret.length)) {
          bestIndex = index
          bestSecret = secret
        }
      }
      if (bestIndex === -1) break
      output += `${buffer.slice(0, bestIndex)}[redacted]`
      buffer = buffer.slice(bestIndex + bestSecret.length)
    }
    let hold = 0
    const maximumHold = Math.min(buffer.length, this.maxLength - 1)
    for (let length = maximumHold; length > 0; length -= 1) {
      const suffix = buffer.slice(buffer.length - length)
      if (this.secrets.some((secret) => secret.length > length && secret.startsWith(suffix))) {
        hold = length
        break
      }
    }
    if (hold > 0) {
      this.pending = buffer.slice(buffer.length - hold)
      return output + buffer.slice(0, buffer.length - hold)
    }
    this.pending = ''
    return output + buffer
  }

  flush() {
    const rest = this.pending
    this.pending = ''
    return rest
  }
}

function passwordVariants(password) {
  if (typeof password !== 'string' || password.length === 0) return []
  const variants = new Set([password])
  try {
    const jsonEscaped = JSON.stringify(password).slice(1, -1)
    if (jsonEscaped) variants.add(jsonEscaped)
  } catch {
    // A lone surrogate cannot be represented in JSON; the raw form is enough.
  }
  try {
    const urlEncoded = encodeURIComponent(password)
    if (urlEncoded) variants.add(urlEncoded)
  } catch {
    // Ignore malformed surrogate pairs.
  }
  return [...variants]
}

// ---------------------------------------------------------------------------
// MySQL script client-command guard
// ---------------------------------------------------------------------------

// `delimiter` and `charset` are the only client commands we need to allow for
// ordinary dumps (routines use DELIMITER). Everything else that can read or
// write local files, spawn a shell, change the connection/database or control
// the interactive client is rejected. Any line starting with a backslash
// shortcut is rejected as well.
const MYSQL_ALLOWED_CLIENT_COMMANDS = new Set(['delimiter', 'charset'])
const MYSQL_FORBIDDEN_CLIENT_COMMANDS = new Set([
  'use', 'source', 'connect', 'system', 'shell', 'tee', 'pager', 'nopager',
  'edit', 'spool', 'notee', 'prompt', 'print', 'query_attributes', 'clear',
  'exit', 'quit', 'go', 'ego', 'help', 'status', 'rehash', 'warnings',
  'nowarning', 'ssl',
])

function forbiddenClientCommand(command, line) {
  return fail(
    'NATIVE_SCRIPT_FORBIDDEN_COMMAND',
    `The MySQL script contains a disallowed client command (${command}) at line ${line}. Remove local file, shell, connection and session directives; only DELIMITER and charset are accepted.`,
    { status: 400, details: { line, command } },
  )
}

/**
 * Incremental byte scanner for the prefix of each physical line. Bytes are
 * only inspected where the mysql client recognises client commands (the first
 * non-blank token of a line); everything else passes through untouched. This
 * is intentionally independent of SQL quoting: a dump or hostile script with
 * tricky quote state cannot hide a line-leading client command from us.
 */
class MysqlScriptScanner {
  constructor() {
    this.line = 1
    this.phase = 'leading'
    this.word = ''
  }

  scan(chunk) {
    for (let index = 0; index < chunk.length; index += 1) {
      const byte = chunk[index]
      if (this.phase === 'other') {
        if (byte === 0x0a) {
          this.line += 1
          this.phase = 'leading'
          this.word = ''
        }
        continue
      }
      if (this.phase === 'leading') {
        if (byte === 0x0a) {
          this.line += 1
          this.word = ''
          continue
        }
        if (byte <= 0x20) continue // spaces, tabs, CR and other ASCII controls
        if (byte === 0x5c) throw forbiddenClientCommand('\\\\', this.line)
        if ((byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a) || byte === 0x5f || byte === 0x3f) {
          this.phase = 'word'
          this.word = String.fromCharCode(byte).toLowerCase()
          continue
        }
        this.phase = 'other'
        continue
      }
      // phase === 'word'
      const isWordByte = (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a)
        || (byte >= 0x30 && byte <= 0x39) || byte === 0x5f || byte === 0x3f
      if (isWordByte) {
        if (this.word.length < 32) this.word += String.fromCharCode(byte).toLowerCase()
        continue
      }
      // Any non-word byte ends the token, even without whitespace. This is
      // conservative for forms such as `source'file'`.
      if (MYSQL_FORBIDDEN_CLIENT_COMMANDS.has(this.word)) throw forbiddenClientCommand(this.word, this.line)
      if (!MYSQL_ALLOWED_CLIENT_COMMANDS.has(this.word)) {
        // Ordinary SQL keyword/identifier: only the line prefix matters.
      }
      if (byte === 0x0a) {
        this.line += 1
        this.phase = 'leading'
        this.word = ''
      } else {
        this.phase = 'other'
      }
    }
  }
}

function checkAbort(signal) {
  if (signal?.aborted) throw abortError()
}

async function prescanMysqlScript(filePath, signal) {
  const scanner = new MysqlScriptScanner()
  const stream = createReadStream(filePath, { highWaterMark: 64 * 1024 })
  try {
    for await (const chunk of stream) {
      checkAbort(signal)
      scanner.scan(chunk)
    }
  } catch (error) {
    stream.destroy()
    throw error
  }
  checkAbort(signal)
}

class MysqlScriptGuard extends Transform {
  constructor() {
    super({ highWaterMark: 64 * 1024 })
    this.scanner = new MysqlScriptScanner()
  }

  _transform(chunk, encoding, callback) {
    try {
      this.scanner.scan(chunk)
      callback(null, chunk)
    } catch (error) {
      callback(error)
    }
  }

  _flush(callback) {
    try {
      // A command token at the very end of the file (no trailing newline) is
      // already classified when its last byte is read; nothing else is needed.
      callback()
    } catch (error) {
      callback(error)
    }
  }
}

// ---------------------------------------------------------------------------
// SQLite SQL script splitting
// ---------------------------------------------------------------------------

function splitSqliteStatements(text) {
  const statements = []
  let statementStart = 0
  let currentStartLine = 1
  let line = 1
  let sawCode = false
  let firstWord = ''
  let firstWords = []
  let triggerMode = false
  let triggerSeenBegin = false
  let triggerDepth = 0

  const reset = (start) => {
    statementStart = start
    sawCode = false
    firstWord = ''
    firstWords = []
    triggerMode = false
    triggerSeenBegin = false
    triggerDepth = 0
  }
  const pushStatement = (end) => {
    if (!sawCode) {
      reset(end + 1)
      return
    }
    statements.push({
      sql: text.slice(statementStart, end + 1).trim(),
      startLine: currentStartLine,
      firstWord,
      firstWords: [...firstWords],
    })
    reset(end + 1)
  }

  let i = 0
  const length = text.length
  while (i < length) {
    const ch = text[i]
    if (ch === '\n') {
      line += 1
      i += 1
      continue
    }
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if (ch === '-' && text[i + 1] === '-') {
      i += 2
      while (i < length && text[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2
      while (i < length) {
        if (text[i] === '\n') line += 1
        if (text[i] === '*' && text[i + 1] === '/') {
          i += 2
          break
        }
        i += 1
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      if (!sawCode) {
        sawCode = true
        currentStartLine = line
      }
      const quote = ch
      i += 1
      while (i < length) {
        if (text[i] === '\n') line += 1
        if (text[i] === quote) {
          if (text[i + 1] === quote) {
            i += 2
            continue
          }
          i += 1
          break
        }
        i += 1
      }
      continue
    }
    if (ch === '[') {
      if (!sawCode) {
        sawCode = true
        currentStartLine = line
      }
      i += 1
      while (i < length) {
        if (text[i] === '\n') line += 1
        if (text[i] === ']') {
          i += 1
          break
        }
        i += 1
      }
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      if (!sawCode) {
        sawCode = true
        currentStartLine = line
      }
      const start = i
      i += 1
      while (i < length && /[A-Za-z0-9_$]/.test(text[i])) i += 1
      const token = text.slice(start, i).toLowerCase()
      if (firstWords.length < 4) firstWords.push(token)
      if (!firstWord) firstWord = token
      if (!triggerMode) {
        if (firstWords.length === 2 && firstWords[0] === 'create' && firstWords[1] === 'trigger') triggerMode = true
        else if (firstWords.length === 3 && firstWords[0] === 'create'
          && (firstWords[1] === 'temp' || firstWords[1] === 'temporary') && firstWords[2] === 'trigger') triggerMode = true
      } else {
        if (token === 'begin') {
          triggerSeenBegin = true
          triggerDepth += 1
        } else if (token === 'case') {
          triggerDepth += 1
        } else if (token === 'end') {
          if (triggerDepth > 0) triggerDepth -= 1
        }
      }
      continue
    }
    if (ch === ';') {
      if (!sawCode) {
        reset(i + 1)
        i += 1
        continue
      }
      const triggerComplete = !triggerMode || !triggerSeenBegin || triggerDepth <= 0
      if (triggerComplete) pushStatement(i)
      i += 1
      continue
    }
    if (!sawCode) {
      sawCode = true
      currentStartLine = line
    }
    i += 1
  }
  if (sawCode) {
    statements.push({
      sql: text.slice(statementStart).trim(),
      startLine: currentStartLine,
      firstWord,
      firstWords: [...firstWords],
    })
  }
  return statements
}

function sqlitePrepareConsumedCheck(input, statement) {
  const consumed = statement.sourceSQL
  if (typeof consumed !== 'string' || consumed.length > input.length || !input.startsWith(consumed)) return true
  const tail = input.slice(consumed.length)
  // Trailing semicolons/comments/whitespace are fine; a further executable
  // statement means our splitter grouped more than SQLite will execute.
  return splitSqliteStatements(tail).length === 0
}

function sqliteIntegrityCheck(db, label) {
  let rows
  try {
    rows = db.prepare('PRAGMA integrity_check').all()
  } catch {
    throw fail('NATIVE_SQLITE_INVALID', `${label} could not be verified as a SQLite database.`, { status: 400 })
  }
  const ok = Array.isArray(rows) && rows.length === 1
    && Object.values(rows[0] ?? {}).some((value) => value === 'ok')
  if (!ok) throw fail('NATIVE_SQLITE_INVALID', `${label} failed SQLite integrity_check.`, { status: 400 })
}

async function readSqliteHeader(filePath) {
  let handle
  try {
    handle = await open(filePath, 'r')
    const header = Buffer.alloc(SQLITE_MAGIC.length)
    const { bytesRead } = await handle.read(header, 0, header.length, 0)
    return bytesRead === header.length && header.equals(SQLITE_MAGIC)
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

// ---------------------------------------------------------------------------
// Native child process runner
// ---------------------------------------------------------------------------

function sanitizedChildEnv() {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== 'string') continue
    // Never inherit ambient database client defaults, passwords, passfiles,
    // login paths, service definitions or Node preload options.
    if (/^(?:PG|MYSQL|PSQL)/i.test(key)) continue
    if (/^(?:NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS)$/i.test(key)) continue
    env[key] = value
  }
  return env
}

function killProcessTree(child) {
  if (!child?.pid) return
  if (process.platform === 'win32') {
    try {
      const env = {}
      for (const key of ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATH', 'Path', 'TEMP', 'TMP']) {
        if (typeof process.env[key] === 'string') env[key] = process.env[key]
      }
      const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
        env,
      })
      killer.on('error', () => {})
      killer.unref?.()
    } catch {
      // Fall through to child.kill().
    }
    try { child.kill() } catch {}
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    try { child.kill('SIGKILL') } catch {}
  }
}

function makeInputStreams(child, input) {
  const prefix = input.prefix ? (Buffer.isBuffer(input.prefix) ? input.prefix : Buffer.from(String(input.prefix), 'utf8')) : null
  const suffix = input.suffix ? (Buffer.isBuffer(input.suffix) ? input.suffix : Buffer.from(String(input.suffix), 'utf8')) : null
  // A single async-generator Readable is the pipeline source. Putting a
  // Readable-only file stream in the middle of a pipeline (after a prefix
  // Transform) is invalid because intermediate pipeline stages must be
  // writable. The generator yields prefix bytes, file chunks, then suffix.
  const source = Readable.from((async function* generate() {
    try {
      if (prefix) yield prefix
      const file = createReadStream(input.filePath, { highWaterMark: 64 * 1024 })
      try {
        for await (const chunk of file) yield chunk
      } finally {
        file.destroy()
      }
      if (suffix) yield suffix
    } finally {
      // Destroying the iterator releases the file handle on early EPIPE or
      // worker cancellation as well.
    }
  })(), { objectMode: false })
  const streams = [source]
  if (input.transform) streams.push(input.transform)
  streams.push(child.stdin)
  return streams
}

/**
 * Run one tool with an argv array, no shell, a filtered environment and
 * optional stdin file/transform. Resolves after 'close' (and process-tree
 * termination on timeout/abort/feed failure). All output is redacted before
 * it reaches the bounded log buffers.
 */
function runNativeTool({
  executable,
  args,
  env,
  cwd,
  input = null,
  timeoutMs,
  signal,
  secrets = [],
}) {
  const started = performance.now()
  const emptyOutcome = (extra) => ({
    code: null,
    termSignal: null,
    timedOut: false,
    aborted: false,
    startError: null,
    runtimeError: null,
    inputError: null,
    log: '',
    logTruncated: false,
    stdout: '',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    durationMs: Math.round(performance.now() - started),
    ...extra,
  })
  if (signal?.aborted) return Promise.resolve(emptyOutcome({ aborted: true }))

  let child
  try {
    child = spawn(executable, args, {
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
      cwd,
      detached: process.platform !== 'win32',
    })
  } catch (error) {
    return Promise.resolve(emptyOutcome({ startError: error }))
  }

  return new Promise((resolvePromise) => {
    const decoders = { out: new StringDecoder('utf8'), err: new StringDecoder('utf8') }
    const redactors = { out: new SecretRedactor(secrets), err: new SecretRedactor(secrets) }
    const logs = {
      out: new BoundedLog(MAX_LOG_CHARS),
      err: new BoundedLog(MAX_LOG_CHARS),
      all: new BoundedLog(MAX_LOG_CHARS),
    }
    let closed = false
    let settled = false
    let terminating = false
    let timedOut = false
    let aborted = false
    let startError = null
    let runtimeError = null
    let inputError = null
    let timer = null

    const pushLog = (stream, chunk) => {
      const text = redactors[stream].push(decoders[stream].write(chunk))
      if (!text) return
      logs[stream].append(text)
      logs.all.append(text)
    }
    const finalizeLogs = () => {
      for (const stream of ['out', 'err']) {
        const tail = redactors[stream].push(decoders[stream].end())
        if (tail) {
          logs[stream].append(tail)
          logs.all.append(tail)
        }
        const pending = redactors[stream].flush()
        if (pending) {
          logs[stream].append(pending)
          logs.all.append(pending)
        }
      }
    }
    const terminate = () => {
      if (terminating || closed) return
      terminating = true
      killProcessTree(child)
    }
    const onAbort = () => {
      if (closed) return
      aborted = true
      terminate()
    }
    const finish = (code, termSignal) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      finalizeLogs()
      resolvePromise({
        code: typeof code === 'number' ? code : null,
        termSignal: termSignal ?? null,
        timedOut,
        aborted,
        startError,
        runtimeError,
        inputError,
        log: logs.all.text,
        logTruncated: logs.all.truncated,
        stdout: logs.out.text,
        stderr: logs.err.text,
        stdoutTruncated: logs.out.truncated,
        stderrTruncated: logs.err.truncated,
        durationMs: Math.round(performance.now() - started),
      })
    }

    child.stdout.on('data', (chunk) => pushLog('out', chunk))
    child.stderr.on('data', (chunk) => pushLog('err', chunk))
    child.stdout.on('error', () => {})
    child.stderr.on('error', () => {})
    child.stdin.on('error', () => {})
    child.once('error', (error) => {
      if (!child.pid) {
        startError = error
        if (!closed) {
          closed = true
          finish(null, null)
        }
        return
      }
      runtimeError ??= error
      terminate()
    })
    child.once('close', (code, termSignal) => {
      closed = true
      if (!settled) finish(code, termSignal)
    })

    if (input) {
      const streams = makeInputStreams(child, input)
      pipeline(...streams).catch((error) => {
        if (error && !closed && !inputError) {
          inputError = error
          terminate()
        }
      })
    } else {
      try { child.stdin.end() } catch {}
    }

    timer = setTimeout(() => {
      if (closed) return
      timedOut = true
      terminate()
    }, timeoutMs)
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
  })
}

function firstLogLine(log) {
  for (const line of String(log ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed) return trimmed.length > 500 ? `${trimmed.slice(0, 500)}…` : trimmed
  }
  return ''
}

function makeJobResult({
  id, kind, operation, tool, startedAt, startTime, args, executable, outcome, exitCode, partial = false, extra = {},
}) {
  return {
    ok: true,
    status: 'success',
    id,
    kind,
    operation,
    tool,
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - startTime),
    exitCode: exitCode ?? 0,
    signal: outcome?.termSignal ?? null,
    log: outcome?.log ?? '',
    logTruncated: Boolean(outcome?.logTruncated),
    mayHavePartialEffect: partial,
    command: executable ? { executable, args: [...args] } : undefined,
    ...extra,
  }
}

/**
 * Turn a non-success runner outcome into a WorkbenchError. `partialOnFailure`
 * is used for mutating operations; read-only exports always report false.
 */
function toolOutcomeError(outcome, { tool, operation, details, partialOnFailure }) {
  const baseDetails = {
    ...details,
    exitCode: outcome.code ?? null,
    signal: outcome.termSignal ?? null,
    log: outcome.log,
    logTruncated: Boolean(outcome.logTruncated),
    durationMs: outcome.durationMs,
    mayHavePartialEffect: partialOnFailure,
  }
  if (outcome.aborted) {
    return fail('NATIVE_TRANSFER_ABORTED', 'The native transfer was cancelled.', { status: 499, details: baseDetails })
  }
  if (outcome.timedOut) {
    return fail('NATIVE_TRANSFER_TIMEOUT', `${tool} exceeded the operation time limit and was terminated.`, { status: 504, details: baseDetails })
  }
  if (outcome.startError) {
    return fail('NATIVE_TOOL_START_FAILED', `Could not start ${tool}. Check that the configured native tool is executable.`, { status: 500, details: baseDetails })
  }
  if (outcome.inputError) {
    if (outcome.inputError instanceof WorkbenchError) {
      const original = outcome.inputError
      return fail(original.code, original.message, {
        status: original.status,
        details: { ...baseDetails, ...(original.details ?? {}), mayHavePartialEffect: partialOnFailure },
      })
    }
    return fail('NATIVE_INPUT_STREAM_FAILED', `The input file could not be streamed to ${tool}.`, { status: 500, details: baseDetails })
  }
  if (outcome.runtimeError) {
    return fail('NATIVE_TOOL_FAILED', `${tool} could not be managed after it started.`, { status: 500, details: baseDetails })
  }
  if (outcome.code !== 0 || outcome.termSignal) {
    const summary = firstLogLine(outcome.stderr || outcome.log)
    const suffix = summary ? `: ${summary}` : '.'
    const code = outcome.code === null ? 'no exit code' : `exit code ${outcome.code}`
    return fail('NATIVE_TOOL_FAILED', `${tool} failed (${code})${suffix}`, { status: 500, details: baseDetails })
  }
  return null
}

function mysqlEnvironment(connection, tempDir) {
  const env = sanitizedChildEnv()
  env.MYSQL_PWD = connection.password
  // mysql_config_editor's login paths are consulted even with --no-defaults.
  // Point the client at a per-job nonexistent file and isolate its history.
  env.MYSQL_TEST_LOGIN_FILE = join(tempDir, 'native-transfer-no-login-path')
  env.MYSQL_HISTFILE = join(tempDir, 'native-transfer-no-history')
  return env
}

function postgresEnvironment(connection, database, encoding, tempDir) {
  const env = sanitizedChildEnv()
  env.PGPASSWORD = connection.password
  env.PGSSLMODE = connection.sslMode === 'disable' ? 'disable' : 'verify-full'
  // Database names are literal identifiers here. PGDATABASE avoids libpq's
  // conninfo expansion of --dbname values containing '=' or a URI prefix.
  env.PGDATABASE = database
  env.PGPASSFILE = join(tempDir, 'native-transfer-no-pgpass')
  env.PGSERVICEFILE = join(tempDir, 'native-transfer-no-service')
  env.PGCLIENTENCODING = encoding
  env.PGAPPNAME = 'dsh-db-workbench-native'
  return env
}

function mysqlMysqldumpArgs(connection, database, charset, tempPath) {
  return [
    '--no-defaults',
    '--protocol=TCP',
    `--host=${connection.host}`,
    `--port=${connection.port}`,
    `--user=${connection.username}`,
    `--ssl-mode=${connection.sslMode === 'disable' ? 'DISABLED' : 'VERIFY_IDENTITY'}`,
    '--routines',
    '--events',
    '--triggers',
    '--hex-blob',
    '--single-transaction',
    '--no-tablespaces',
    '--set-gtid-purged=OFF',
    `--default-character-set=${charset}`,
    `--result-file=${tempPath}`,
    '--',
    database,
  ]
}

function mysqlClientArgs(connection, database, charset) {
  return [
    '--no-defaults',
    '--protocol=TCP',
    '--batch',
    '--binary-mode',
    '--local-infile=0',
    `--host=${connection.host}`,
    `--port=${connection.port}`,
    `--user=${connection.username}`,
    `--ssl-mode=${connection.sslMode === 'disable' ? 'DISABLED' : 'VERIFY_IDENTITY'}`,
    `--default-character-set=${charset}`,
    `--database=${database}`,
  ]
}

function pgBaseArgs(connection, extra = []) {
  return [
    '--no-password',
    ...extra,
    `--host=${connection.host}`,
    `--port=${connection.port}`,
    `--username=${connection.username}`,
  ]
}

/**
 * A single libpq conninfo pair with the database name properly quoted. A
 * literal --dbname=<name> is unsafe for names containing '=' or a URI prefix;
 * pg_restore in particular needs -d to restore instead of writing SQL to
 * stdout. Host, port, user and sslmode remain separate explicit options and
 * the password stays only in the child environment.
 */
function pgDatabaseArg(database) {
  const escaped = database.replaceAll('\\', '\\\\').replaceAll("'", "\\'")
  return `--dbname=dbname='${escaped}'`
}

function pgDumpArgs(connection, database, encoding, tempPath) {
  return pgBaseArgs(connection, [
    pgDatabaseArg(database),
    '--format=custom',
    `--encoding=${encoding}`,
    '--no-owner',
    '--no-privileges',
    `--file=${tempPath}`,
  ])
}

function pgRestoreArgs(connection, database, dumpPath) {
  return pgBaseArgs(connection, [
    pgDatabaseArg(database),
    '--exit-on-error',
    '--single-transaction',
    '--no-owner',
    '--no-privileges',
    dumpPath,
  ])
}

function pgPsqlArgs(connection, database, extra = []) {
  return pgBaseArgs(connection, [pgDatabaseArg(database), '--no-psqlrc', ...extra])
}

const PG_EMPTY_TARGET_SQL = [
  'SELECT ((',
  "  SELECT count(*) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace",
  "  WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')",
  "    AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%'",
  ") + (",
  "  SELECT count(*) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace",
  "  WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')",
  ") + (",
  "  SELECT count(*) FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace",
  "  WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')",
  "    AND t.typcategory <> 'A' AND t.typtype IN ('b', 'c', 'd', 'e', 'r', 'm')",
  "))::bigint",
].join(' ')

async function pgTargetObjectCount({ psqlPath, connection, targetDatabase, encoding, tempDir, workspaceRoot, timeoutMs, signal, id, kind, operation, startedAt, startTime }) {
  const args = pgPsqlArgs(connection, targetDatabase, [
    '--set=ON_ERROR_STOP=1',
    '--tuples-only',
    '--no-align',
    `--command=${PG_EMPTY_TARGET_SQL}`,
  ])
  const env = postgresEnvironment(connection, targetDatabase, encoding, tempDir)
  const outcome = await runNativeTool({
    executable: psqlPath,
    args,
    env,
    cwd: tempDir,
    timeoutMs,
    signal,
    secrets: passwordVariants(connection.password),
  })
  const details = {
    id, kind, operation, tool: 'psql', stage: 'preflight', targetDatabase,
    command: { executable: psqlPath, args },
  }
  const error = toolOutcomeError(outcome, { tool: 'psql', operation, details, partialOnFailure: false })
  if (error) {
    error.message = `Could not verify that the PostgreSQL target database is empty: ${error.message}`
    throw error
  }
  const output = outcome.stdout.trim()
  if (!/^\d+$/.test(output)) {
    throw fail('NATIVE_TARGET_CHECK_FAILED', 'Could not determine whether the PostgreSQL target database is empty.', {
      status: 500,
      details: { ...details, exitCode: outcome.code, log: outcome.log, mayHavePartialEffect: false },
    })
  }
  return Number(output)
}

// ---------------------------------------------------------------------------
// MySQL operations
// ---------------------------------------------------------------------------

async function mysqlExport(options) {
  const startedAt = new Date()
  const startTime = performance.now()
  const id = options.transferId ?? randomUUID()
  const kind = 'mysql'
  const operation = 'export'
  const timeoutMs = normalizeTimeout(options.timeoutMs)
  const signal = options.signal
  checkAbort(signal)
  const root = await canonicalWorkspace(options.workspacePath)
  const connection = normalizeNetworkConnection(options, kind)
  const database = databaseFor(connection, operation)
  const charset = normalizeCharset(options.charset, 'charset', DEFAULT_CHARSET)
  const output = await resolveOutputFile(root, options.outputPath, 'outputPath')
  const overwriteAllowed = options.overwrite === true
  if (output.exists && !overwriteAllowed) {
    throw fail('NATIVE_TARGET_EXISTS', `${output.relative} already exists. Choose a new output name or explicitly replace it.`, { status: 409 })
  }
  const protectedPaths = []
  if (typeof options.sourcePath === 'string') {
    try {
      const source = await resolveInputFile(root, options.sourcePath, 'sourcePath')
      protectedPaths.push(source.absolute)
    } catch {
      // A supplied SQLite source path is only an extra conflict guard here.
    }
  }
  assertDistinctTarget(output, protectedPaths)
  const tools = resolveNativeTools(kind, toolOverridesFrom(options))
  const toolPath = requireTool(tools, 'mysqldump')
  const tempDir = await makePrivateTempDirectory(root)
  let tempPath = null
  try {
    tempPath = await reserveTempFile(output.parentReal)
    const args = mysqlMysqldumpArgs(connection, database, charset, tempPath)
    const env = mysqlEnvironment(connection, tempDir)
    const outcome = await runNativeTool({
      executable: toolPath, args, env, cwd: tempDir,
      timeoutMs, signal, secrets: passwordVariants(connection.password),
    })
    const details = {
      id, kind, operation, tool: 'mysqldump', database, host: connection.host, port: connection.port,
      username: connection.username, sslMode: connection.sslMode, outputPath: output.relative,
      command: { executable: toolPath, args },
    }
    const error = toolOutcomeError(outcome, { tool: 'mysqldump', operation, details, partialOnFailure: false })
    if (error) throw error
    const tempInfo = await lstat(tempPath).catch(() => null)
    if (!tempInfo || !tempInfo.isFile() || tempInfo.size === 0) {
      throw fail('NATIVE_EXPORT_EMPTY', 'mysqldump succeeded but produced no export data.', {
        status: 500,
        details: { ...details, exitCode: outcome.code, log: outcome.log, mayHavePartialEffect: false },
      })
    }
    await publishTempFile(tempPath, output, { root, overwrite: overwriteAllowed })
    tempPath = null
    return makeJobResult({
      id, kind, operation, tool: 'mysqldump', startedAt, startTime, args, executable: toolPath, outcome,
      extra: {
        database, host: connection.host, port: connection.port, username: connection.username,
        sslMode: connection.sslMode, charset, outputPath: output.relative, bytes: tempInfo.size,
      },
    })
  } finally {
    await safeUnlink(tempPath)
    await rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}

async function mysqlScript(options, operation) {
  const startedAt = new Date()
  const startTime = performance.now()
  const id = options.transferId ?? randomUUID()
  const kind = 'mysql'
  const timeoutMs = normalizeTimeout(options.timeoutMs)
  const signal = options.signal
  checkAbort(signal)
  const root = await canonicalWorkspace(options.workspacePath)
  const connection = normalizeNetworkConnection(options, kind)
  const database = databaseFor(connection, operation)
  const charset = normalizeCharset(options.charset, 'charset', DEFAULT_CHARSET)
  const input = await resolveInputFile(root, options.inputPath, 'inputPath')
  // First pass: reject forbidden client directives before starting the client
  // and before any statement can reach the server. A second guard runs while
  // streaming, in case the workspace file changes between passes.
  await prescanMysqlScript(input.absolute, signal)
  const tools = resolveNativeTools(kind, toolOverridesFrom(options))
  const toolPath = requireTool(tools, 'mysql')
  const tempDir = await makePrivateTempDirectory(root)
  try {
    const args = mysqlClientArgs(connection, database, charset)
    const env = mysqlEnvironment(connection, tempDir)
    const outcome = await runNativeTool({
      executable: toolPath, args, env, cwd: tempDir, timeoutMs, signal,
      secrets: passwordVariants(connection.password),
      input: { filePath: input.absolute, transform: new MysqlScriptGuard() },
    })
    const details = {
      id, kind, operation, tool: 'mysql', database, host: connection.host, port: connection.port,
      username: connection.username, sslMode: connection.sslMode, inputPath: input.relative,
      command: { executable: toolPath, args },
    }
    const error = toolOutcomeError(outcome, { tool: 'mysql', operation, details, partialOnFailure: true })
    if (error) throw error
    return makeJobResult({
      id, kind, operation, tool: 'mysql', startedAt, startTime, args, executable: toolPath, outcome,
      extra: {
        database, host: connection.host, port: connection.port, username: connection.username,
        sslMode: connection.sslMode, charset, inputPath: input.relative,
        nativeClientCommandsRestricted: true,
      },
    })
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}

// ---------------------------------------------------------------------------
// PostgreSQL operations
// ---------------------------------------------------------------------------

async function postgresExport(options) {
  const startedAt = new Date()
  const startTime = performance.now()
  const id = options.transferId ?? randomUUID()
  const kind = 'postgres'
  const operation = 'export'
  const timeoutMs = normalizeTimeout(options.timeoutMs)
  const signal = options.signal
  checkAbort(signal)
  const root = await canonicalWorkspace(options.workspacePath)
  const connection = normalizeNetworkConnection(options, kind)
  const database = databaseFor(connection, operation)
  const encoding = normalizeCharset(options.encoding, 'encoding', DEFAULT_PG_ENCODING)
  const output = await resolveOutputFile(root, options.outputPath, 'outputPath')
  const overwriteAllowed = options.overwrite === true
  if (output.exists && !overwriteAllowed) {
    throw fail('NATIVE_TARGET_EXISTS', `${output.relative} already exists. Choose a new output name or explicitly replace it.`, { status: 409 })
  }
  const tools = resolveNativeTools(kind, toolOverridesFrom(options))
  const toolPath = requireTool(tools, 'pg_dump')
  const tempDir = await makePrivateTempDirectory(root)
  let tempPath = null
  try {
    tempPath = await reserveTempFile(output.parentReal)
    const args = pgDumpArgs(connection, database, encoding, tempPath)
    const env = postgresEnvironment(connection, database, encoding, tempDir)
    const outcome = await runNativeTool({
      executable: toolPath, args, env, cwd: tempDir,
      timeoutMs, signal, secrets: passwordVariants(connection.password),
    })
    const details = {
      id, kind, operation, tool: 'pg_dump', database, host: connection.host, port: connection.port,
      username: connection.username, sslMode: connection.sslMode, outputPath: output.relative,
      command: { executable: toolPath, args },
    }
    const error = toolOutcomeError(outcome, { tool: 'pg_dump', operation, details, partialOnFailure: false })
    if (error) throw error
    const tempInfo = await lstat(tempPath).catch(() => null)
    if (!tempInfo || !tempInfo.isFile() || tempInfo.size === 0) {
      throw fail('NATIVE_EXPORT_EMPTY', 'pg_dump succeeded but produced no export data.', {
        status: 500,
        details: { ...details, exitCode: outcome.code, log: outcome.log, mayHavePartialEffect: false },
      })
    }
    await publishTempFile(tempPath, output, { root, overwrite: overwriteAllowed, requireMagic: PG_CUSTOM_MAGIC })
    tempPath = null
    return makeJobResult({
      id, kind, operation, tool: 'pg_dump', startedAt, startTime, args, executable: toolPath, outcome,
      extra: {
        database, host: connection.host, port: connection.port, username: connection.username,
        sslMode: connection.sslMode, encoding, format: 'custom', outputPath: output.relative, bytes: tempInfo.size,
      },
    })
  } finally {
    await safeUnlink(tempPath)
    await rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}

async function postgresImport(options) {
  const startedAt = new Date()
  const startTime = performance.now()
  const id = options.transferId ?? randomUUID()
  const kind = 'postgres'
  const operation = 'import'
  const timeoutMs = normalizeTimeout(options.timeoutMs)
  const signal = options.signal
  checkAbort(signal)
  const root = await canonicalWorkspace(options.workspacePath)
  const connection = normalizeNetworkConnection(options, kind)
  const database = databaseFor(connection, operation)
  const encoding = normalizeCharset(options.encoding, 'encoding', DEFAULT_PG_ENCODING)
  const input = await resolveInputFile(root, options.inputPath, 'inputPath')
  let header
  try {
    const handle = await open(input.absolute, 'r')
    try {
      header = Buffer.alloc(PG_CUSTOM_MAGIC.length)
      const { bytesRead } = await handle.read(header, 0, header.length, 0)
      if (bytesRead !== header.length) header = Buffer.alloc(0)
    } finally {
      await handle.close()
    }
  } catch {
    header = Buffer.alloc(0)
  }
  if (!header.equals(PG_CUSTOM_MAGIC)) {
    throw fail('NATIVE_INPUT_INVALID', 'PostgreSQL restore requires a custom-format pg_dump archive.', { status: 400 })
  }
  const tools = resolveNativeTools(kind, toolOverridesFrom(options))
  const psqlPath = requireTool(tools, 'psql')
  const restorePath = requireTool(tools, 'pg_restore')
  const tempDir = await makePrivateTempDirectory(root)
  try {
    const objectCount = await pgTargetObjectCount({
      psqlPath, connection, targetDatabase: database, encoding, tempDir, workspaceRoot: root,
      timeoutMs, signal, id, kind, operation, startedAt, startTime,
    })
    if (objectCount !== 0) {
      throw fail('NATIVE_TARGET_NOT_EMPTY', 'PostgreSQL restore only runs into an existing empty database. Choose a new empty target database.', {
        status: 409,
        details: { id, kind, operation, tool: 'psql', targetDatabase: database, objectCount, mayHavePartialEffect: false },
      })
    }
    checkAbort(signal)
    const args = pgRestoreArgs(connection, database, input.absolute)
    const env = postgresEnvironment(connection, database, encoding, tempDir)
    const outcome = await runNativeTool({
      executable: restorePath, args, env, cwd: tempDir,
      timeoutMs, signal, secrets: passwordVariants(connection.password),
    })
    const details = {
      id, kind, operation, tool: 'pg_restore', database, targetDatabase: database, host: connection.host,
      port: connection.port, username: connection.username, sslMode: connection.sslMode,
      inputPath: input.relative, command: { executable: restorePath, args },
    }
    const error = toolOutcomeError(outcome, { tool: 'pg_restore', operation, details, partialOnFailure: true })
    if (error) throw error
    return makeJobResult({
      id, kind, operation, tool: 'pg_restore', startedAt, startTime, args, executable: restorePath, outcome,
      extra: {
        database, targetDatabase: database, host: connection.host, port: connection.port,
        username: connection.username, sslMode: connection.sslMode, encoding, inputPath: input.relative,
        targetWasEmpty: true, singleTransaction: true,
      },
    })
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}

async function postgresRunSql(options) {
  const startedAt = new Date()
  const startTime = performance.now()
  const id = options.transferId ?? randomUUID()
  const kind = 'postgres'
  const operation = 'runSql'
  const timeoutMs = normalizeTimeout(options.timeoutMs)
  const signal = options.signal
  checkAbort(signal)
  const root = await canonicalWorkspace(options.workspacePath)
  const connection = normalizeNetworkConnection(options, kind)
  const database = databaseFor(connection, operation)
  const encoding = normalizeCharset(options.encoding, 'encoding', DEFAULT_PG_ENCODING)
  const input = await resolveInputFile(root, options.inputPath, 'inputPath')
  const tools = resolveNativeTools(kind, toolOverridesFrom(options))
  const psqlPath = requireTool(tools, 'psql')
  const tempDir = await makePrivateTempDirectory(root)
  try {
    const nonce = randomBytes(24).toString('hex')
    const args = pgPsqlArgs(connection, database, ['--set=ON_ERROR_STOP=1'])
    const env = postgresEnvironment(connection, database, encoding, tempDir)
    // The patched psql's \restrict mode blocks backslash meta-commands
    // (\i, \!, \copy FROM PROGRAM, ...) in the supplied script. A fresh
    // cryptographically random key wraps both ends so the script cannot lift
    // the restriction for itself.
    const outcome = await runNativeTool({
      executable: psqlPath, args, env, cwd: tempDir, timeoutMs, signal,
      secrets: passwordVariants(connection.password),
      input: {
        filePath: input.absolute,
        prefix: Buffer.from(`\\restrict ${nonce}\n`, 'ascii'),
        suffix: Buffer.from(`\n\\unrestrict ${nonce}\n`, 'ascii'),
      },
    })
    const details = {
      id, kind, operation, tool: 'psql', database, host: connection.host, port: connection.port,
      username: connection.username, sslMode: connection.sslMode, inputPath: input.relative,
      command: { executable: psqlPath, args },
    }
    const error = toolOutcomeError(outcome, { tool: 'psql', operation, details, partialOnFailure: true })
    if (error) throw error
    return makeJobResult({
      id, kind, operation, tool: 'psql', startedAt, startTime, args, executable: psqlPath, outcome,
      extra: {
        database, host: connection.host, port: connection.port, username: connection.username,
        sslMode: connection.sslMode, encoding, inputPath: input.relative,
        nativeClientCommandsRestricted: true, singleTransaction: false,
      },
    })
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}

// ---------------------------------------------------------------------------
// SQLite operations (synchronous DatabaseSync, workspace-scoped)
// ---------------------------------------------------------------------------

function sqliteSourcePath(options) {
  return options.sourcePath ?? options.sqlitePath ?? options.database
}

async function removeSqliteTempFiles(file) {
  if (!file) return
  for (const suffix of ['', '-wal', '-shm', '-journal']) await safeUnlink(`${file}${suffix}`)
}

/**
 * Build a verified, standalone snapshot of a SQLite database with the Online
 * Backup API. Besides preserving implicit ROWIDs, the backup includes pages
 * from an uncheckpointed WAL. The temporary copy is switched to rollback
 * journal mode so the published file needs no sidecars and has all data in
 * the one destination file.
 */
async function snapshotSqliteDatabase({ sourcePath, tempPath, checkControl, integrityLabel }) {
  let db = null
  let verifyDb = null
  try {
    checkControl()
    db = new DatabaseSync(sourcePath, {
      readOnly: true,
      allowExtension: false,
      enableForeignKeyConstraints: false,
    })
    db.exec('PRAGMA busy_timeout = 5000')
    checkControl()
    const totalPages = await sqliteBackup(db, tempPath, {
      rate: 16,
      progress() {
        checkControl()
      },
    })
    checkControl()
    db.close()
    db = null
    verifyDb = new DatabaseSync(tempPath, { allowExtension: false })
    // Switching from WAL to DELETE checkpoints the copied WAL into the main
    // file and removes the sidecars. This changes only the temporary copy.
    verifyDb.exec('PRAGMA journal_mode=DELETE')
    sqliteIntegrityCheck(verifyDb, integrityLabel)
    verifyDb.close()
    verifyDb = null
    checkControl()
    return typeof totalPages === 'number' ? totalPages : null
  } finally {
    try { db?.close() } catch {}
    try { verifyDb?.close() } catch {}
  }
}

async function sqliteExport(options) {
  const startedAt = new Date()
  const startTime = performance.now()
  const id = options.transferId ?? randomUUID()
  const kind = 'sqlite'
  const operation = 'export'
  const timeoutMs = normalizeTimeout(options.timeoutMs)
  const signal = options.signal
  checkAbort(signal)
  const root = await canonicalWorkspace(options.workspacePath)
  const source = await resolveInputFile(root, sqliteSourcePath(options), 'sourcePath')
  const output = await resolveOutputFile(root, options.outputPath, 'outputPath')
  const overwriteAllowed = options.overwrite === true
  if (output.exists && !overwriteAllowed) {
    throw fail('NATIVE_TARGET_EXISTS', `${output.relative} already exists. Choose a new output name or explicitly replace it.`, { status: 409 })
  }
  assertDistinctTarget(output, [
    source.absolute, `${source.absolute}-wal`, `${source.absolute}-shm`, `${source.absolute}-journal`,
  ])
  const deadline = startTime + timeoutMs
  const checkSqliteControl = () => {
    checkAbort(signal)
    if (performance.now() > deadline) {
      throw fail('NATIVE_TRANSFER_TIMEOUT', 'SQLite export exceeded the operation time limit.', { status: 504, details: { id, kind, operation, tool: 'sqlite', mayHavePartialEffect: false } })
    }
  }
  const tempPath = await reserveTempFile(output.parentReal)
  try {
    checkSqliteControl()
    const totalPages = await snapshotSqliteDatabase({
      sourcePath: source.absolute,
      tempPath,
      checkControl: checkSqliteControl,
      integrityLabel: 'The SQLite backup',
    })
    const tempInfo = await lstat(tempPath).catch(() => null)
    if (!tempInfo || !tempInfo.isFile() || tempInfo.size === 0) {
      throw fail('NATIVE_EXPORT_EMPTY', 'SQLite export produced no data.', { status: 500, details: { id, kind, operation, tool: 'sqlite', mayHavePartialEffect: false } })
    }
    await publishTempFile(tempPath, output, { root, overwrite: overwriteAllowed, requireMagic: SQLITE_MAGIC })
    const result = makeJobResult({
      id, kind, operation, tool: 'sqlite', startedAt, startTime, outcome: null, exitCode: 0, partial: false,
      extra: {
        sourcePath: source.relative, database: source.relative, outputPath: output.relative,
        bytes: tempInfo.size, format: 'sqlite3-online-backup', consistentSnapshot: true,
        preservesImplicitRowids: true, integrity: 'ok', totalPages,
      },
    })
    return { result }
  } catch (error) {
    if (error instanceof WorkbenchError) throw error
    throw fail('NATIVE_SQLITE_FAILED', 'SQLite export failed.', {
      status: 500,
      details: { id, kind, operation, tool: 'sqlite', mayHavePartialEffect: false, sqliteMessage: String(error?.message ?? '').slice(0, 500) },
    })
  } finally {
    // Only the unpublished temporary file (and any journal sidecars) is
    // removed here; after publication the temporary main path no longer exists.
    await removeSqliteTempFiles(tempPath)
  }
}

async function sqliteImport(options) {
  const startedAt = new Date()
  const startTime = performance.now()
  const id = options.transferId ?? randomUUID()
  const kind = 'sqlite'
  const operation = 'import'
  const timeoutMs = normalizeTimeout(options.timeoutMs)
  const signal = options.signal
  checkAbort(signal)
  const root = await canonicalWorkspace(options.workspacePath)
  const input = await resolveInputFile(root, options.inputPath, 'inputPath')
  const output = await resolveOutputFile(root, options.outputPath, 'outputPath')
  if (output.exists) {
    throw fail('NATIVE_TARGET_EXISTS', `${output.relative} already exists. SQLite import creates a new database file and never replaces an existing database.`, { status: 409 })
  }
  assertDistinctTarget(output, [input.absolute])
  if (!(await readSqliteHeader(input.absolute))) {
    throw fail('NATIVE_INPUT_INVALID', 'SQLite import requires a complete SQLite database file, not a SQL text script.', { status: 400 })
  }
  const deadline = startTime + timeoutMs
  const checkControl = () => {
    checkAbort(signal)
    if (performance.now() > deadline) throw fail('NATIVE_TRANSFER_TIMEOUT', 'SQLite import exceeded the operation time limit.', { status: 504, details: { id, kind, operation, tool: 'sqlite', mayHavePartialEffect: false } })
  }
  const tempPath = await reserveTempFile(output.parentReal)
  try {
    checkControl()
    // Snapshotting through the backup API also captures a consistent state if
    // the selected file has an adjacent WAL, and preserves implicit ROWIDs.
    await snapshotSqliteDatabase({
      sourcePath: input.absolute,
      tempPath,
      checkControl,
      integrityLabel: 'The SQLite import file',
    })
    const info = await lstat(tempPath)
    if (!info.isFile() || info.size === 0) throw fail('NATIVE_INPUT_INVALID', 'SQLite import file is empty.', { status: 400 })
    await publishTempFile(tempPath, output, { root, overwrite: false, requireMagic: SQLITE_MAGIC })
    return makeJobResult({
      id, kind, operation, tool: 'sqlite', startedAt, startTime, outcome: null, exitCode: 0, partial: false,
      extra: {
        inputPath: input.relative, outputPath: output.relative, database: output.relative,
        bytes: info.size, format: 'sqlite3-database', integrity: 'ok', newTarget: true,
        preservesImplicitRowids: true,
      },
    })
  } catch (error) {
    if (error instanceof WorkbenchError) throw error
    throw fail('NATIVE_SQLITE_INVALID', 'SQLite import failed because the source is not a readable, intact SQLite database.', {
      status: 400,
      details: { id, kind, operation, tool: 'sqlite', mayHavePartialEffect: false },
    })
  } finally {
    await removeSqliteTempFiles(tempPath)
  }
}

function sqliteOpenForScript(file) {
  const db = new DatabaseSync(file, {
    readOnly: false,
    allowExtension: false,
    enableForeignKeyConstraints: false,
  })
  db.exec('PRAGMA busy_timeout = 5000')
  db.setAuthorizer((action, first, second) => {
    // Keep the script inside this database and its in-memory temp store.
    // Blocking every non-empty ATTACH also blocks VACUUM INTO '<file>'.
    if (action === sqliteConstants.SQLITE_ATTACH) return first === '' ? sqliteConstants.SQLITE_OK : sqliteConstants.SQLITE_DENY
    if (action === sqliteConstants.SQLITE_DETACH) return sqliteConstants.SQLITE_DENY
    if (action === sqliteConstants.SQLITE_FUNCTION) {
      const name = typeof second === 'string' ? second.toLowerCase() : ''
      if (['load_extension', 'readfile', 'writefile', 'edit', 'fts3_tokenizer'].includes(name)) return sqliteConstants.SQLITE_DENY
    }
    return sqliteConstants.SQLITE_OK
  })
  return db
}

function executeSqliteStatement(db, sql) {
  const statement = db.prepare(sql)
  if (!sqlitePrepareConsumedCheck(sql, statement)) {
    throw fail('NATIVE_SQLITE_MULTI_STATEMENT', 'The SQLite script splitter could not isolate a single statement safely.', { status: 400 })
  }
  let rows = 0
  let columns = []
  try {
    columns = statement.columns()
  } catch {
    columns = []
  }
  if (Array.isArray(columns) && columns.length > 0) {
    for (const _row of statement.iterate()) rows += 1
  } else {
    statement.run()
  }
  return rows
}

async function sqliteRunSqlInThread(options) {
  const startedAt = new Date()
  const startTime = performance.now()
  const id = options.transferId ?? randomUUID()
  const kind = 'sqlite'
  const operation = 'runSql'
  const timeoutMs = normalizeTimeout(options.timeoutMs)
  const signal = options.signal
  checkAbort(signal)
  const root = await canonicalWorkspace(options.workspacePath)
  const source = await resolveInputFile(root, sqliteSourcePath(options), 'sourcePath')
  const input = await resolveInputFile(root, options.inputPath, 'inputPath')
  if (samePath(source.absolute, input.absolute)) {
    throw fail('NATIVE_INPUT_INVALID', 'inputPath must be a SQL script, not the database file itself.', { status: 400 })
  }
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(input.absolute))
  } catch {
    throw fail('NATIVE_SQLITE_ENCODING', 'SQLite SQL scripts must be valid UTF-8 text.', { status: 400 })
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  const statements = splitSqliteStatements(text)
  const deadline = startTime + timeoutMs
  const baseDetails = {
    id, kind, operation, tool: 'sqlite', sourcePath: source.relative, inputPath: input.relative,
    statements: statements.length,
  }
  const checkControl = () => {
    if (signal?.aborted) {
      throw fail('NATIVE_TRANSFER_ABORTED', 'The SQLite script run was cancelled.', { status: 499, details: { ...baseDetails, mayHavePartialEffect: false } })
    }
    if (performance.now() > deadline) {
      throw fail('NATIVE_TRANSFER_TIMEOUT', 'SQLite script execution exceeded the operation time limit.', { status: 504, details: { ...baseDetails, mayHavePartialEffect: false } })
    }
  }
  const controlWords = new Set(['begin', 'commit', 'end', 'rollback', 'savepoint', 'release'])
  const barrierWords = new Set(['pragma', 'vacuum', 'attach', 'detach'])
  let db = null
  let executed = 0
  let rowCount = 0
  let durableEffects = false
  let implicitTransaction = false
  let failedStatement = null
  let failedLine = null
  let currentStatementIndex = 0
  let originalError = null
  let rollbackFailed = false
  try {
    checkControl()
    db = sqliteOpenForScript(source.absolute)
    for (let index = 0; index < statements.length; index += 1) {
      currentStatementIndex = index
      checkControl()
      const statement = statements[index]
      const word = statement.firstWord
      const isControl = controlWords.has(word)
      const isBarrier = isControl || barrierWords.has(word)
      if (implicitTransaction && isBarrier) {
        db.exec('COMMIT')
        implicitTransaction = false
        durableEffects = true
      }
      if (!isBarrier && !db.isTransaction) {
        db.exec('BEGIN')
        implicitTransaction = true
      }
      checkControl()
      rowCount += executeSqliteStatement(db, statement.sql)
      executed += 1
      if (isControl) {
        if (word === 'commit' || word === 'end') durableEffects = true
        else if (word === 'release' && !db.isTransaction) durableEffects = true
      } else if (isBarrier) {
        if (word === 'vacuum') durableEffects = true
      } else if (!implicitTransaction && !db.isTransaction) {
        durableEffects = true
      }
    }
    checkControl()
    if (implicitTransaction) {
      db.exec('COMMIT')
      implicitTransaction = false
      durableEffects = true
    }
    if (db.isTransaction) {
      // A script that ends with an open explicit transaction is not reported
      // as a successful run. Roll it back before reporting the failure.
      throw fail('NATIVE_SQLITE_UNCLOSED_TRANSACTION', 'The SQLite script ended with an open transaction; its uncommitted changes were rolled back.', { status: 400 })
    }
    db.close()
    db = null
    return makeJobResult({
      id, kind, operation, tool: 'sqlite', startedAt, startTime, outcome: null, exitCode: 0, partial: false,
      extra: {
        sourcePath: source.relative, database: source.relative, inputPath: input.relative,
        statements: statements.length, executed, rowCount, mayHavePartialEffect: false,
        singleTransaction: false, atomicChunks: true,
      },
    })
  } catch (error) {
    originalError = error
    failedStatement = currentStatementIndex + 1
    failedLine = statements[currentStatementIndex]?.startLine ?? null
    if (db) {
      try {
        if (db.isTransaction) db.exec('ROLLBACK')
      } catch {
        rollbackFailed = true
      }
    }
    const mayHavePartialEffect = Boolean(durableEffects || rollbackFailed)
    const details = {
      ...baseDetails, exitCode: null, signal: null, log: '', mayHavePartialEffect,
      executed, failedStatement, failedLine, rollbackFailed,
    }
    if (error instanceof WorkbenchError) {
      if (error.code === 'NATIVE_SQLITE_UNCLOSED_TRANSACTION') {
        throw fail(error.code, error.message, { status: error.status, details: { ...details, ...(error.details ?? {}), mayHavePartialEffect } })
      }
      throw fail(error.code, error.message, { status: error.status, details: { ...details, ...(error.details ?? {}) } })
    }
    const sqliteMessage = String(error?.message ?? 'SQLite execution failed').slice(0, 1000)
    throw fail('NATIVE_SQLITE_FAILED', `SQLite script failed at statement ${failedStatement} (line ${failedLine ?? '?'}): ${sqliteMessage}`, {
      status: 400, details,
    })
  } finally {
    if (db) {
      try { db.close() } catch {}
    }
  }
}

const SQLITE_CHILD_FLAG = 'DSH_NATIVE_TRANSFER_SQLITE_CHILD'
const SQLITE_CHILD_TASK = 'DSH_NATIVE_TRANSFER_SQLITE_TASK'

function serializeWorkerError(error) {
  if (error instanceof WorkbenchError) {
    return {
      workbench: true,
      code: error.code,
      message: error.message,
      status: error.status,
      details: error.details ?? undefined,
    }
  }
  return {
    workbench: false,
    code: typeof error?.code === 'string' ? error.code : 'NATIVE_SQLITE_FAILED',
    message: String(error?.message ?? 'SQLite script execution failed.').slice(0, 2000),
  }
}

function restoreWorkerError(payload) {
  if (payload?.workbench) {
    return new WorkbenchError(String(payload.code ?? 'NATIVE_SQLITE_FAILED'), String(payload.message ?? 'SQLite script execution failed.'), {
      status: Number.isInteger(payload.status) ? payload.status : 400,
      details: payload.details,
    })
  }
  return fail('NATIVE_SQLITE_FAILED', String(payload?.message ?? 'SQLite script execution failed.'), {
    status: 500,
    details: { kind: 'sqlite', operation: 'runSql', tool: 'sqlite', mayHavePartialEffect: true },
  })
}

async function runSqliteChildTask(task) {
  let payload
  try {
    const result = await sqliteRunSqlInThread({ ...task, kind: 'sqlite', operation: 'runSql', signal: undefined })
    payload = { ok: true, result }
  } catch (error) {
    payload = { ok: false, error: serializeWorkerError(error) }
  }
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}

/**
 * Run a SQLite script in a dedicated child process. DatabaseSync is
 * synchronous, and a worker-thread terminate() cannot preempt a long native
 * SQLite step (it held the file lock until the statement finished). A separate
 * process can be killed by the OS, keeping the Host responsive and releasing
 * SQLite locks promptly on timeout/cancellation. The child reports the exact
 * executed count, failed statement and whether any chunk had already
 * committed; a forced termination is conservatively reported with
 * mayHavePartialEffect: true.
 */
async function sqliteRunSql(options) {
  const timeoutMs = normalizeTimeout(options.timeoutMs)
  const signal = options.signal
  if (signal?.aborted) throw fail('NATIVE_TRANSFER_ABORTED', 'The SQLite script run was cancelled.', { status: 499 })
  const task = {
    workspacePath: options.workspacePath,
    sourcePath: options.sourcePath,
    sqlitePath: options.sqlitePath,
    database: options.database,
    inputPath: options.inputPath,
    transferId: options.transferId,
    timeoutMs,
  }
  return await new Promise((resolvePromise, reject) => {
    let settled = false
    let child = null
    let timer = null
    let stdout = ''
    let stderr = ''
    let forcedError = null
    let spawnFailed = null
    const onAbort = () => {
      if (settled || forcedError) return
      forcedError = fail('NATIVE_TRANSFER_ABORTED', 'The SQLite script run was cancelled and its child process was terminated.', {
        status: 499,
        details: { kind: 'sqlite', operation: 'runSql', tool: 'sqlite', mayHavePartialEffect: true },
      })
      killProcessTree(child)
    }
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const finishError = (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const finishResult = (result) => {
      if (settled) return
      settled = true
      cleanup()
      resolvePromise(result)
    }
    try {
      const env = sanitizedChildEnv()
      env.ELECTRON_RUN_AS_NODE = '1'
      env[SQLITE_CHILD_FLAG] = '1'
      env[SQLITE_CHILD_TASK] = JSON.stringify(task)
      child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
        cwd: options.workspacePath,
        detached: process.platform !== 'win32',
      })
    } catch (error) {
      settled = true
      reject(fail('NATIVE_SQLITE_WORKER_FAILED', 'Could not start the SQLite script child process.', {
        status: 500,
        details: { kind: 'sqlite', operation: 'runSql', tool: 'sqlite', mayHavePartialEffect: false },
      }))
      return
    }
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 2 * 1024 * 1024) stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < MAX_LOG_CHARS) stderr += chunk.toString('utf8')
    })
    child.once('error', (error) => {
      spawnFailed = error
      if (!child.pid) {
        finishError(fail('NATIVE_SQLITE_UNAVAILABLE', 'Could not start the SQLite script child process.', {
          status: 500,
          details: { kind: 'sqlite', operation: 'runSql', tool: 'sqlite', mayHavePartialEffect: false },
        }))
      }
    })
    child.once('close', (code) => {
      if (settled) return
      if (forcedError) {
        finishError(forcedError)
        return
      }
      if (spawnFailed) {
        finishError(fail('NATIVE_SQLITE_UNAVAILABLE', 'Could not start the SQLite script child process.', {
          status: 500,
          details: { kind: 'sqlite', operation: 'runSql', tool: 'sqlite', mayHavePartialEffect: false },
        }))
        return
      }
      const line = stdout.trim().split(/\r?\n/).filter(Boolean).at(-1)
      let message = null
      try { message = line ? JSON.parse(line) : null } catch {}
      if (message?.ok === true) {
        finishResult(message.result)
      } else if (message && message.ok === false) {
        finishError(restoreWorkerError(message.error))
      } else {
        finishError(fail('NATIVE_SQLITE_WORKER_EXITED', `The SQLite script child exited without a result (exit code ${code}).`, {
          status: 500,
          details: {
            kind: 'sqlite', operation: 'runSql', tool: 'sqlite', mayHavePartialEffect: true,
            stderr: stderr.slice(0, 2000),
          },
        }))
      }
    })
    timer = setTimeout(() => {
      if (settled || forcedError) return
      forcedError = fail('NATIVE_TRANSFER_TIMEOUT', 'SQLite script execution exceeded the operation time limit and its child process was terminated.', {
        status: 504,
        details: { kind: 'sqlite', operation: 'runSql', tool: 'sqlite', timeoutMs, mayHavePartialEffect: true },
      })
      killProcessTree(child)
    }, timeoutMs)
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
  })
}

// ---------------------------------------------------------------------------
// Public operation functions and job handle
// ---------------------------------------------------------------------------

async function executeTransfer(options) {
  if (!isObject(options)) throw fail('NATIVE_OPTIONS_INVALID', 'Native transfer options must be an object.')
  const kind = normalizeKind(options.kind)
  const operation = normalizeOperation(options.operation)
  if ((options.schema !== undefined && options.schema !== null && options.schema !== '')
    || (isObject(options.connection) && options.connection.schema !== undefined
      && options.connection.schema !== null && options.connection.schema !== '')) {
    throw fail('NATIVE_SCHEMA_UNSUPPORTED', 'Native whole-database transfers do not bind a schema/search_path. Use schema-qualified names in SQL scripts instead.', { status: 400 })
  }
  if (kind === 'sqlite') {
    if (operation === 'export') return (await sqliteExport(options)).result
    if (operation === 'import') return sqliteImport(options)
    return sqliteRunSql(options)
  }
  if (kind === 'mysql') {
    if (operation === 'export') return mysqlExport(options)
    return mysqlScript(options, operation)
  }
  if (operation === 'export') return postgresExport(options)
  if (operation === 'import') return postgresImport(options)
  return postgresRunSql(options)
}

/** Run a complete-database export to a new (or explicitly replaced) workspace file. */
export async function exportDatabase(options) {
  return executeTransfer({ ...options, operation: 'export' })
}

/** Import a native dump into a target. SQLite import always creates a new file. */
export async function importDatabase(options) {
  return executeTransfer({ ...options, operation: 'import' })
}

/** Run a SQL script with the native client (mysql or psql) or SQLite DatabaseSync. */
export async function runSqlFile(options) {
  return executeTransfer({ ...options, operation: 'runSql' })
}

/**
 * Start a transfer and return a controllable, thenable handle:
 *   { id, promise, cancel(), getState(), subscribe(listener) }
 * The promise resolves with the same result as the exported functions and
 * rejects with a WorkbenchError. `getState()` is a redacted snapshot suitable
 * for a status poll; logs never expose the connection password.
 */
export function createTransferJob(options) {
  if (!isObject(options)) throw fail('NATIVE_OPTIONS_INVALID', 'Native transfer options must be an object.')
  const id = randomUUID()
  let kind = options.kind
  let operation = options.operation
  try {
    kind = normalizeKind(options.kind)
    operation = normalizeOperation(options.operation)
  } catch {
    // executeTransfer will reject with the canonical validation error.
  }
  const controller = new AbortController()
  const listeners = new Set()
  const state = {
    id, kind, operation, status: 'running', startedAt: new Date().toISOString(),
    finishedAt: null, exitCode: null, mayHavePartialEffect: false, log: '', logTruncated: false,
    error: null,
  }
  const publish = () => {
    const snapshot = { ...state }
    for (const listener of listeners) {
      try { listener(snapshot) } catch {}
    }
  }
  const onParentAbort = () => controller.abort(options.signal?.reason)
  if (options.signal) {
    if (options.signal.aborted) controller.abort(options.signal.reason)
    else options.signal.addEventListener('abort', onParentAbort, { once: true })
  }
  const cleanup = () => {
    options.signal?.removeEventListener('abort', onParentAbort)
  }
  const jobOptions = { ...options }
  delete jobOptions.signal
  jobOptions.transferId = id
  const promise = Promise.resolve().then(() => executeTransfer({ ...jobOptions, signal: controller.signal })).then((result) => {
    cleanup()
    state.status = 'success'
    state.finishedAt = result.finishedAt
    state.exitCode = result.exitCode ?? 0
    state.log = result.log ?? ''
    state.logTruncated = Boolean(result.logTruncated)
    state.mayHavePartialEffect = Boolean(result.mayHavePartialEffect)
    state.result = result
    publish()
    return result
  }, (error) => {
    cleanup()
    const details = error instanceof WorkbenchError ? (error.details ?? {}) : {}
    const aborted = error?.code === 'NATIVE_TRANSFER_ABORTED'
    state.status = aborted ? 'cancelled' : 'error'
    state.finishedAt = new Date().toISOString()
    state.exitCode = details.exitCode ?? null
    state.log = typeof details.log === 'string' ? details.log : ''
    state.logTruncated = Boolean(details.logTruncated)
    state.mayHavePartialEffect = Boolean(details.mayHavePartialEffect)
    state.error = { code: error?.code ?? 'NATIVE_FAILED', message: String(error?.message ?? 'Native transfer failed.') }
    publish()
    throw error
  })
  const handle = {
    id,
    promise,
    cancel(reason = 'Cancelled by the user.') {
      if (state.status === 'running') controller.abort(new Error(reason))
      return promise.then(() => state, () => state)
    },
    getState() {
      return { ...state, result: state.result ? { ...state.result } : undefined }
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    then(onFulfilled, onRejected) {
      return promise.then(onFulfilled, onRejected)
    },
    catch(onRejected) {
      return promise.catch(onRejected)
    },
    finally(onFinally) {
      return promise.finally(onFinally)
    },
  }
  return handle
}

// Child-process entry point: the same module is loaded by a dedicated Node
// process for SQLite SQL scripts. This runs only after every declaration above
// exists and only when the parent set the private task environment variable.
if (process.env[SQLITE_CHILD_FLAG] === '1' && typeof process.env[SQLITE_CHILD_TASK] === 'string') {
  await runSqliteChildTask(JSON.parse(process.env[SQLITE_CHILD_TASK]))
}
