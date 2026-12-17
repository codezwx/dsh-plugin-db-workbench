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
import { NATIVE_TIMEOUT_MS, runNativeWorker } from './native-runner.js'
import { checkSql } from './sql-policy.js'
import { ConnectionStore } from './store.js'
import { normalizeMutateOperations } from './table-mutation.js'
import { normalizeTableColumns, validateTableFragments } from './table-query.js'
import {
  createCredentialVault,
  credentialFingerprint,
  credentialEnvelopeSignature,
  normalizeCredentialEnvelope,
} from './credential-vault.js'

const MAX_CONNECTIONS_PER_WORKSPACE = 100
const MAX_SQL_LENGTH = 100_000
const MAX_TABLE_IDENTIFIER_LENGTH = 128
const MUTATION_TIMEOUT_MS = 30_000
const DEFINITION_OBJECT_TYPES = new Set(['table', 'view', 'materialized_view', 'function', 'procedure', 'trigger', 'index'])
const DEFINITION_SUPPORTED = Object.freeze({
  mysql: new Set(['table', 'view', 'function', 'procedure']),
  postgres: new Set(['table', 'view', 'materialized_view', 'function', 'procedure', 'index']),
  sqlite: new Set(['table', 'view', 'trigger', 'index']),
})
// Internal sentinel for `executeFor`: ordinary `undefined` still falls back to
// record.database, while this value explicitly selects "no default database".
// MySQL database listing must connect without one so it keeps working even if
// the saved initial database was dropped or its access was revoked.
const NO_DATABASE = Symbol('no-database')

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
export function createWorkbenchService({
  workspaceRegistry, dataDirectory,
  runOperation = runWorkerOperation, runNativeTransfer = runNativeWorker,
  credentialVault = null,
}) {
  if (!workspaceRegistry || typeof workspaceRegistry.get !== 'function') {
    throw new TypeError('createWorkbenchService requires workspaceRegistry.get().')
  }
  if (typeof dataDirectory !== 'string' || dataDirectory.length === 0) {
    throw new TypeError('createWorkbenchService requires dataDirectory.')
  }
  const store = new ConnectionStore(dataDirectory)
  const vault = credentialVault || createCredentialVault(dataDirectory)
  const secrets = new Map()
  // Persisted ciphertext envelopes live in the same atomically replaced store
  // document as connection metadata. Cache/inflight entries are always bound
  // to a specific envelope signature so a late decrypt can never restore an
  // old password after a newer save/clear/delete.
  const credentialEnvelopes = new Map()
  const credentialCache = new Map()
  const credentialInflight = new Map()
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
        let loaded
        try {
          loaded = await store.readState()
        } catch (error) {
          if (error instanceof WorkbenchError) throw error
          throw new WorkbenchError('STORAGE_ERROR', 'Could not read the saved connection store.', { status: 500 })
        }
        let parsed
        try {
          parsed = loaded.connections.map((record) => normalizeStoredConnection(record))
        } catch {
          throw new WorkbenchError('STORAGE_INVALID', 'The saved connection store contains invalid records.', { status: 500 })
        }
        const ids = new Set()
        for (const record of parsed) {
          if (ids.has(record.id)) throw new WorkbenchError('STORAGE_INVALID', 'The saved connection store contains duplicate ids.', { status: 500 })
          ids.add(record.id)
        }
        for (const record of parsed) {
          if (record.kind === 'sqlite') continue
          const rawEnvelope = loaded.encryptedCredentials && Object.hasOwn(loaded.encryptedCredentials, record.id)
            ? loaded.encryptedCredentials[record.id] : undefined
          if (rawEnvelope === undefined) continue
          credentialEnvelopes.set(record.id, normalizeCredentialEnvelope(rawEnvelope, {
            workspaceId: record.workspaceId, connectionId: record.id,
          }))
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

  /**
   * Build the worker target for a network connection. The selected database
   * defaults to the saved one; MySQL connections without one must not carry a
   * `database` key at all (the driver then connects with no default schema).
   */
  function targetFor(record, database = record.database) {
    const selected = database === NO_DATABASE ? undefined : database
    return {
      kind: record.kind,
      host: record.host,
      port: record.port,
      ...(selected === undefined ? {} : { database: selected }),
      username: record.username,
      sslMode: record.sslMode,
    }
  }

  function credentialScope(record) {
    if (record.kind === 'sqlite') return null
    // The in-memory password belongs to the server + account + TLS boundary,
    // not to a particular database. Changing the default/selected/guide
    // database must keep the password reusable; changing host, port,
    // username, TLS mode or kind loses it.
    return JSON.stringify([record.kind, record.host, record.port, record.username, record.sslMode])
  }

  function credentialUnavailableError() {
    return new WorkbenchError(
      'CREDENTIAL_STORAGE_UNAVAILABLE',
      'Secure local credential storage is unavailable on this platform; the password can be kept only for this Host session.',
      { status: 409 },
    )
  }

  function credentialStorageError() {
    return new WorkbenchError(
      'CREDENTIAL_STORAGE_ERROR',
      'The operating system could not securely store the password; nothing was saved.',
      { status: 503 },
    )
  }

  function credentialUnreadableError() {
    return new WorkbenchError(
      'CREDENTIAL_UNREADABLE',
      'The locally remembered credential could not be decrypted; enter the password again or clear the remembered credential.',
      { status: 409 },
    )
  }

  function currentEnvelopeFor(record) {
    if (record.kind === 'sqlite') return null
    const envelope = credentialEnvelopes.get(record.id)
    return envelope && envelope.workspaceId === record.workspaceId ? envelope : null
  }

  function rememberPreferenceFor(record) {
    return record.kind !== 'sqlite' && currentEnvelopeFor(record) !== null
  }

  /**
   * Decrypt one persisted envelope lazily, caching by the exact envelope
   * signature. A result is written back only while that identical envelope is
   * still current, so concurrent save/clear/delete cannot be overwritten by a
   * late decrypt of an older ciphertext.
   */
  async function hydrateRecordCredential(record) {
    if (record.kind === 'sqlite') return { state: 'none', stale: false }
    const key = secretKey(record.workspaceId, record.id)
    const envelope = currentEnvelopeFor(record)
    if (!envelope) return { state: secrets.has(key) ? 'session' : 'none', stale: false }
    if (!envelope.invalid && envelope.sealed === undefined) {
      return { state: secrets.has(key) ? 'session' : 'none', stale: false }
    }
    const signature = credentialEnvelopeSignature(envelope)
    const cached = credentialCache.get(key)
    if (cached?.signature === signature) return { state: cached.state, stale: false }
    const inflightKey = key + '\0' + signature
    let pending = credentialInflight.get(inflightKey)
    if (!pending) {
      pending = (async () => {
        let state = 'ready'
        let password
        try {
          if (!vault.available) throw credentialUnavailableError()
          if (envelope.invalid) throw credentialUnreadableError()
          password = await vault.open({
            workspaceId: record.workspaceId, connectionId: record.id, record, envelope,
          })
          if (typeof password !== 'string' || password.length === 0) throw credentialUnreadableError()
        } catch {
          state = 'unreadable'
          password = undefined
        }
        if (disposed) return { state: 'stale', stale: true }
        const stillCurrent = credentialEnvelopes.get(record.id) === envelope
          && Boolean(records?.some((entry) => entry.id === record.id && entry.workspaceId === record.workspaceId))
        if (!stillCurrent) return { state: 'stale', stale: true }
        credentialCache.set(key, { signature, state })
        if (state === 'ready') secrets.set(key, password)
        else secrets.delete(key)
        return { state, stale: false }
      })()
      credentialInflight.set(inflightKey, pending)
      pending.finally(() => {
        if (credentialInflight.get(inflightKey) === pending) credentialInflight.delete(inflightKey)
      }).catch(() => {})
    }
    return pending
  }

  function publicRecord(record) {
    if (record.kind === 'sqlite') return publicConnection(record, false)
    const key = secretKey(record.workspaceId, record.id)
    const envelope = currentEnvelopeFor(record)
    const cache = credentialCache.get(key)
    const signature = envelope ? credentialEnvelopeSignature(envelope) : null
    const isSealed = Boolean(envelope && !envelope.invalid && envelope.sealed !== undefined)
    // Never spawn a decryptor just to list connections. A structurally valid
    // envelope bound to this exact target reports as remembered; known
    // failures/format mismatches are unreadable without trying the ciphertext.
    const metadataValid = isSealed && vault.available
      && envelope.fingerprint === credentialFingerprint(dataDirectory, {
        workspaceId: record.workspaceId, connectionId: record.id, record,
      })
    const known = envelope && cache?.signature === signature ? cache.state : null
    const remembered = Boolean(metadataValid && known !== 'unreadable')
    const unreadable = Boolean((envelope && envelope.invalid) || (isSealed && !metadataValid)
      || (known === 'unreadable'))
    return publicConnection(record, hasStoredSecret(record), {
      rememberCredential: rememberPreferenceFor(record),
      remembered,
      credentialUnreadable: unreadable,
      credentialStorage: vault.capability,
    })
  }

  async function executionPassword(record) {
    if (record.kind === 'sqlite') return ''
    const key = secretKey(record.workspaceId, record.id)
    if (currentEnvelopeFor(record)) {
      const hydrated = await hydrateRecordCredential(record)
      if (hydrated.state === 'unreadable') throw credentialUnreadableError()
      if (hydrated.state === 'stale') return ''
      if (hydrated.state === 'ready') return secrets.get(key) ?? ''
    }
    return secrets.get(key) ?? ''
  }

  /**
   * Single lifecycle for every isolated operation. It rechecks disposal and
   * cancellation after async path resolution, tracks the in-flight promise for
   * durable cleanup, and removes it in finally so results are never retained.
   */
  async function runTracked(operation, { timeoutMs, signal, runner = runOperation }) {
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
      pending = Promise.resolve().then(() => runner(operation, { timeoutMs, signal: controller.signal }))
      activeRuns.add(pending)
      return await pending
    } finally {
      if (pending) activeRuns.delete(pending)
      if (signal) signal.removeEventListener('abort', onAbort)
      active.delete(controller)
    }
  }

  async function executeFor(workspace, record, kind, options, { signal, timeoutMs, database } = {}) {
    if (disposed) throw new WorkbenchError('WORKBENCH_DISPOSED', 'The database workbench is shutting down.', { status: 503 })
    let target
    let driver
    if (record.kind === 'sqlite') {
      target = { file: await resolveSqliteFile(workspace, record.sqlitePath) }
      driver = 'sqlite'
    } else {
      target = targetFor(record, database === undefined ? record.database : database)
      driver = record.kind
    }
    const password = await executionPassword(record)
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
    const owned = records.filter((record) => record.workspaceId === workspace.id)
    return {
      connections: owned
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
        .map(publicRecord),
      credentialStorage: vault.capability,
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
      const key = secretKey(workspace.id, connectionId)
      let finalPassword = ''
      let finalEnvelope = null
      if (normalized.kind !== 'sqlite') {
        const existingEnvelope = existing ? currentEnvelopeFor(existing) : null
        const sameScope = Boolean(existing && credentialScope(existing) === credentialScope(normalized))
        const rememberPreference = credentials.cleared
          ? false
          : credentials.remember !== undefined
            ? credentials.remember
            : existing ? rememberPreferenceFor(existing) : false
        // Decrypt only when an unchanged-target save without a new password
        // explicitly turns persistence off and must keep the current session
        // password until restart. Clear, rotate, target changes and retained
        // envelopes need no old plaintext.
        if (existingEnvelope && sameScope && !credentials.changed && !credentials.cleared && !rememberPreference) {
          await hydrateRecordCredential(existing)
        }
        if (credentials.cleared) {
          finalPassword = ''
          finalEnvelope = null
        } else {
          const existingSession = existing && sameScope ? (secrets.get(key) ?? '') : ''
          if (credentials.changed) finalPassword = credentials.password ?? ''
          else if (existing && sameScope) finalPassword = existingSession
          else finalPassword = ''
          const retainingEnvelope = Boolean(existingEnvelope && sameScope && !credentials.changed)
          const creatingSeal = rememberPreference && finalPassword.length > 0
            && !(retainingEnvelope && existingEnvelope.sealed !== undefined)
          if (rememberPreference && !vault.available) {
            if (credentials.remember === true) throw credentialUnavailableError()
            // Preserve the preference and, for an unchanged target, an already
            // sealed envelope that this platform cannot open. Never create a
            // plaintext or weak-encryption fallback.
            finalEnvelope = retainingEnvelope ? existingEnvelope : Object.freeze({
              version: 1,
              scheme: 'windows-dpapi-currentuser',
              workspaceId: workspace.id,
              connectionId,
            })
          } else if (!rememberPreference) {
            finalEnvelope = null
          } else if (retainingEnvelope && (existingEnvelope.invalid || existingEnvelope.sealed !== undefined)) {
            // Retain sealed/unreadable ciphertext across name/database edits.
            finalEnvelope = existingEnvelope
          } else if (creatingSeal) {
            try {
              finalEnvelope = await vault.seal({ workspaceId: workspace.id, connectionId, record: normalized, password: finalPassword })
            } catch (error) {
              if (error instanceof WorkbenchError) throw error
              throw credentialStorageError()
            }
          } else if (retainingEnvelope) {
            finalEnvelope = existingEnvelope
          } else {
            // Preference remains on with no available password (for example
            // after a target change or explicit empty password), but the old
            // ciphertext is never inherited by another scope.
            finalEnvelope = Object.freeze({
              version: 1,
              scheme: 'windows-dpapi-currentuser',
              workspaceId: workspace.id,
              connectionId,
            })
          }
        }
      }
      const record = Object.freeze({
        id: connectionId,
        workspaceId: workspace.id,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        ...normalized,
      })
      // Connection records contain only validated non-secret fields.
      const validated = normalizeStoredConnection(record)
      const next = existing
        ? records.map((entry) => entry.id === connectionId ? validated : entry)
        : [...records, validated]
      const nextEnvelopes = new Map(credentialEnvelopes)
      if (finalEnvelope) nextEnvelopes.set(connectionId, finalEnvelope)
      else nextEnvelopes.delete(connectionId)
      // Connection metadata, remember preference and sealed ciphertext are one
      // atomic replacement. A failed write leaves every in-memory map as-is.
      await store.writeState(next, nextEnvelopes)
      records = next
      const previousEnvelope = credentialEnvelopes.get(connectionId)
      credentialEnvelopes.clear()
      for (const [envelopeId, envelope] of nextEnvelopes) credentialEnvelopes.set(envelopeId, envelope)
      if (validated.kind === 'sqlite') {
        credentialCache.delete(key)
        secrets.delete(key)
      } else if (!finalEnvelope || (!finalEnvelope.invalid && finalEnvelope.sealed === undefined)) {
        credentialCache.delete(key)
        if (finalPassword.length > 0) secrets.set(key, finalPassword)
        else secrets.delete(key)
      } else {
        const signature = credentialEnvelopeSignature(finalEnvelope)
        const cached = credentialCache.get(key)
        const retained = Boolean(existing && finalEnvelope === previousEnvelope)
        if (retained) {
          if (cached?.signature === signature && cached.state === 'ready') {
            if (finalPassword.length > 0) secrets.set(key, finalPassword)
          } else if (cached?.signature === signature && cached.state === 'unreadable') {
            secrets.delete(key)
          } else if (finalEnvelope.invalid) {
            credentialCache.set(key, { signature, state: 'unreadable' })
            secrets.delete(key)
          } else if (finalPassword.length === 0) {
            secrets.delete(key)
          }
        } else if (!finalEnvelope.invalid && finalPassword.length > 0) {
          credentialCache.set(key, { signature, state: 'ready' })
          secrets.set(key, finalPassword)
        } else {
          credentialCache.set(key, { signature, state: 'unreadable' })
          secrets.delete(key)
        }
      }
      return publicRecord(validated)
    })
  }

  async function remove(workspaceId, id) {
    const workspace = await resolveWorkspace(workspaceId)
    const connectionId = requireConnectionId(id)
    return mutate(async () => {
      await ensureLoaded()
      findOwnedRecord(records, workspace.id, connectionId)
      const next = records.filter((record) => record.id !== connectionId)
      const nextEnvelopes = new Map(credentialEnvelopes)
      nextEnvelopes.delete(connectionId)
      await store.writeState(next, nextEnvelopes)
      records = next
      credentialEnvelopes.clear()
      for (const [envelopeId, envelope] of nextEnvelopes) credentialEnvelopes.set(envelopeId, envelope)
      const key = secretKey(workspace.id, connectionId)
      secrets.delete(key)
      credentialCache.delete(key)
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
        if (currentEnvelopeFor(existing)) {
          const hydrated = await hydrateRecordCredential(existing)
          if (hydrated.state === 'unreadable') throw credentialUnreadableError()
        }
        password = secrets.get(secretKey(workspace.id, existing.id)) ?? ''
      }
    }
    let target
    if (normalized.kind === 'sqlite') {
      target = { file: await resolveSqliteFile(workspace, normalized.sqlitePath) }
    } else {
      // normalized is a canonical connection draft: MySQL without a database
      // has no key, PostgreSQL always has its guide database (default
      // "postgres"). The password is only ever placed in `secrets`.
      target = targetFor(normalized)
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
    if (record.kind !== 'sqlite') {
      throw validationError(
        'The full catalog is only available for SQLite connections. Use databases, schemas, objects and columns for network databases.',
        'INVALID_OPERATION',
      )
    }
    const result = await executeFor(workspace, record, 'catalog', {}, { signal, timeoutMs: TIMEOUTS.catalogMs })
    return { ...result, connectionId: record.id }
  }

  async function tableData(workspaceId, id, input, { signal } = {}) {
    const { workspace, record } = await ownedForOperation(workspaceId, id)
    const schema = requireIdentifier(input.schema, 'schema', MAX_TABLE_IDENTIFIER_LENGTH)
    const table = requireIdentifier(input.table, 'table', MAX_TABLE_IDENTIFIER_LENGTH)
    const limit = requireInteger(input.limit ?? 50, 'limit', 1, 200)
    const offset = requireInteger(input.offset ?? 0, 'offset', 0, 10_000_000)
    // Optional controlled-view fragments. Syntax is checked here (dialect
    // aware) so malformed filters/order lists fail before any worker spawn;
    // the driver builder checks the same rules again immediately before SQL
    // construction, and validates selected columns against the real catalog.
    const fragments = validateTableFragments(record.kind, { where: input.where, orderBy: input.orderBy })
    const columns = normalizeTableColumns(input.columns)
    const tableOptions = {
      schema,
      table,
      limit,
      offset,
      ...(fragments.where === undefined ? {} : { where: fragments.where }),
      ...(fragments.orderBy === undefined ? {} : { orderBy: fragments.orderBy }),
      ...(columns === undefined ? {} : { columns }),
    }
    if (record.kind === 'sqlite') {
      if (schema !== 'main') throw validationError('SQLite only exposes the main schema.', 'INVALID_IDENTIFIER')
      if (input.database !== undefined && input.database !== 'main') {
        throw validationError('SQLite only exposes the main database.', 'INVALID_IDENTIFIER')
      }
      return executeFor(workspace, record, 'table-data', tableOptions, { signal, timeoutMs: TIMEOUTS.queryMs })
    }
    let database
    if (record.kind === 'mysql') {
      // MySQL's schema is its database. With no explicit database, table data
      // keeps using the client-supplied schema as the database (the v0.1
      // schema-qualified behavior), never the saved initial database. When
      // both are supplied they must agree.
      database = input.database ?? schema
      if (schema !== database) {
        throw validationError('schema must match the selected database for MySQL.', 'INVALID_IDENTIFIER')
      }
    } else {
      database = input.database ?? record.database
    }
    if (database === undefined) throw validationError('database is required for this operation.')
    requireIdentifier(database, 'database', MAX_TABLE_IDENTIFIER_LENGTH)
    return executeFor(
      workspace,
      record,
      'table-data',
      tableOptions,
      { signal, timeoutMs: TIMEOUTS.queryMs, database },
    )
  }

  async function query(workspaceId, id, input, { signal } = {}) {
    const { workspace, record } = await ownedForOperation(workspaceId, id)
    if (typeof input.sql !== 'string' || input.sql.length > MAX_SQL_LENGTH) throw validationError('sql is invalid.', 'SQL_INVALID')
    const maxRows = requireInteger(input.maxRows ?? 500, 'maxRows', 1, 1_000)
    // Host-side first gate. The same check runs again inside the isolated
    // worker, alongside the database-enforced permissions and SQLite file boundaries.
    checkSql(record.kind, input.sql)
    // PostgreSQL query context: an optional schema becomes the transaction-local
    // search_path (set by the driver). The other dialects have no separate
    // schema layer here, so an explicitly supplied schema is rejected rather
    // than silently ignored.
    let schema
    if (input.schema !== undefined && input.schema !== null) {
      schema = requireIdentifier(input.schema, 'schema', MAX_TABLE_IDENTIFIER_LENGTH)
      if (record.kind !== 'postgres') {
        throw validationError('schema is only supported for PostgreSQL query execution.', 'INVALID_OPERATION')
      }
    }
    if (record.kind === 'sqlite') {
      if (input.database !== undefined && input.database !== 'main') {
        throw validationError('SQLite only exposes the main database.', 'INVALID_IDENTIFIER')
      }
      return executeFor(workspace, record, 'query', { sql: input.sql, maxRows }, { signal, timeoutMs: TIMEOUTS.queryMs })
    }
    const database = input.database ?? record.database
    if (record.kind === 'mysql') {
      // A MySQL connection may genuinely have no default database. SQL can
      // still run in that mode (SHOW ..., SELECT VERSION(), db.table joins);
      // unqualified table references come back as DB_NO_DATABASE_SELECTED.
      if (database !== undefined) requireIdentifier(database, 'database', MAX_TABLE_IDENTIFIER_LENGTH)
    } else {
      if (database === undefined) throw validationError('database is required for this operation.')
      requireIdentifier(database, 'database', MAX_TABLE_IDENTIFIER_LENGTH)
    }
    const options = { sql: input.sql, maxRows, ...(schema === undefined ? {} : { schema }) }
    return executeFor(workspace, record, 'query', options, { signal, timeoutMs: TIMEOUTS.queryMs, database })
  }

  async function mutateTable(workspaceId, id, input, { signal } = {}) {
    const { workspace, record } = await ownedForOperation(workspaceId, id)
    const schema = requireIdentifier(input?.schema, 'schema', MAX_TABLE_IDENTIFIER_LENGTH)
    const table = requireIdentifier(input?.table, 'table', MAX_TABLE_IDENTIFIER_LENGTH)
    const operations = normalizeMutateOperations(input?.operations)
    let database
    if (record.kind === 'sqlite') {
      if (schema !== 'main') throw validationError('SQLite only exposes the main schema.', 'INVALID_IDENTIFIER')
      if (input.database !== undefined && input.database !== null && input.database !== 'main') {
        throw validationError('SQLite only exposes the main database.', 'INVALID_IDENTIFIER')
      }
      for (let index = 0; index < operations.length; index++) {
        const op = operations[index]
        if (op.op !== 'update') continue
        for (const name of Object.keys(op.changes)) {
          if (op.changes[name].kind !== 'default') continue
          throw new WorkbenchError(
            'EDIT_UNSUPPORTED',
            'SQLite does not support updating a column to its DEFAULT value.',
            { status: 409, details: { reason: 'EDIT_DEFAULT_UNSUPPORTED', operationIndex: index, op: 'update', column: name } },
          )
        }
      }
    } else if (record.kind === 'mysql') {
      database = input.database ?? schema
      if (schema !== database) throw validationError('schema must match the selected database for MySQL.', 'INVALID_IDENTIFIER')
      requireIdentifier(database, 'database', MAX_TABLE_IDENTIFIER_LENGTH)
    } else {
      database = input.database ?? record.database
      if (database === undefined) throw validationError('database is required for this operation.')
      requireIdentifier(database, 'database', MAX_TABLE_IDENTIFIER_LENGTH)
    }
    if (signal?.aborted) throw new WorkbenchError('OPERATION_ABORTED', 'The operation was cancelled.', { status: 499 })
    let raw
    try {
      raw = await executeFor(workspace, record, 'mutate-table', { schema, table, operations }, {
        signal,
        timeoutMs: MUTATION_TIMEOUT_MS,
        database,
      })
    } catch (error) {
      if (error instanceof WorkbenchError) {
        // The driver returns every post-BEGIN outcome (including conflicts,
        // constraint errors and unknown outcomes) as a structured value. A
        // thrown error here is an unambiguous pre-transaction failure, or a
        // worker/transport failure whose transaction state cannot be known.
        if (error.code.startsWith('EDIT_') || error.code.startsWith('DB_')
          || error.code === 'VALIDATION' || error.code === 'INVALID_IDENTIFIER' || error.code === 'INVALID_OPERATION') {
          throw error
        }
      }
      throw new WorkbenchError(
        'EDIT_OUTCOME_UNKNOWN',
        'The transaction outcome is unknown; the connection or worker was interrupted and changes may or may not have been committed.',
        { status: 503, details: { commitAttempted: false, mayHaveCommitted: true } },
      )
    }
    if (raw && typeof raw === 'object' && raw.mutationError && typeof raw.mutationError === 'object') {
      const failure = raw.mutationError
      const code = typeof failure.code === 'string' && failure.code.length > 0 ? failure.code : 'EDIT_OUTCOME_UNKNOWN'
      const status = Number.isInteger(failure.status) && failure.status >= 400 && failure.status <= 599 ? failure.status : 409
      const message = typeof failure.message === 'string' && failure.message.length > 0 ? failure.message : 'The table change failed.'
      const details = failure.details && typeof failure.details === 'object' ? failure.details : undefined
      throw new WorkbenchError(code, message, { status, ...(details === undefined ? {} : { details }) })
    }
    if (!raw || typeof raw !== 'object' || raw.committed !== true) {
      throw new WorkbenchError(
        'EDIT_OUTCOME_UNKNOWN',
        'The transaction outcome is unknown; the worker returned no confirmed commit.',
        { status: 503, details: { commitAttempted: false, mayHaveCommitted: true } },
      )
    }
    return raw
  }

  async function databases(workspaceId, id, { signal } = {}) {
    const { workspace, record } = await ownedForOperation(workspaceId, id)
    if (record.kind === 'sqlite') {
      throw validationError('Listing databases is not supported for SQLite connections.', 'INVALID_OPERATION')
    }
    // The saved database is only the initial/guide database here. MySQL always
    // lists with no default database (the sentinel forces that even when a
    // saved initial database exists); PostgreSQL connects to its guide
    // database (default "postgres").
    const selection = record.kind === 'mysql' ? NO_DATABASE : undefined
    const result = await executeFor(workspace, record, 'databases', {}, {
      signal,
      timeoutMs: TIMEOUTS.catalogMs,
      database: selection,
    })
    return { ...result, connectionId: record.id }
  }

  async function schemas(workspaceId, id, input, { signal } = {}) {
    const { workspace, record } = await ownedForOperation(workspaceId, id)
    if (record.kind !== 'postgres') {
      throw validationError('Listing schemas is only supported for PostgreSQL connections.', 'INVALID_OPERATION')
    }
    const database = requireIdentifier(input?.database, 'database', MAX_TABLE_IDENTIFIER_LENGTH)
    const result = await executeFor(workspace, record, 'schemas', {}, { signal, timeoutMs: TIMEOUTS.catalogMs, database })
    return { ...result, connectionId: record.id }
  }

  async function objects(workspaceId, id, input, { signal } = {}) {
    const { workspace, record } = await ownedForOperation(workspaceId, id)
    if (record.kind === 'sqlite') {
      throw validationError('Listing objects is not supported for SQLite connections.', 'INVALID_OPERATION')
    }
    const database = requireIdentifier(input?.database, 'database', MAX_TABLE_IDENTIFIER_LENGTH)
    let schema
    if (record.kind === 'postgres') {
      schema = requireIdentifier(input?.schema, 'schema', MAX_TABLE_IDENTIFIER_LENGTH)
    } else if (input?.schema !== undefined && input?.schema !== null) {
      schema = requireIdentifier(input.schema, 'schema', MAX_TABLE_IDENTIFIER_LENGTH)
      if (schema !== database) {
        throw validationError('schema must match the selected database for MySQL.', 'INVALID_IDENTIFIER')
      }
      // MySQL has no separate schema layer; only the database is sent on.
      schema = undefined
    }
    const options = record.kind === 'postgres' ? { schema } : {}
    const result = await executeFor(workspace, record, 'objects', options, { signal, timeoutMs: TIMEOUTS.catalogMs, database })
    return { ...result, connectionId: record.id }
  }

  async function columns(workspaceId, id, input, { signal } = {}) {
    const { workspace, record } = await ownedForOperation(workspaceId, id)
    if (record.kind === 'sqlite') {
      throw validationError('Listing columns is not supported for SQLite connections.', 'INVALID_OPERATION')
    }
    const database = requireIdentifier(input?.database, 'database', MAX_TABLE_IDENTIFIER_LENGTH)
    const schema = requireIdentifier(input?.schema, 'schema', MAX_TABLE_IDENTIFIER_LENGTH)
    const table = requireIdentifier(input?.table, 'table', MAX_TABLE_IDENTIFIER_LENGTH)
    if (record.kind === 'mysql' && schema !== database) {
      throw validationError('schema must match the selected database for MySQL.', 'INVALID_IDENTIFIER')
    }
    const options = record.kind === 'postgres' ? { schema, table } : { table }
    const result = await executeFor(workspace, record, 'columns', options, { signal, timeoutMs: TIMEOUTS.catalogMs, database })
    return { ...result, connectionId: record.id }
  }

  async function definition(workspaceId, id, input, { signal } = {}) {
    const { workspace, record } = await ownedForOperation(workspaceId, id)
    const name = requireIdentifier(input?.name, 'name', MAX_TABLE_IDENTIFIER_LENGTH)
    const objectType = input?.objectType
    if (typeof objectType !== 'string' || !DEFINITION_OBJECT_TYPES.has(objectType)) {
      throw validationError('objectType is invalid.')
    }
    if (!DEFINITION_SUPPORTED[record.kind].has(objectType)) {
      throw validationError(`Definition for ${objectType} is not supported for ${record.kind} connections.`, 'INVALID_OPERATION')
    }
    let identity = input?.identity ?? undefined
    if (identity !== undefined) {
      if (typeof identity !== 'string' || identity.length === 0 || /[\u0000-\u001f\u007f]/.test(identity)) {
        throw validationError('identity is invalid.')
      }
      if (record.kind === 'postgres' && (objectType === 'function' || objectType === 'procedure')) {
        if (!/^[0-9]{1,20}$/.test(identity)) {
          throw validationError('identity must be a numeric PostgreSQL routine oid.')
        }
      } else if (identity.length > 128) {
        throw validationError('identity is invalid.')
      }
    }
    let database
    let options
    if (record.kind === 'sqlite') {
      if (input?.database !== undefined && input?.database !== null && input.database !== 'main') {
        throw validationError('SQLite only exposes the main database.', 'INVALID_IDENTIFIER')
      }
      if (input?.schema !== undefined && input?.schema !== null && input.schema !== 'main') {
        throw validationError('SQLite only exposes the main schema.', 'INVALID_IDENTIFIER')
      }
      options = { name, objectType }
    } else if (record.kind === 'mysql') {
      let schema = input?.schema ?? undefined
      database = input?.database ?? schema ?? record.database
      if (schema === undefined) schema = database
      if (database === undefined) throw validationError('database is required for this operation.')
      database = requireIdentifier(database, 'database', MAX_TABLE_IDENTIFIER_LENGTH)
      schema = requireIdentifier(schema, 'schema', MAX_TABLE_IDENTIFIER_LENGTH)
      if (schema !== database) {
        throw validationError('schema must match the selected database for MySQL.', 'INVALID_IDENTIFIER')
      }
      options = { name, objectType }
    } else {
      database = input?.database ?? record.database
      if (database === undefined) throw validationError('database is required for this operation.')
      database = requireIdentifier(database, 'database', MAX_TABLE_IDENTIFIER_LENGTH)
      const schema = requireIdentifier(input?.schema, 'schema', MAX_TABLE_IDENTIFIER_LENGTH)
      options = { name, objectType, schema, ...(identity === undefined ? {} : { identity }) }
    }
    const result = await executeFor(workspace, record, 'definition', options, {
      signal,
      timeoutMs: TIMEOUTS.catalogMs,
      database,
    })
    return { ...result, connectionId: record.id }
  }

  async function nativeTransfer(workspaceId, connectionId, input, { signal } = {}) {
    if (disposed) throw new WorkbenchError('WORKBENCH_DISPOSED', 'The database workbench is shutting down.', { status: 503 })
    const workspace = await resolveWorkspace(workspaceId)
    await ensureLoaded()
    const record = findOwnedRecord(records, workspace.id, connectionId)
    const operation = input.operation
    if (!['export', 'import', 'runSql'].includes(operation)) throw validationError('operation is invalid.')
    if (input.schema !== undefined) throw validationError('schema is not supported for nativeTransfer; native jobs are database-scoped.', 'NATIVE_SCHEMA_UNSUPPORTED')
    const options = {
      kind: record.kind,
      operation,
      workspacePath: workspace.path,
      timeoutMs: NATIVE_TIMEOUT_MS - 60_000,
      ...(input.tools ? { tools: input.tools } : {}),
      ...(operation === 'export' ? { outputPath: input.outputPath } : { inputPath: input.inputPath }),
    }
    if (record.kind === 'sqlite') {
      if (operation === 'import') options.outputPath = input.targetPath
      else options.sourcePath = record.sqlitePath
    } else {
      const selected = input.database ?? record.database
      if (selected === undefined) throw validationError('database is required for this operation.')
      const password = await executionPassword(record)
      const connection = { ...targetFor(record, selected), password }
      options.connection = connection
      options.database = selected
      if (operation === 'export') options.sourceDatabase = selected
      else options.targetDatabase = selected
    }
    try {
      const result = await runTracked(options, { timeoutMs: NATIVE_TIMEOUT_MS, signal, runner: runNativeTransfer })
      return { ...result, connectionId: record.id, workspaceId: workspace.id }
    } catch (error) {
      const code = error instanceof WorkbenchError ? error.code : 'NATIVE_TRANSFER_FAILED'
      const details = error instanceof WorkbenchError && error.details && typeof error.details === 'object' ? error.details : {}
      // A started tool failing/timing out carries the bounded redacted log and
      // exit code. Return it as a completed task with an error status so the UI
      // can show the partial-execution warning, rather than a bare HTTP error.
      if ((code === 'NATIVE_TOOL_FAILED' || code === 'NATIVE_TRANSFER_TIMEOUT' || code === 'NATIVE_TRANSFER_ABORTED') && details.id) {
        const startedMs = Date.parse(details.startedAt || '')
        const durationMs = Number.isFinite(details.durationMs) ? details.durationMs : (Number.isFinite(startedMs) ? Math.max(0, Date.now() - startedMs) : null)
        return {
          ok: false,
          status: code === 'NATIVE_TRANSFER_ABORTED' ? 'cancelled' : 'error',
          cancelled: code === 'NATIVE_TRANSFER_ABORTED',
          id: details.id, kind: record.kind, operation, tool: details.tool || null,
          startedAt: details.startedAt || null, finishedAt: details.finishedAt || new Date().toISOString(), durationMs,
          exitCode: details.exitCode ?? null, log: typeof details.log === 'string' ? details.log : '', logTruncated: Boolean(details.logTruncated),
          mayHavePartialEffect: Boolean(details.mayHavePartialEffect),
          error: { code, message: error.message || 'The native transfer failed.' },
          connectionId: record.id, workspaceId: workspace.id,
        }
      }
      const mapped = {
        NATIVE_TOOL_MISSING: ['TRANSFER_TOOL_NOT_FOUND', 503],
        NATIVE_TOOL_OVERRIDE_INVALID: ['TRANSFER_TOOL_NOT_FOUND', 400],
        NATIVE_PATH_ESCAPE: ['TRANSFER_PATH_INVALID', 403],
        NATIVE_OUTPUT_CONFLICTS_SOURCE: ['TRANSFER_PATH_INVALID', 400],
        NATIVE_TARGET_EXISTS: ['TRANSFER_TARGET_EXISTS', 409],
        NATIVE_TARGET_NOT_EMPTY: ['TRANSFER_TARGET_NOT_EMPTY', 409],
        NATIVE_TRANSFER_ABORTED: ['TRANSFER_CANCELLED', 499],
        NATIVE_TOOL_FAILED: ['TRANSFER_TOOL_FAILED', 500],
        NATIVE_SCRIPT_FORBIDDEN_COMMAND: ['TRANSFER_SCRIPT_FORBIDDEN', 400],
      }[code]
      if (mapped) throw new WorkbenchError(mapped[0], error.message || 'The native transfer failed.', { status: mapped[1] })
      throw error
    }
  }

  async function dispose() {
    if (disposed) return
    disposed = true
    for (const controller of active) controller.abort()
    active.clear()
    secrets.clear()
    try { await Promise.allSettled([...activeRuns]) } catch {}
    try { await writeTail } catch {}
    // A decrypt or save continuation queued behind writeTail may have filled
    // caches before disposal completed; do not retain any plaintext after it.
    secrets.clear()
    credentialCache.clear()
    credentialInflight.clear()
  }

  return {
    list,
    save,
    remove,
    test,
    catalog,
    tableData,
    query,
    mutateTable,
    databases,
    schemas,
    objects,
    columns,
    definition,
    nativeTransfer,
    dispose,
    // Deliberately side-effect-free diagnostic for tests and lifecycle checks.
    debugState: () => ({ loaded: records !== null, recordCount: records?.length ?? 0, activeOperations: active.size, secretCount: secrets.size }),
  }
}
