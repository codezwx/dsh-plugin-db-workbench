import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative } from 'node:path'
import {
  normalizeConnectionInput,
  normalizeCredentials,
  normalizeStoredConnection,
  publicConnection,
} from './connections.js'
import { WorkbenchError, notFoundError, validationError } from './errors.js'
import { TIMEOUTS, runWorkerOperation } from './runner.js'
import { checkSql } from './sql-policy.js'
import { ConnectionStore } from './store.js'

const MAX_CONNECTIONS_PER_WORKSPACE = 100
const MAX_SQL_LENGTH = 100_000
const MAX_TABLE_IDENTIFIER_LENGTH = 128

function requireIdentifier(value, field, maxLength = 128) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength || /[\u0000-\u001f\u007f]/.test(value)) {
    throw validationError(`${field} is invalid.`)
  }
  return value
}

function requireWorkspaceId(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 160 || value.includes('\0')) {
    throw validationError('workspaceId is invalid.')
  }
  return value
}

function requireConnectionId(value) {
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/i.test(value)) throw validationError('connectionId is invalid.')
  return value
}

function requireInteger(value, field, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw validationError(`${field} must be an integer from ${min} to ${max}.`)
  }
  return value
}

/**
 * Host-side database workbench service. All paths, workspace membership and
 * credentials stay here; the browser only sends a registered workspace id,
 * an opaque connection id and bounded, validated query/data requests.
 */
export function createWorkbenchService({ workspaceRegistry, dataDirectory, runOperation = runWorkerOperation }) {
  if (!workspaceRegistry || typeof workspaceRegistry.get !== 'function') {
    throw new TypeError('createWorkbenchService requires workspaceRegistry.get().')
  }
  if (typeof dataDirectory !== 'string' || dataDirectory.length === 0) {
    throw new TypeError('createWorkbenchService requires dataDirectory.')
  }
  const store = new ConnectionStore(dataDirectory)
  const secrets = new Map()
  const active = new Set()
  const activeRuns = new Set()
  let records = null
  let loading = null
  let writeTail = Promise.resolve()
  let disposed = false

  const secretKey = (workspaceId, connectionId) => `${workspaceId}\0${connectionId}`
  const hasStoredSecret = (record) => Boolean(secrets.get(secretKey(record.workspaceId, record.id)))

  async function ensureLoaded() {
    if (records !== null) return
    if (!loading) {
      loading = (async () => {
        let raw
        try {
          raw = await store.read()
        } catch (error) {
          if (error instanceof WorkbenchError) throw error
          throw new WorkbenchError('STORAGE_ERROR', 'Could not read the saved connection store.', { status: 500 })
        }
        let parsed
        try {
          parsed = raw.map((record) => normalizeStoredConnection(record))
        } catch {
          throw new WorkbenchError('STORAGE_INVALID', 'The saved connection store contains invalid records.', { status: 500 })
        }
        const ids = new Set()
        for (const record of parsed) {
          if (ids.has(record.id)) throw new WorkbenchError('STORAGE_INVALID', 'The saved connection store contains duplicate ids.', { status: 500 })
          ids.add(record.id)
        }
        records = parsed
      })().finally(() => { loading = null })
    }
    return loading
  }

  async function mutate(callback) {
    if (disposed) throw new WorkbenchError('WORKBENCH_DISPOSED', 'The database workbench is shutting down.', { status: 503 })
    const result = writeTail.then(callback, callback)
    writeTail = result.then(() => undefined, () => undefined)
    return result
  }

  async function resolveWorkspace(workspaceId) {
    requireWorkspaceId(workspaceId)
    let workspace
    try {
      workspace = await workspaceRegistry.get(workspaceId)
    } catch {
      workspace = null
    }
    if (!workspace) throw notFoundError('The DSH workspace is not registered.', 'WORKSPACE_NOT_FOUND')
    if (String(workspace.id) !== workspaceId) throw notFoundError('The DSH workspace is not registered.', 'WORKSPACE_NOT_FOUND')
    if (typeof workspace.path !== 'string' || !isAbsolute(workspace.path)) {
      throw new WorkbenchError('WORKSPACE_INVALID', 'The registered workspace path is invalid.', { status: 409 })
    }
    let canonical
    try {
      canonical = await realpath(workspace.path)
    } catch {
      throw new WorkbenchError('WORKSPACE_UNAVAILABLE', 'The registered workspace directory is unavailable.', { status: 409 })
    }
    if (canonical !== workspace.path) {
      throw new WorkbenchError('WORKSPACE_CHANGED', 'The registered workspace path no longer resolves to itself.', { status: 409 })
    }
    let info
    try {
      info = await stat(canonical)
    } catch {
      throw new WorkbenchError('WORKSPACE_UNAVAILABLE', 'The registered workspace directory is unavailable.', { status: 409 })
    }
    if (!info.isDirectory()) throw new WorkbenchError('WORKSPACE_UNAVAILABLE', 'The registered workspace is not a directory.', { status: 409 })
    return { id: workspaceId, title: String(workspace.title ?? basename(canonical)), path: canonical }
  }

  async function resolveSqliteFile(workspace, relativePath) {
    const candidate = join(workspace.path, ...relativePath.split('/'))
    let canonical
    try {
      canonical = await realpath(candidate)
    } catch {
      throw notFoundError('The SQLite database file was not found inside the registered workspace.', 'SQLITE_FILE_NOT_FOUND')
    }
    const inside = relative(workspace.path, canonical)
    if (inside === '' || inside === '..' || inside.startsWith('../') || inside.startsWith('..\\') || isAbsolute(inside)) {
      throw new WorkbenchError('WORKSPACE_PATH_ESCAPE', 'The SQLite database file resolves outside the selected workspace.', { status: 403 })
    }
    let info
    try {
      info = await stat(canonical)
    } catch {
      throw notFoundError('The SQLite database file was not found inside the registered workspace.', 'SQLITE_FILE_NOT_FOUND')
    }
    if (!info.isFile()) throw validationError('The SQLite database path is not a regular file.', 'SQLITE_FILE_INVALID')
    return canonical
  }

  function findOwnedRecord(connections, workspaceId, connectionId) {
    const record = connections.find((entry) => entry.id === connectionId)
    if (!record || record.workspaceId !== workspaceId) {
      throw notFoundError('The connection was not found in this workspace.', 'CONNECTION_NOT_FOUND')
    }
    return record
  }

  function targetFor(record) {
    return {
      kind: record.kind,
      host: record.host,
      port: record.port,
      database: record.database,
      username: record.username,
      sslMode: record.sslMode,
    }
  }

  function credentialScope(record) {
    if (record.kind === 'sqlite') return null
    return JSON.stringify([record.kind, record.host, record.port, record.database, record.username, record.sslMode])
  }

  /**
   * Single lifecycle for every isolated operation. It rechecks disposal and
   * cancellation after async path resolution, tracks the in-flight promise for
   * durable cleanup, and removes it in finally so results are never retained.
   */
  async function runTracked(operation, { timeoutMs, signal }) {
    if (disposed) throw new WorkbenchError('WORKBENCH_DISPOSED', 'The database workbench is shutting down.', { status: 503 })
    if (signal?.aborted) throw new WorkbenchError('OPERATION_ABORTED', 'The operation was cancelled.', { status: 499 })
    const controller = new AbortController()
    active.add(controller)
    const onAbort = () => controller.abort()
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    let pending = null
    try {
      // Recheck after any async target resolution, immediately before spawn.
      if (disposed) throw new WorkbenchError('WORKBENCH_DISPOSED', 'The database workbench is shutting down.', { status: 503 })
      if (signal?.aborted) throw new WorkbenchError('OPERATION_ABORTED', 'The operation was cancelled.', { status: 499 })
      pending = Promise.resolve().then(() => runOperation(operation, { timeoutMs, signal: controller.signal }))
      activeRuns.add(pending)
      return await pending
    } finally {
      if (pending) activeRuns.delete(pending)
      if (signal) signal.removeEventListener('abort', onAbort)
      active.delete(controller)
    }
  }

  async function executeFor(workspace, record, kind, options, { signal, timeoutMs } = {}) {
    if (disposed) throw new WorkbenchError('WORKBENCH_DISPOSED', 'The database workbench is shutting down.', { status: 503 })
    let target
    let driver
    if (record.kind === 'sqlite') {
      target = { file: await resolveSqliteFile(workspace, record.sqlitePath) }
      driver = 'sqlite'
    } else {
      target = targetFor(record)
      driver = record.kind
    }
    const password = record.kind === 'sqlite' ? '' : (secrets.get(secretKey(workspace.id, record.id)) ?? '')
    const budget = timeoutMs ?? (kind === 'test' ? TIMEOUTS.connectMs : kind === 'query' ? TIMEOUTS.queryMs : TIMEOUTS.catalogMs)
    const operation = {
      driver,
      kind,
      target,
      // Credentials live only in the private IPC payload, never duplicated in
      // the connection target object which drivers might echo in diagnostics.
      secrets: record.kind === 'sqlite' ? undefined : { password },
      options: { ...options, timeoutMs: Math.max(250, budget - 1_000) },
    }
    return runTracked(operation, { timeoutMs: budget, signal })
  }

  async function list(workspaceId) {
    const workspace = await resolveWorkspace(workspaceId)
    await ensureLoaded()
    return {
      connections: records
        .filter((record) => record.workspaceId === workspace.id)
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
        .map((record) => publicConnection(record, hasStoredSecret(record))),
    }
  }

  async function save(workspaceId, id, connectionInput, rawCredentials) {
    const workspace = await resolveWorkspace(workspaceId)
    const normalized = normalizeConnectionInput(connectionInput)
    const credentials = normalizeCredentials(rawCredentials, { allowClear: true })
    const now = new Date().toISOString()
    return mutate(async () => {
      await ensureLoaded()
      let connectionId
      let existing = null
      if (id !== null && id !== undefined) {
        connectionId = requireConnectionId(id)
        existing = findOwnedRecord(records, workspace.id, connectionId)
        if (existing.kind !== normalized.kind) {
          throw new WorkbenchError('CONNECTION_KIND_IMMUTABLE', 'The database kind of an existing connection cannot be changed.', { status: 409 })
        }
      } else {
        connectionId = randomUUID()
        const count = records.filter((record) => record.workspaceId === workspace.id).length
        if (count >= MAX_CONNECTIONS_PER_WORKSPACE) {
          throw new WorkbenchError('CONNECTION_LIMIT', 'This workspace has reached its connection limit.', { status: 409 })
        }
      }
      // Resolve/check the database file only after workspace ownership of an
      // existing id is established, so a foreign id never probes our target.
      if (normalized.kind === 'sqlite') await resolveSqliteFile(workspace, normalized.sqlitePath)
      const record = Object.freeze({
        id: connectionId,
        workspaceId: workspace.id,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        ...normalized,
      })
      // Only validated non-secret fields are written. Never add credentials here.
      const validated = normalizeStoredConnection(record)
      const next = existing
        ? records.map((entry) => entry.id === connectionId ? validated : entry)
        : [...records, validated]
      await store.write(next)
      records = next
      const key = secretKey(workspace.id, connectionId)
      if (validated.kind === 'sqlite' || credentials.cleared) {
        secrets.delete(key)
      } else if (credentials.changed) {
        if (credentials.password.length > 0) secrets.set(key, credentials.password)
        else secrets.delete(key)
      } else if (!existing || credentialScope(existing) !== credentialScope(validated)) {
        // Host/port/database/user/TLS identity changed: the old in-memory
        // password must never be sent to the new target. The user can re-enter
        // it explicitly for this save.
        secrets.delete(key)
      }
      return publicConnection(validated, hasStoredSecret(validated))
    })
  }

  async function remove(workspaceId, id) {
    const workspace = await resolveWorkspace(workspaceId)
    const connectionId = requireConnectionId(id)
    return mutate(async () => {
      await ensureLoaded()
      findOwnedRecord(records, workspace.id, connectionId)
      const next = records.filter((record) => record.id !== connectionId)
      await store.write(next)
      records = next
      secrets.delete(secretKey(workspace.id, connectionId))
      return { id: connectionId }
    })
  }

  async function test(workspaceId, id, connectionInput, rawCredentials, { signal } = {}) {
    const workspace = await resolveWorkspace(workspaceId)
    const normalized = normalizeConnectionInput(connectionInput)
    const credentials = normalizeCredentials(rawCredentials, { allowClear: true })
    await ensureLoaded()
    let existing = null
    if (id !== null && id !== undefined) {
      existing = findOwnedRecord(records, workspace.id, requireConnectionId(id))
    }
    if (normalized.kind === 'sqlite') {
      await resolveSqliteFile(workspace, normalized.sqlitePath)
    }
    let password = ''
    if (normalized.kind !== 'sqlite') {
      if (credentials.cleared) password = ''
      else if (credentials.changed) password = credentials.password
      else if (existing && credentialScope(existing) === credentialScope(normalized)) {
        password = secrets.get(secretKey(workspace.id, existing.id)) ?? ''
      }
    }
    let target
    if (normalized.kind === 'sqlite') {
      target = { file: await resolveSqliteFile(workspace, normalized.sqlitePath) }
    } else {
      target = {
        kind: normalized.kind,
        host: normalized.host,
        port: normalized.port,
        database: normalized.database,
        username: normalized.username,
        sslMode: normalized.sslMode,
      }
    }
    const budget = TIMEOUTS.connectMs
    const operation = {
      driver: normalized.kind,
      kind: 'test',
      target,
      secrets: normalized.kind === 'sqlite' ? undefined : { password },
      options: { timeoutMs: budget - 1_000 },
    }
    return runTracked(operation, { timeoutMs: budget, signal })
  }

  async function ownedForOperation(workspaceId, id) {
    const workspace = await resolveWorkspace(workspaceId)
    const connectionId = requireConnectionId(id)
    await ensureLoaded()
    return { workspace, record: findOwnedRecord(records, workspace.id, connectionId) }
  }

  async function catalog(workspaceId, id, { signal } = {}) {
    const { workspace, record } = await ownedForOperation(workspaceId, id)
    const result = await executeFor(workspace, record, 'catalog', {}, { signal, timeoutMs: TIMEOUTS.catalogMs })
    return { ...result, connectionId: record.id }
  }

  async function tableData(workspaceId, id, input, { signal } = {}) {
    const { workspace, record } = await ownedForOperation(workspaceId, id)
    const schema = requireIdentifier(input.schema, 'schema', MAX_TABLE_IDENTIFIER_LENGTH)
    const table = requireIdentifier(input.table, 'table', MAX_TABLE_IDENTIFIER_LENGTH)
    const limit = requireInteger(input.limit ?? 50, 'limit', 1, 200)
    const offset = requireInteger(input.offset ?? 0, 'offset', 0, 10_000_000)
    if (record.kind === 'sqlite' && schema !== 'main') throw validationError('SQLite only exposes the main schema.', 'INVALID_IDENTIFIER')
    return executeFor(workspace, record, 'table-data', { schema, table, limit, offset }, { signal, timeoutMs: TIMEOUTS.queryMs })
  }

  async function query(workspaceId, id, input, { signal } = {}) {
    const { workspace, record } = await ownedForOperation(workspaceId, id)
    if (typeof input.sql !== 'string' || input.sql.length > MAX_SQL_LENGTH) throw validationError('sql is invalid.', 'SQL_INVALID')
    const maxRows = requireInteger(input.maxRows ?? 500, 'maxRows', 1, 1_000)
    // Host-side first gate. The same check runs again inside the isolated
    // worker, alongside the real read-only database boundaries.
    checkSql(record.kind, input.sql)
    return executeFor(workspace, record, 'query', { sql: input.sql, maxRows }, { signal, timeoutMs: TIMEOUTS.queryMs })
  }

  async function dispose() {
    if (disposed) return
    disposed = true
    for (const controller of active) controller.abort()
    active.clear()
    secrets.clear()
    try { await Promise.allSettled([...activeRuns]) } catch {}
    try { await writeTail } catch {}
  }

  return {
    list,
    save,
    remove,
    test,
    catalog,
    tableData,
    query,
    dispose,
    // Deliberately read-only diagnostic for tests and lifecycle checks.
    debugState: () => ({ loaded: records !== null, recordCount: records?.length ?? 0, activeOperations: active.size, secretCount: secrets.size }),
  }
}
