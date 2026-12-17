import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  createCredentialVault,
  credentialFingerprint,
  normalizeCredentialEnvelope,
  resolveCredentialCapability,
  windowsPowershellPath,
  CREDENTIAL_STORAGE_DPAPI,
  CREDENTIAL_STORAGE_UNAVAILABLE,
} from '../lib/credential-vault.js'
import { createWorkbenchService } from '../lib/service.js'
import { handleApiRequest } from '../lib/api.js'
import { normalizeError } from '../lib/executor.js'

const MYSQL = Object.freeze({
  kind: 'mysql', name: 'Remembered MySQL', host: 'db.example', port: 3306,
  database: 'app', username: 'reader', sslMode: 'disable',
})
const PG = Object.freeze({
  kind: 'postgres', name: 'Remembered PG', host: 'pg.example', port: 5432,
  database: 'postgres', username: 'reader', sslMode: 'verify-full',
})
const dpapiCapability = resolveCredentialCapability()

async function fixture(t, { credentialVault = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dbw-cred-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dataDirectory = join(root, 'profile', 'plugin-data')
  const wsA = { id: 'ws-a', title: 'A', path: join(root, 'ws-a') }
  const wsB = { id: 'ws-b', title: 'B', path: join(root, 'ws-b') }
  await mkdir(wsA.path, { recursive: true })
  await mkdir(wsB.path, { recursive: true })
  const workspaces = new Map([[wsA.id, wsA], [wsB.id, wsB]])
  const registry = { get: async (id) => workspaces.get(id) || null }
  const operations = []
  const nativeOptions = []
  const services = []
  const make = (overrides = {}) => {
    const service = createWorkbenchService({
      workspaceRegistry: registry,
      dataDirectory,
      runOperation: async (operation) => {
        operations.push(JSON.parse(JSON.stringify(operation)))
        return operation.kind === 'test'
          ? { ok: true, serverVersion: 'Synthetic 1', durationMs: 1 }
          : { rows: [], columns: [] }
      },
      runNativeTransfer: async (options) => { nativeOptions.push(JSON.parse(JSON.stringify(options))); return { ok: true, status: 'ok' } },
      ...(credentialVault ? { credentialVault } : {}),
      ...overrides,
    })
    services.push(service)
    return service
  }
  t.after(async () => { for (const service of services) await service.dispose().catch(() => {}) })
  return { root, dataDirectory, wsA, wsB, make, operations, nativeOptions, connectionsFile: join(dataDirectory, 'connections.json') }
}

function spyVault(dataDirectory) {
  const real = createCredentialVault(dataDirectory)
  const counts = { seal: 0, open: 0 }
  return {
    counts,
    capability: real.capability,
    available: real.available,
    seal: async (input) => { counts.seal++; return real.seal(input) },
    open: async (input) => { counts.open++; return real.open(input) },
  }
}

function fakeEnvelope(dataDirectory, { workspaceId, connectionId, record, password }) {
  return {
    version: 1,
    scheme: 'windows-dpapi-currentuser',
    workspaceId,
    connectionId,
    fingerprint: credentialFingerprint(dataDirectory, { workspaceId, connectionId, record }),
    sealed: Buffer.from('isolated-test-seal:' + password, 'utf8').toString('base64'),
  }
}

async function waitFor(predicate, label) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('Timed out waiting for ' + label)
}

test('Windows PowerShell path uses only an absolute trusted SystemRoot and no PATH lookup', () => {
  assert.equal(windowsPowershellPath({ SystemRoot: 'D:\\WinNT' }), 'D:\\WinNT\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  assert.equal(windowsPowershellPath({ SystemRoot: 'relative\\Windows' }), 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  assert.equal(windowsPowershellPath({}), 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
})

test('credential envelope normalization isolates malformed entries without throwing', () => {
  const invalid = normalizeCredentialEnvelope({ sealed: 'not-valid-structure' }, { workspaceId: 'ws', connectionId: 'id' })
  assert.equal(invalid.invalid, true)
  const preference = normalizeCredentialEnvelope({ version: 1, scheme: 'windows-dpapi-currentuser', workspaceId: 'ws', connectionId: 'id' }, { workspaceId: 'ws', connectionId: 'id' })
  assert.equal(preference.invalid, undefined)
  assert.equal(preference.sealed, undefined)
  assert.equal(normalizeCredentialEnvelope(undefined), undefined)
})

test('Windows DPAPI vault seals Unicode, binds profile/workspace/connection/scope and rejects tampering', { skip: dpapiCapability !== CREDENTIAL_STORAGE_DPAPI }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dbw-vault-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dirA = join(root, 'profile-a', 'plugin-data')
  const dirB = join(root, 'profile-b', 'plugin-data')
  const vault = createCredentialVault(dirA)
  assert.equal(vault.capability, CREDENTIAL_STORAGE_DPAPI)
  const secret = 'päss-密碼-🔐-Trailing  '
  const record = { ...MYSQL }
  const input = { workspaceId: 'ws-a', connectionId: '11111111-1111-4111-8111-111111111111', record, password: secret }
  const sealed = await vault.seal(input)
  assert.equal(sealed.scheme, 'windows-dpapi-currentuser')
  assert.equal(JSON.stringify(sealed).includes(secret), false)
  assert.equal(JSON.stringify(sealed).includes(Buffer.from(secret, 'utf8').toString('base64')), false)
  assert.equal(await vault.open({ ...input, envelope: sealed }), secret)
  for (const altered of [
    { ...input, workspaceId: 'ws-b' },
    { ...input, connectionId: '22222222-2222-4222-8222-222222222222' },
    { ...input, record: { ...record, port: 3307 } },
    { ...input, record: { ...record, database: 'other' } },
  ]) {
    const changedProfile = altered.record.database === 'other' ? createCredentialVault(dirB) : vault
    if (altered.record.database === 'other') {
      // Profile binding differs even under the same non-secret connection metadata.
      await assert.rejects(() => changedProfile.open(altered), (error) => error.code === 'CREDENTIAL_UNREADABLE')
      continue
    }
    await assert.rejects(() => vault.open(altered), (error) => error.code === 'CREDENTIAL_UNREADABLE')
  }
  const tampered = { ...sealed, sealed: (sealed.sealed[0] === 'A' ? 'B' : 'A') + sealed.sealed.slice(1) }
  await assert.rejects(() => vault.open({ ...input, envelope: tampered }), (error) => error.code === 'CREDENTIAL_UNREADABLE' && !error.message.includes(secret))
})

test('unsupported platforms have no plaintext fallback and report only an explicit capability', async (t) => {
  const vault = createCredentialVault(join(tmpdir(), 'not-used-profile'), {
    platform: 'linux',
    runDpapi: async () => { throw new Error('must not run') },
  })
  assert.equal(vault.capability, CREDENTIAL_STORAGE_UNAVAILABLE)
  assert.equal(vault.available, false)
  await assert.rejects(() => vault.seal({ workspaceId: 'ws', connectionId: 'id', record: MYSQL, password: 'x' }), (error) => error.code === 'CREDENTIAL_STORAGE_UNAVAILABLE')
  const { wsA, make, connectionsFile, operations } = await fixture(t, { credentialVault: vault })
  const service = make()
  await assert.rejects(() => service.save(wsA.id, null, MYSQL, { password: 'session-only', remember: true }), (error) => error.code === 'CREDENTIAL_STORAGE_UNAVAILABLE')
  assert.equal(existsSync(connectionsFile), false)
  const saved = await service.save(wsA.id, null, MYSQL, { password: 'session-only' })
  assert.equal(saved.hasPassword, true)
  assert.equal(saved.remembered, false)
  assert.equal(saved.credentialStorage, 'unavailable')
  await service.query(wsA.id, saved.id, { sql: 'SELECT 1' })
  assert.equal(operations.at(-1).secrets.password, 'session-only')
  await service.dispose()
  const reopened = make()
  const restarted = await reopened.list(wsA.id)
  assert.equal(restarted.credentialStorage, 'unavailable')
  assert.equal(restarted.connections[0].hasPassword, false)
  assert.equal(restarted.connections[0].remembered, false)
  await reopened.query(wsA.id, saved.id, { sql: 'SELECT 1' })
  assert.equal(operations.at(-1).secrets.password, '')
})

test('remembered DPAPI passwords survive restart, auto-decrypt only on use, and never expose secret material', { skip: dpapiCapability !== CREDENTIAL_STORAGE_DPAPI }, async (t) => {
  const { wsA, wsB, make, operations, nativeOptions, connectionsFile } = await fixture(t)
  const firstVault = spyVault(join(connectionsFile, '..'))
  const first = make({ credentialVault: firstVault })
  const secret = 'remember-me-密碼-🔐'
  const saved = await first.save(wsA.id, null, MYSQL, { password: secret, remember: true })
  assert.equal(saved.hasPassword, true)
  assert.equal(saved.remembered, true)
  assert.equal(saved.rememberCredential, true)
  assert.equal(saved.credentialUnreadable, false)
  assert.equal(saved.credentialStorage, 'windows-dpapi')
  assert.equal(firstVault.counts.seal, 1)
  assert.equal(firstVault.counts.open, 0)
  assert.equal(JSON.stringify(saved).includes(secret), false)
  const listed = await first.list(wsA.id)
  assert.equal(listed.credentialStorage, 'windows-dpapi')
  assert.equal(JSON.stringify(listed).includes(secret), false)
  assert.equal(JSON.stringify(listed).includes('sealed'), false)
  const disk = await readFile(connectionsFile, 'utf8')
  const parsed = JSON.parse(disk)
  assert.equal(disk.includes(secret), false)
  assert.equal(disk.includes(Buffer.from(secret, 'utf8').toString('base64')), false)
  assert.equal(disk.toLowerCase().includes('password'), false)
  assert.deepEqual(Object.keys(parsed.connections[0]).sort(), ['createdAt', 'database', 'host', 'id', 'kind', 'name', 'port', 'sslMode', 'updatedAt', 'username', 'workspaceId'].sort())
  assert.equal(parsed.encryptedCredentials[saved.id].scheme, 'windows-dpapi-currentuser')
  assert.equal(parsed.encryptedCredentials[saved.id].sealed.length > 100, true)
  const sealedBeforeRename = parsed.encryptedCredentials[saved.id].sealed
  await first.query(wsA.id, saved.id, { sql: 'SELECT 1' })
  assert.equal(operations.at(-1).secrets.password, secret)
  assert.equal(Object.hasOwn(operations.at(-1).target, 'password'), false)
  assert.equal(firstVault.counts.open, 0, 'a freshly saved password is already in the session cache')
  await first.query(wsA.id, saved.id, { sql: 'SELECT 1' })
  assert.equal(firstVault.counts.open, 0, 'decrypted secret is cached')
  await assert.rejects(() => first.query(wsB.id, saved.id, { sql: 'SELECT 1' }), (error) => error.code === 'CONNECTION_NOT_FOUND')
  await first.dispose()

  // A brand-new Host/service process has no session cache.
  const secondVault = spyVault(join(connectionsFile, '..'))
  const second = make({ credentialVault: secondVault })
  const restartedList = await second.list(wsA.id)
  assert.equal(restartedList.connections[0].remembered, true)
  assert.equal(restartedList.connections[0].hasPassword, false)
  assert.equal(secondVault.counts.open, 0, 'listing only inspects envelope metadata')
  // Display name and database changes keep the exact ciphertext and do not decrypt.
  const renamed = await second.save(wsA.id, saved.id, { ...MYSQL, name: 'Renamed', database: 'analytics' }, undefined)
  assert.equal(renamed.remembered, true)
  assert.equal(secondVault.counts.open, 0)
  assert.equal(secondVault.counts.seal, 0)
  assert.equal(JSON.parse(await readFile(connectionsFile, 'utf8')).encryptedCredentials[saved.id].sealed, sealedBeforeRename)
  await second.query(wsA.id, saved.id, { sql: 'SELECT 1' })
  assert.equal(secondVault.counts.open, 1)
  assert.equal(operations.at(-1).secrets.password, secret)
  // Native transfer uses the same resolved session password.
  await second.nativeTransfer(wsA.id, saved.id, { operation: 'export', outputPath: 'dump.sql' })
  assert.equal(nativeOptions.at(-1).connection.password, secret)
  assert.equal(secondVault.counts.open, 1)
  // Rotation with an old caller that omits `remember` preserves the preference.
  const rotated = await second.save(wsA.id, saved.id, { ...MYSQL, name: 'Renamed', database: 'analytics' }, { password: 'rotated-password' })
  assert.equal(rotated.remembered, true)
  assert.equal(secondVault.counts.seal, 1)
  assert.equal(secondVault.counts.open, 1)
  await second.query(wsA.id, saved.id, { sql: 'SELECT 1' })
  assert.equal(operations.at(-1).secrets.password, 'rotated-password')
  assert.equal(JSON.parse(await readFile(connectionsFile, 'utf8')).encryptedCredentials[saved.id].sealed === sealedBeforeRename, false)

  // Unchecking persistence keeps this session until restart, then drops it.
  const unremembered = await second.save(wsA.id, saved.id, { ...MYSQL, name: 'Renamed', database: 'analytics' }, { remember: false })
  assert.equal(unremembered.remembered, false)
  assert.equal(unremembered.rememberCredential, false)
  assert.equal(unremembered.hasPassword, true)
  assert.equal(unremembered.credentialUnreadable, false)
  const afterUncheck = JSON.parse(await readFile(connectionsFile, 'utf8'))
  assert.equal(Object.hasOwn(afterUncheck.encryptedCredentials || {}, saved.id), false)
  await second.query(wsA.id, saved.id, { sql: 'SELECT 1' })
  assert.equal(operations.at(-1).secrets.password, 'rotated-password')
  await second.dispose()
  const thirdVault = spyVault(join(connectionsFile, '..'))
  const third = make({ credentialVault: thirdVault })
  const afterRestart = await third.list(wsA.id)
  assert.equal(afterRestart.connections[0].hasPassword, false)
  assert.equal(afterRestart.connections[0].remembered, false)
  assert.equal(afterRestart.connections[0].rememberCredential, false)
  await third.query(wsA.id, saved.id, { sql: 'SELECT 1' })
  assert.equal(operations.at(-1).secrets.password, '')
})

test('session-only memory password can be remembered on edit, cleared atomically, and cleared across restart', { skip: dpapiCapability !== CREDENTIAL_STORAGE_DPAPI }, async (t) => {
  const { wsA, make, operations, connectionsFile } = await fixture(t)
  const vault = spyVault(join(connectionsFile, '..'))
  const service = make({ credentialVault: vault })
  const saved = await service.save(wsA.id, null, PG, { password: 'memory-value' })
  assert.equal(saved.remembered, false)
  assert.equal(saved.rememberCredential, false)
  assert.equal(saved.hasPassword, true)
  assert.equal(vault.counts.seal, 0)
  const remembered = await service.save(wsA.id, saved.id, PG, { remember: true })
  assert.equal(remembered.remembered, true)
  assert.equal(remembered.rememberCredential, true)
  assert.equal(remembered.hasPassword, true)
  assert.equal(vault.counts.seal, 1)
  assert.equal(vault.counts.open, 0)
  await service.query(wsA.id, saved.id, { sql: 'SELECT 1' })
  assert.equal(operations.at(-1).secrets.password, 'memory-value')
  const hashBeforeClear = createHash('sha256').update(await readFile(connectionsFile)).digest('hex')
  await service.dispose()
  const reopenedVault = spyVault(join(connectionsFile, '..'))
  const reopened = make({ credentialVault: reopenedVault })
  const listed = await reopened.list(wsA.id)
  assert.equal(listed.connections[0].remembered, true)
  assert.equal(reopenedVault.counts.open, 0)
  const cleared = await reopened.save(wsA.id, saved.id, PG, { clearPassword: true })
  assert.equal(cleared.hasPassword, false)
  assert.equal(cleared.remembered, false)
  assert.equal(cleared.rememberCredential, false)
  assert.equal(cleared.credentialUnreadable, false)
  assert.equal(reopenedVault.counts.open, 0, 'explicit clear needs no old plaintext')
  assert.notEqual(hashBeforeClear, createHash('sha256').update(await readFile(connectionsFile)).digest('hex'))
  const afterClear = JSON.parse(await readFile(connectionsFile, 'utf8'))
  assert.equal(afterClear.encryptedCredentials, undefined)
  await reopened.query(wsA.id, saved.id, { sql: 'SELECT 1' })
  assert.equal(operations.at(-1).secrets.password, '')
  await reopened.dispose()
  const restarted = make({ credentialVault: spyVault(join(connectionsFile, '..')) })
  const final = await restarted.list(wsA.id)
  assert.equal(final.connections[0].hasPassword, false)
  assert.equal(final.connections[0].remembered, false)
  await restarted.query(wsA.id, saved.id, { sql: 'SELECT 1' })
  assert.equal(operations.at(-1).secrets.password, '')
})

test('target identity changes never reuse old password or ciphertext; name/database changes keep them', { skip: dpapiCapability !== CREDENTIAL_STORAGE_DPAPI }, async (t) => {
  const { wsA, make, operations, connectionsFile } = await fixture(t)
  const service = make()
  const saved = await service.save(wsA.id, null, MYSQL, { password: 'old-target-password', remember: true })
  for (const change of [{ host: 'other.example' }, { port: 3307 }, { username: 'other' }, { sslMode: 'verify-full' }]) {
    const changed = await service.save(wsA.id, saved.id, { ...MYSQL, ...change }, undefined)
    assert.equal(changed.hasPassword, false, JSON.stringify(change))
    assert.equal(changed.remembered, false)
    assert.equal(changed.rememberCredential, true, 'omitted remember preserves preference')
    assert.equal(changed.credentialUnreadable, false)
    await service.query(wsA.id, saved.id, { sql: 'SELECT 1' })
    assert.equal(operations.at(-1).secrets.password, '')
    assert.equal(Object.hasOwn(operations.at(-1).target, 'password'), false)
    const disk = JSON.parse(await readFile(connectionsFile, 'utf8'))
    assert.equal(disk.encryptedCredentials[saved.id].sealed, undefined, 'old ciphertext is removed with target change')
    // A later new password still follows the preserved preference.
    const nextPassword = 'new-' + JSON.stringify(change)
    const resealed = await service.save(wsA.id, saved.id, { ...MYSQL, ...change }, { password: nextPassword })
    assert.equal(resealed.remembered, true)
    await service.query(wsA.id, saved.id, { sql: 'SELECT 1' })
    assert.equal(operations.at(-1).secrets.password, nextPassword)
    // Restore target scope and OLD ciphertext must not have survived; enter its own new value.
    const restored = await service.save(wsA.id, saved.id, MYSQL, { password: 'old-target-password', remember: true })
    assert.equal(restored.remembered, true)
  }
  const renamed = await service.save(wsA.id, saved.id, { ...MYSQL, name: 'Display only', database: 'other-db' }, undefined)
  assert.equal(renamed.hasPassword, true, 'the restored session password remains in memory')
  assert.equal(renamed.remembered, true)
  await service.query(wsA.id, saved.id, { sql: 'SELECT 1' })
  assert.equal(operations.at(-1).secrets.password, 'old-target-password')
})

test('test connection never persists preference/ciphertext/password and existing invalid remember is rejected', { skip: dpapiCapability !== CREDENTIAL_STORAGE_DPAPI }, async (t) => {
  const { wsA, make, operations, connectionsFile } = await fixture(t)
  const service = make()
  const tested = await service.test(wsA.id, null, MYSQL, { password: 'test-only', remember: true })
  assert.equal(tested.ok, true)
  assert.equal(operations.at(-1).secrets.password, 'test-only')
  assert.equal(existsSync(connectionsFile), false)
  await assert.rejects(() => service.save(wsA.id, null, MYSQL, { password: 'x', remember: 'yes' }), (error) => error.code === 'VALIDATION')
  const saved = await service.save(wsA.id, null, MYSQL, { password: 'persisted', remember: true })
  const before = await readFile(connectionsFile, 'utf8')
  await service.test(wsA.id, saved.id, MYSQL, { password: 'replacement-not-saved', remember: true })
  assert.equal(operations.at(-1).secrets.password, 'replacement-not-saved')
  assert.equal(await readFile(connectionsFile, 'utf8'), before)
  await service.test(wsA.id, saved.id, MYSQL, undefined)
  assert.equal(operations.at(-1).secrets.password, 'persisted')
  assert.equal(await readFile(connectionsFile, 'utf8'), before)
})

test('damaged ciphertext is isolated, can be overwritten or cleared, and other connections still load', { skip: dpapiCapability !== CREDENTIAL_STORAGE_DPAPI }, async (t) => {
  const { wsA, make, operations, connectionsFile } = await fixture(t)
  const first = make()
  const damaged = await first.save(wsA.id, null, { ...MYSQL, name: 'Damaged' }, { password: 'lost-secret', remember: true })
  const healthy = await first.save(wsA.id, null, { ...PG, name: 'Healthy' }, { password: 'healthy-secret', remember: true })
  await first.dispose()
  const parsed = JSON.parse(await readFile(connectionsFile, 'utf8'))
  parsed.encryptedCredentials[damaged.id].sealed = (parsed.encryptedCredentials[damaged.id].sealed[0] === 'A' ? 'B' : 'A') + parsed.encryptedCredentials[damaged.id].sealed.slice(1)
  await writeFile(connectionsFile, JSON.stringify(parsed, null, 2) + '\n', 'utf8')
  const secondVault = spyVault(join(connectionsFile, '..'))
  const second = make({ credentialVault: secondVault })
  const initial = await second.list(wsA.id)
  assert.equal(initial.connections.length, 2)
  assert.equal(initial.connections.find((entry) => entry.id === damaged.id).remembered, true)
  assert.equal(secondVault.counts.open, 0)
  await assert.rejects(() => second.query(wsA.id, damaged.id, { sql: 'SELECT 1' }), (error) => error.code === 'CREDENTIAL_UNREADABLE' && !error.message.includes('lost-secret'))
  const afterFailure = await second.list(wsA.id)
  const damagedRow = afterFailure.connections.find((entry) => entry.id === damaged.id)
  assert.equal(damagedRow.remembered, false)
  assert.equal(damagedRow.credentialUnreadable, true)
  assert.equal(damagedRow.hasPassword, false)
  const healthyRow = afterFailure.connections.find((entry) => entry.id === healthy.id)
  assert.equal(healthyRow.remembered, true)
  await second.query(wsA.id, healthy.id, { sql: 'SELECT 1' })
  assert.equal(operations.at(-1).secrets.password, 'healthy-secret')
  const recovered = await second.save(wsA.id, damaged.id, { ...MYSQL, name: 'Damaged' }, { password: 'recovered-secret', remember: true })
  assert.equal(recovered.remembered, true)
  assert.equal(recovered.credentialUnreadable, false)
  await second.query(wsA.id, damaged.id, { sql: 'SELECT 1' })
  assert.equal(operations.at(-1).secrets.password, 'recovered-secret')
  // Structurally malformed entries are marked unreadable but never lock the list.
  await second.dispose()
  const thirdFile = JSON.parse(await readFile(connectionsFile, 'utf8'))
  thirdFile.encryptedCredentials[damaged.id] = 'corrupt-envelope'
  await writeFile(connectionsFile, JSON.stringify(thirdFile), 'utf8')
  const third = make()
  const thirdList = await third.list(wsA.id)
  assert.equal(thirdList.connections.length, 2)
  assert.equal(thirdList.connections.find((entry) => entry.id === damaged.id).credentialUnreadable, true)
  const cleared = await third.save(wsA.id, damaged.id, { ...MYSQL, name: 'Damaged' }, { clearPassword: true })
  assert.equal(cleared.credentialUnreadable, false)
  assert.equal(cleared.remembered, false)
  const removed = await third.remove(wsA.id, healthy.id)
  assert.equal(removed.id, healthy.id)
  const finalParsed = JSON.parse(await readFile(connectionsFile, 'utf8'))
  assert.equal(finalParsed.connections.length, 1)
  assert.equal(Object.hasOwn(finalParsed.encryptedCredentials || {}, healthy.id), false)
  assert.equal(Object.hasOwn(finalParsed.credentials || {}, healthy.id), false)
})

test('deleting a connection atomically removes its remembered ciphertext and session cache', { skip: dpapiCapability !== CREDENTIAL_STORAGE_DPAPI }, async (t) => {
  const { wsA, make, connectionsFile } = await fixture(t)
  const service = make()
  const keep = await service.save(wsA.id, null, { ...PG, name: 'Keep' }, { password: 'keep-secret', remember: true })
  const remove = await service.save(wsA.id, null, { ...MYSQL, name: 'Remove' }, { password: 'remove-secret', remember: true })
  assert.equal(Object.keys(JSON.parse(await readFile(connectionsFile, 'utf8')).encryptedCredentials).length, 2)
  await service.remove(wsA.id, remove.id)
  const parsed = JSON.parse(await readFile(connectionsFile, 'utf8'))
  assert.equal(parsed.connections.length, 1)
  assert.equal(Object.hasOwn(parsed.encryptedCredentials, remove.id), false)
  assert.ok(Object.hasOwn(parsed.encryptedCredentials, keep.id))
  assert.equal(service.debugState().secretCount, 1)
  await assert.rejects(() => service.query(wsA.id, remove.id, { sql: 'SELECT 1' }), (error) => error.code === 'CONNECTION_NOT_FOUND')
})

test('late decrypt cannot overwrite a newer rotation, clear, delete or disposal', async (t) => {
  const { dataDirectory, wsA, make, operations, connectionsFile } = await fixture(t)
  const pendingOpens = []
  const vault = {
    capability: 'windows-dpapi',
    available: true,
    async seal({ workspaceId, connectionId, record, password }) {
      return fakeEnvelope(dataDirectory, { workspaceId, connectionId, record, password })
    },
    open({ envelope }) {
      return new Promise((resolve) => pendingOpens.push({ envelope, release: (plain) => resolve(plain) }))
    },
  }
  const first = make({ credentialVault: vault })
  const saved = await first.save(wsA.id, null, MYSQL, { password: 'old-password', remember: true })
  await first.dispose()
  const service = make({ credentialVault: vault })
  const queryA = service.query(wsA.id, saved.id, { sql: 'SELECT rotation' })
  await waitFor(() => pendingOpens.length === 1, 'old decrypt')
  const rotated = await service.save(wsA.id, saved.id, MYSQL, { password: 'new-password', remember: true })
  assert.equal(rotated.remembered, true)
  pendingOpens.shift().release('old-password')
  await queryA
  assert.equal(operations.at(-1).secrets.password, '', 'stale read must not pick the new session secret')
  await service.query(wsA.id, saved.id, { sql: 'SELECT cache' })
  assert.equal(operations.at(-1).secrets.password, 'new-password')
  assert.equal(pendingOpens.length, 0, 'rotated session cache is used')
  await service.dispose()

  // Clear while the old ciphertext decrypt is still pending.
  const clears = make({ credentialVault: vault })
  const queryB = clears.query(wsA.id, saved.id, { sql: 'SELECT old' })
  await waitFor(() => pendingOpens.length === 1, 'pre-clear decrypt')
  await clears.save(wsA.id, saved.id, MYSQL, { clearPassword: true })
  pendingOpens.shift().release('old-password')
  await queryB
  assert.equal(operations.at(-1).secrets.password, '')
  await clears.query(wsA.id, saved.id, { sql: 'SELECT cleared' })
  assert.equal(operations.at(-1).secrets.password, '')
  assert.equal(JSON.parse(await readFile(connectionsFile, 'utf8')).encryptedCredentials, undefined)
  // Delete with a pre-existing ciphertext and pending decrypt.
  await clears.save(wsA.id, saved.id, MYSQL, { password: 'to-delete', remember: true })
  await clears.dispose()
  const deletes = make({ credentialVault: vault })
  const queryC = deletes.query(wsA.id, saved.id, { sql: 'SELECT deleted' })
  await waitFor(() => pendingOpens.length === 1, 'pre-delete decrypt')
  await deletes.remove(wsA.id, saved.id)
  pendingOpens.shift().release('to-delete')
  await queryC
  assert.equal(operations.at(-1).secrets.password, '')
  assert.equal(deletes.debugState().secretCount, 0)
  await assert.rejects(() => deletes.query(wsA.id, saved.id, { sql: 'SELECT after delete' }), (error) => error.code === 'CONNECTION_NOT_FOUND')
  // Disposal rejects late cache backfill and retains no plaintext.
  const another = await deletes.save(wsA.id, null, MYSQL, { password: 'dispose-secret', remember: true })
  await deletes.dispose()
  const disposingService = make({ credentialVault: vault })
  const pending = disposingService.query(wsA.id, another.id, { sql: 'SELECT pending' })
  await waitFor(() => pendingOpens.length === 1, 'disposal decrypt')
  const disposing = disposingService.dispose()
  pendingOpens.shift().release('dispose-secret')
  await disposing
  await assert.rejects(() => pending, (error) => error.code === 'WORKBENCH_DISPOSED' || error.code === 'OPERATION_ABORTED')
  assert.equal(disposingService.debugState().secretCount, 0)
})

test('HTTP route reports only boolean credential state and safe localized error codes', { skip: dpapiCapability !== CREDENTIAL_STORAGE_DPAPI }, async (t) => {
  const { wsA, make } = await fixture(t)
  const service = make()
  const request = (body) => handleApiRequest(new Request('http://127.0.0.1/api/dbWorkbench', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), service)
  const secret = 'http-never-echo-密碼'
  const savedResponse = await request({ action: 'save', workspaceId: wsA.id, connection: MYSQL, credentials: { password: secret, remember: true } })
  const savedText = await savedResponse.text()
  assert.equal(savedResponse.status, 200)
  assert.equal(savedText.includes(secret), false)
  assert.equal(savedText.includes('sealed'), false)
  const saved = JSON.parse(savedText).data
  assert.equal(saved.remembered, true)
  assert.equal(saved.rememberCredential, true)
  assert.equal(saved.hasPassword, true)
  assert.equal(saved.credentialStorage, 'windows-dpapi')
  const listResponse = await request({ action: 'list', workspaceId: wsA.id })
  const listText = await listResponse.text()
  assert.equal(listText.includes(secret), false)
  assert.equal(JSON.parse(listText).data.credentialStorage, 'windows-dpapi')
  const bad = await request({ action: 'save', workspaceId: wsA.id, connection: MYSQL, credentials: { remember: 'yes' } })
  assert.equal(bad.status, 400)
  assert.equal((await bad.json()).error.code, 'VALIDATION')
})

test('sealing failure saves nothing, returns a safe storage error, and PostgreSQL missing SASL password maps to auth failure', async (t) => {
  const { wsA, make, connectionsFile } = await fixture(t)
  const secret = 'never-leak-this-password'
  const failingVault = {
    capability: 'windows-dpapi',
    available: true,
    async seal() { throw new Error('helper failed while sealing ' + secret) },
    async open() { throw new Error('helper failed while opening ' + secret) },
  }
  const service = make({ credentialVault: failingVault })
  await assert.rejects(
    () => service.save(wsA.id, null, MYSQL, { password: secret, remember: true }),
    (error) => error.code === 'CREDENTIAL_STORAGE_ERROR' && !error.message.includes(secret),
  )
  assert.equal(existsSync(connectionsFile), false)
  assert.equal(service.debugState().secretCount, 0)
  const sasl = normalizeError(new Error('SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a non-empty string'), { driver: 'postgres', secrets: { password: '' } })
  assert.equal(sasl.code, 'DB_AUTH_FAILED')
  assert.equal(sasl.status, 401)
  assert.equal(sasl.message.includes('SCRAM'), false)
  assert.equal(normalizeError(new Error('SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a non-empty string'), { driver: 'mysql' }).code, 'DATABASE_ERROR')
})
