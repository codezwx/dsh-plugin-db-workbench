import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { handleApiRequest, validateRequest } from '../lib/api.js'
import { normalizeConnectionInput, normalizeStoredConnection, publicConnection } from '../lib/connections.js'
import { normalizeError } from '../lib/executor.js'
import {
  columnMetadataFromRows as mysqlColumnMetadata,
  configFor as mysqlConfigFor,
  databaseNamesFromShow,
  objectListingFromRows as mysqlObjectListing,
} from '../lib/mysql-driver.js'
import {
  clientFor as postgresClientFor,
  columnMetadataFromRows as pgColumnMetadata,
  databaseListingFromRows as pgDatabaseListing,
  objectListingFromRows as pgObjectListing,
  schemaListingFromRows as pgSchemaListing,
  searchPathStatement,
} from '../lib/postgres-driver.js'
import { checkSql } from '../lib/sql-policy.js'
import { createWorkbenchService } from '../lib/service.js'
import { createSqliteFixture, makeTemp, makeWorkspace, registryFor } from './helpers.js'

const MYSQL_DRAFT = { kind: 'mysql', name: 'MySQL', host: 'mysql.example', port: 3306, username: 'reader', sslMode: 'verify-full' }
const PG_DRAFT = { kind: 'postgres', name: 'PostgreSQL', host: 'pg.example', port: 5432, username: 'reader', sslMode: 'verify-full' }

async function setup(t, runner) {
  const root = await makeTemp(t)
  const wsA = await makeWorkspace(t, root, 'workspace-a')
  const wsB = await makeWorkspace(t, root, 'workspace-b')
  const operations = []
  const runOperation = runner ?? ((operation) => {
    operations.push(JSON.parse(JSON.stringify(operation)))
    return Promise.resolve({ stub: true, kind: operation.kind })
  })
  const dataDirectory = join(root, 'plugin-data')
  const service = createWorkbenchService({
    workspaceRegistry: registryFor([wsA, wsB]),
    dataDirectory,
    runOperation,
  })
  t.after(async () => { await service.dispose() })
  return { root, wsA, wsB, operations, service, dataDirectory }
}

function optionsWithoutTimeout(operation) {
  const { timeoutMs, ...rest } = operation.options
  assert.equal(typeof timeoutMs, 'number')
  return rest
}

test('connections v0.2: MySQL database is optional and omitted, PostgreSQL guide defaults to postgres, v0.1 stored records still load', () => {
  const mysql = { kind: 'mysql', name: 'No default DB', host: 'mysql.example', username: 'reader' }
  for (const database of [undefined, null, '', '   ', '\t']) {
    const input = database === undefined ? mysql : { ...mysql, database }
    const normalized = normalizeConnectionInput(input)
    assert.equal(Object.hasOwn(normalized, 'database'), false, `database ${JSON.stringify(database)} must be omitted`)
    assert.deepEqual(Object.keys(normalized).sort(), ['host', 'kind', 'name', 'port', 'sslMode', 'username'])
  }
  assert.equal(normalizeConnectionInput({ ...mysql, database: '  analytics  ' }).database, 'analytics')
  assert.equal(Object.hasOwn(normalizeConnectionInput({ ...mysql, database: null }), 'database'), false)
  assert.throws(() => normalizeConnectionInput({ ...mysql, database: 42 }), /database must be a string/)
  assert.throws(() => normalizeConnectionInput({ ...mysql, database: 'x'.repeat(129) }), /database is invalid/)

  const pg = { kind: 'postgres', name: 'Guide DB', host: 'pg.example', username: 'reader' }
  for (const database of [undefined, null, '', '   ']) {
    const input = database === undefined ? pg : { ...pg, database }
    assert.equal(normalizeConnectionInput(input).database, 'postgres')
  }
  assert.equal(normalizeConnectionInput({ ...pg, database: '  maintenance  ' }).database, 'maintenance')
  assert.throws(() => normalizeConnectionInput({ ...pg, database: 42 }), /database must be a string/)

  const audit = { id: '11111111-1111-4111-8111-111111111111', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
  const noDb = normalizeConnectionInput(mysql)
  const publicMysql = publicConnection({ ...audit, ...noDb }, true)
  assert.equal(Object.hasOwn(publicMysql, 'database'), false)
  assert.equal(publicMysql.hasPassword, true)
  assert.equal(publicMysql.host, 'mysql.example')
  const publicPg = publicConnection({ ...audit, ...normalizeConnectionInput(pg) }, false)
  assert.equal(publicPg.database, 'postgres')
  assert.equal(publicPg.hasPassword, false)

  // v0.1 stored records always carried a database string for network kinds.
  const baseStored = { workspaceId: 'ws-a', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
  const legacyMysql = normalizeStoredConnection({
    ...baseStored, ...audit, id: '11111111-1111-4111-8111-111111111112',
    kind: 'mysql', name: 'Legacy MySQL', host: 'old-mysql.example', port: 3306, database: 'legacy_db', username: 'reader', sslMode: 'disable',
  })
  assert.equal(legacyMysql.database, 'legacy_db')
  assert.equal(legacyMysql.host, 'old-mysql.example')
  const legacyPg = normalizeStoredConnection({
    ...baseStored, ...audit, id: '11111111-1111-4111-8111-111111111113',
    kind: 'postgres', name: 'Legacy PG', host: 'old-pg.example', port: 5432, database: 'legacy_pg', username: 'reader', sslMode: 'verify-full',
  })
  assert.equal(legacyPg.database, 'legacy_pg')
  const storedMysqlNoDb = normalizeStoredConnection({
    ...baseStored, ...audit, id: '11111111-1111-4111-8111-111111111114',
    kind: 'mysql', name: 'New MySQL without database', host: 'new-mysql.example', port: 3306, username: 'reader', sslMode: 'verify-full',
  })
  assert.equal(Object.hasOwn(storedMysqlNoDb, 'database'), false)
  const storedPgDefault = normalizeStoredConnection({
    ...baseStored, ...audit, id: '11111111-1111-4111-8111-111111111115',
    kind: 'postgres', name: 'New PG without guide', host: 'new-pg.example', port: 5432, username: 'reader', sslMode: 'verify-full',
  })
  assert.equal(storedPgDefault.database, 'postgres')
})

test('credential scope ignores the database but still clears for host, port, username and TLS changes', async (t) => {
  const { wsA, wsB, operations, service, dataDirectory } = await setup(t)
  const saved = await service.save(wsA.id, null, MYSQL_DRAFT, { password: 's3cret-mysql' })
  assert.equal(saved.hasPassword, true)
  assert.equal(Object.hasOwn(saved, 'database'), false)
  const onDisk = JSON.parse(await readFile(join(dataDirectory, 'connections.json'), 'utf8'))
  const stored = onDisk.connections.find((entry) => entry.id === saved.id)
  assert.equal(Object.hasOwn(stored, 'database'), false)
  assert.ok(!JSON.stringify(onDisk).includes('s3cret-mysql'))
  assert.ok(!JSON.stringify(onDisk).toLowerCase().includes('password'))

  // Saving a different initial database keeps the in-memory password.
  const withDatabase = await service.save(wsA.id, saved.id, { ...MYSQL_DRAFT, database: 'analytics' }, undefined)
  assert.equal(withDatabase.database, 'analytics')
  assert.equal(withDatabase.hasPassword, true)
  await service.test(wsA.id, saved.id, { ...MYSQL_DRAFT, database: 'reporting' }, undefined)
  let last = operations.at(-1)
  assert.equal(last.target.database, 'reporting')
  assert.equal(last.secrets.password, 's3cret-mysql')

  // Removing the initial database again also keeps it; drafts can use another DB.
  const withoutDatabase = await service.save(wsA.id, saved.id, MYSQL_DRAFT, undefined)
  assert.equal(Object.hasOwn(withoutDatabase, 'database'), false)
  assert.equal(withoutDatabase.hasPassword, true)
  await service.test(wsA.id, saved.id, MYSQL_DRAFT, undefined)
  last = operations.at(-1)
  assert.equal(Object.hasOwn(last.target, 'database'), false, 'a MySQL test without a database must omit the target key')
  assert.equal(last.secrets.password, 's3cret-mysql')
  await service.test(wsA.id, saved.id, { ...MYSQL_DRAFT, database: 'other' }, undefined)
  last = operations.at(-1)
  assert.equal(last.target.database, 'other')
  assert.equal(last.secrets.password, 's3cret-mysql')

  // A host change clears it for saves and for test drafts.
  const hostChanged = await service.save(wsA.id, saved.id, { ...MYSQL_DRAFT, host: 'other.example', database: 'analytics' }, undefined)
  assert.equal(hostChanged.hasPassword, false)
  await service.test(wsA.id, saved.id, { ...MYSQL_DRAFT, host: 'other.example' }, undefined)
  assert.equal(operations.at(-1).secrets.password, '')

  await service.save(wsA.id, saved.id, { ...MYSQL_DRAFT, host: 'other.example' }, { password: 's3cret-two' })
  for (const [field, value] of [['port', 3307], ['username', 'someone-else'], ['sslMode', 'disable']]) {
    await service.test(wsA.id, saved.id, { ...MYSQL_DRAFT, host: 'other.example', [field]: value }, undefined)
    assert.equal(operations.at(-1).secrets.password, '', `changing ${field} must not reuse the password`)
  }
  await service.test(wsA.id, saved.id, { ...MYSQL_DRAFT, host: 'other.example', database: 'another' }, undefined)
  assert.equal(operations.at(-1).secrets.password, 's3cret-two', 'a same-scope draft must reuse the password')

  // A draft without a saved record never gets a stored password.
  await service.test(wsA.id, null, { ...MYSQL_DRAFT, host: 'other.example' }, undefined)
  assert.equal(operations.at(-1).secrets.password, '')

  // Explicit credentials and clearPassword semantics are unchanged.
  const cleared = await service.save(wsA.id, saved.id, { ...MYSQL_DRAFT, host: 'other.example', database: 'analytics' }, { clearPassword: true })
  assert.equal(cleared.hasPassword, false)
  await service.test(wsA.id, saved.id, { ...MYSQL_DRAFT, host: 'other.example' }, { password: 's3cret-three' })
  assert.equal(operations.at(-1).secrets.password, 's3cret-three')

  // PostgreSQL: the default guide database is "postgres"; changing it retains the password.
  const pgSaved = await service.save(wsA.id, null, PG_DRAFT, { password: 's3cret-pg' })
  assert.equal(pgSaved.database, 'postgres')
  assert.equal(pgSaved.hasPassword, true)
  await service.test(wsA.id, pgSaved.id, PG_DRAFT, undefined)
  last = operations.at(-1)
  assert.equal(last.target.database, 'postgres', 'a PostgreSQL test without a database uses the default guide DB')
  assert.equal(last.secrets.password, 's3cret-pg')
  const pgMoved = await service.save(wsA.id, pgSaved.id, { ...PG_DRAFT, database: 'maintenance' }, undefined)
  assert.equal(pgMoved.database, 'maintenance')
  assert.equal(pgMoved.hasPassword, true)
  await service.test(wsA.id, pgSaved.id, { ...PG_DRAFT, database: 'reporting' }, undefined)
  last = operations.at(-1)
  assert.equal(last.target.database, 'reporting')
  assert.equal(last.secrets.password, 's3cret-pg')
  assert.equal(Object.hasOwn(last.target, 'password'), false)

  // Another workspace can never reuse the password by presenting the same id.
  const before = operations.length
  await assert.rejects(
    () => service.test(wsB.id, pgSaved.id, { ...PG_DRAFT, database: 'reporting' }, { password: 'cross-workspace' }),
    (error) => error.code === 'CONNECTION_NOT_FOUND',
  )
  assert.equal(operations.length, before)
})

test('v0.1 stored connections load through the service and keep their stored databases for legacy operations', async (t) => {
  const root = await makeTemp(t)
  const wsA = await makeWorkspace(t, root, 'workspace-a')
  const wsB = await makeWorkspace(t, root, 'workspace-b')
  const dataDirectory = join(root, 'plugin-data')
  await mkdir(dataDirectory, { recursive: true })
  const idMysql = '22222222-2222-4222-8222-222222222221'
  const idPg = '22222222-2222-4222-8222-222222222222'
  const base = { workspaceId: wsA.id, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
  await writeFile(join(dataDirectory, 'connections.json'), JSON.stringify({
    version: 1,
    connections: [
      { ...base, id: idMysql, kind: 'mysql', name: 'Legacy MySQL', host: 'old-mysql.example', port: 3306, database: 'legacy_db', username: 'reader', sslMode: 'disable' },
      { ...base, id: idPg, kind: 'postgres', name: 'Legacy PG', host: 'old-pg.example', port: 5432, database: 'legacy_pg', username: 'reader', sslMode: 'verify-full' },
    ],
  }))
  const operations = []
  const service = createWorkbenchService({
    workspaceRegistry: registryFor([wsA, wsB]),
    dataDirectory,
    runOperation: (operation) => {
      operations.push(JSON.parse(JSON.stringify(operation)))
      return Promise.resolve({ stub: true, kind: operation.kind })
    },
  })
  t.after(async () => { await service.dispose() })

  const listed = await service.list(wsA.id)
  const mysql = listed.connections.find((entry) => entry.id === idMysql)
  const pg = listed.connections.find((entry) => entry.id === idPg)
  assert.equal(mysql.database, 'legacy_db')
  assert.equal(mysql.hasPassword, false)
  assert.equal(pg.database, 'legacy_pg')
  assert.equal((await service.list(wsB.id)).connections.length, 0)

  await service.tableData(wsA.id, idMysql, { schema: 'legacy_db', table: 'orders', limit: 5, offset: 0 })
  assert.equal(operations.at(-1).target.database, 'legacy_db')
  await service.tableData(wsA.id, idPg, { schema: 'public', table: 'orders', limit: 5, offset: 0 })
  assert.equal(operations.at(-1).target.database, 'legacy_pg')
  await service.query(wsA.id, idMysql, { sql: 'SELECT 1' })
  assert.equal(operations.at(-1).target.database, 'legacy_db')
  await service.query(wsA.id, idPg, { sql: 'SELECT 1' })
  assert.equal(operations.at(-1).target.database, 'legacy_pg')
  await service.databases(wsA.id, idMysql)
  assert.equal(operations.at(-1).kind, 'databases')
  assert.equal(Object.hasOwn(operations.at(-1).target, 'database'), false)
  await service.databases(wsA.id, idPg)
  assert.equal(operations.at(-1).kind, 'databases')
  assert.equal(operations.at(-1).target.database, 'legacy_pg')

  const count = operations.length
  await assert.rejects(() => service.databases(wsB.id, idMysql), (error) => error.code === 'CONNECTION_NOT_FOUND')
  await assert.rejects(() => service.tableData(wsB.id, idPg, { schema: 'public', table: 'orders' }), (error) => error.code === 'CONNECTION_NOT_FOUND')
  assert.equal(operations.length, count)
})

test('metadata operations are lazy, use the selected database, and keep secrets out of targets', async (t) => {
  const { wsA, wsB, operations, service } = await setup(t)
  const mysqlAny = await service.save(wsA.id, null, MYSQL_DRAFT, { password: 'secret-mysql' })
  const mysqlGone = await service.save(wsA.id, null, { ...MYSQL_DRAFT, name: 'MySQL gone initial', database: 'gone' }, { password: 'secret-gone' })
  const pgDefault = await service.save(wsA.id, null, PG_DRAFT, { password: 'secret-pg' })
  const pgGuide = await service.save(wsA.id, null, { ...PG_DRAFT, name: 'PG guide', database: 'maintenance' }, { password: 'secret-guide' })
  await mkdir(join(wsA.path, 'data'), { recursive: true })
  createSqliteFixture(join(wsA.path, 'data', 'v2.db'))
  const sqlite = await service.save(wsA.id, null, { kind: 'sqlite', name: 'SQLite', sqlitePath: 'data/v2.db' })

  const take = () => operations.at(-1)
  const rejectsWithoutRun = async (operation, check) => {
    const count = operations.length
    await assert.rejects(operation, check)
    assert.equal(operations.length, count, 'a rejected request must not spawn a worker operation')
  }
  const invalidOperation = (error) => error.code === 'INVALID_OPERATION' && error.status === 400
  const validation = (error) => error.code === 'VALIDATION' && error.status === 400
  const invalidIdentifier = (error) => error.code === 'INVALID_IDENTIFIER' && error.status === 400

  // --- databases: MySQL always connects with no default database ---
  let result = await service.databases(wsA.id, mysqlAny.id)
  let op = take()
  assert.equal(op.kind, 'databases')
  assert.equal(op.driver, 'mysql')
  assert.equal(op.target.database, undefined)
  assert.equal(Object.hasOwn(op.target, 'database'), false)
  assert.equal(op.secrets.password, 'secret-mysql')
  assert.equal(Object.hasOwn(op.target, 'password'), false)
  assert.equal(result.connectionId, mysqlAny.id)

  // Even a saved initial database that no longer exists must not be sent for listing.
  result = await service.databases(wsA.id, mysqlGone.id)
  op = take()
  assert.equal(Object.hasOwn(op.target, 'database'), false)
  assert.equal(op.secrets.password, 'secret-gone')
  assert.equal(result.connectionId, mysqlGone.id)

  result = await service.databases(wsA.id, pgDefault.id)
  op = take()
  assert.equal(op.driver, 'postgres')
  assert.equal(op.kind, 'databases')
  assert.equal(op.target.database, 'postgres')
  result = await service.databases(wsA.id, pgGuide.id)
  op = take()
  assert.equal(op.target.database, 'maintenance')
  await rejectsWithoutRun(() => service.databases(wsA.id, sqlite.id), invalidOperation)

  // --- schemas: PostgreSQL only ---
  result = await service.schemas(wsA.id, pgDefault.id, { database: 'reporting' })
  op = take()
  assert.equal(op.kind, 'schemas')
  assert.equal(op.driver, 'postgres')
  assert.equal(op.target.database, 'reporting')
  assert.deepEqual(optionsWithoutTimeout(op), {})
  assert.equal(op.secrets.password, 'secret-pg')
  assert.equal(result.connectionId, pgDefault.id)
  await rejectsWithoutRun(() => service.schemas(wsA.id, pgDefault.id, {}), validation)
  await rejectsWithoutRun(() => service.schemas(wsA.id, pgDefault.id, { database: 'bad\u0001name' }), validation)
  await rejectsWithoutRun(() => service.schemas(wsA.id, pgDefault.id, { database: 'x'.repeat(129) }), validation)
  await rejectsWithoutRun(() => service.schemas(wsA.id, mysqlAny.id, { database: 'analytics' }), invalidOperation)
  await rejectsWithoutRun(() => service.schemas(wsA.id, sqlite.id, { database: 'main' }), invalidOperation)

  // --- objects ---
  result = await service.objects(wsA.id, pgDefault.id, { database: 'sales', schema: 'Odd "Schema" name' })
  op = take()
  assert.equal(op.kind, 'objects')
  assert.equal(op.target.database, 'sales')
  assert.equal(op.options.schema, 'Odd "Schema" name')
  assert.deepEqual(optionsWithoutTimeout(op), { schema: 'Odd "Schema" name' })
  assert.equal(result.connectionId, pgDefault.id)

  result = await service.objects(wsA.id, mysqlAny.id, { database: 'shop' })
  op = take()
  assert.equal(op.kind, 'objects')
  assert.equal(op.target.database, 'shop')
  assert.deepEqual(optionsWithoutTimeout(op), {})
  result = await service.objects(wsA.id, mysqlAny.id, { database: 'shop', schema: 'shop' })
  op = take()
  assert.equal(op.target.database, 'shop')
  await rejectsWithoutRun(() => service.objects(wsA.id, mysqlAny.id, { database: 'shop', schema: 'other' }), invalidIdentifier)
  await rejectsWithoutRun(() => service.objects(wsA.id, pgDefault.id, { database: 'sales' }), validation)
  await rejectsWithoutRun(() => service.objects(wsA.id, pgDefault.id, { schema: 'public' }), validation)
  await rejectsWithoutRun(() => service.objects(wsA.id, sqlite.id, { database: 'main' }), invalidOperation)

  // --- columns ---
  result = await service.columns(wsA.id, pgGuide.id, { database: 'sales', schema: 'public', table: 'orders' })
  op = take()
  assert.equal(op.kind, 'columns')
  assert.equal(op.driver, 'postgres')
  assert.equal(op.target.database, 'sales')
  assert.deepEqual(optionsWithoutTimeout(op), { schema: 'public', table: 'orders' })
  assert.equal(result.connectionId, pgGuide.id)
  result = await service.columns(wsA.id, mysqlGone.id, { database: 'shop', schema: 'shop', table: 'orders' })
  op = take()
  assert.equal(op.kind, 'columns')
  assert.equal(op.driver, 'mysql')
  assert.equal(op.target.database, 'shop')
  assert.deepEqual(optionsWithoutTimeout(op), { table: 'orders' })
  await rejectsWithoutRun(() => service.columns(wsA.id, mysqlAny.id, { database: 'shop', schema: 'other', table: 'orders' }), invalidIdentifier)
  await rejectsWithoutRun(() => service.columns(wsA.id, pgDefault.id, { database: 'sales', schema: 'public' }), validation)
  await rejectsWithoutRun(() => service.columns(wsA.id, pgDefault.id, { database: 'sales', table: 'orders' }), validation)
  await rejectsWithoutRun(() => service.columns(wsA.id, sqlite.id, { database: 'main', schema: 'main', table: 'items' }), invalidOperation)

  // --- tableData: MySQL uses input.database ?? input.schema; PG falls back to record.database ---
  result = await service.tableData(wsA.id, mysqlGone.id, { schema: 'adhoc', table: 'orders', limit: 2, offset: 3 })
  op = take()
  assert.equal(op.kind, 'table-data')
  assert.equal(op.target.database, 'adhoc')
  assert.deepEqual(optionsWithoutTimeout(op), { schema: 'adhoc', table: 'orders', limit: 2, offset: 3 })
  result = await service.tableData(wsA.id, mysqlAny.id, { database: 'selected', schema: 'selected', table: 't' })
  op = take()
  assert.equal(op.target.database, 'selected')
  assert.deepEqual(optionsWithoutTimeout(op), { schema: 'selected', table: 't', limit: 50, offset: 0 })
  await rejectsWithoutRun(() => service.tableData(wsA.id, mysqlGone.id, { database: 'selected', schema: 'other', table: 't' }), invalidIdentifier)

  result = await service.tableData(wsA.id, pgGuide.id, { schema: 'public', table: 't' })
  op = take()
  assert.equal(op.kind, 'table-data')
  assert.equal(op.target.database, 'maintenance')
  assert.deepEqual(optionsWithoutTimeout(op), { schema: 'public', table: 't', limit: 50, offset: 0 })
  result = await service.tableData(wsA.id, pgGuide.id, { database: 'reporting', schema: 'public', table: 't', limit: 1, offset: 0 })
  op = take()
  assert.equal(op.target.database, 'reporting')
  result = await service.tableData(wsA.id, pgDefault.id, { schema: 'public', table: 't' })
  op = take()
  assert.equal(op.target.database, 'postgres')

  result = await service.tableData(wsA.id, sqlite.id, { database: 'main', schema: 'main', table: 'items', limit: 1, offset: 0 })
  op = take()
  assert.equal(op.driver, 'sqlite')
  assert.deepEqual(Object.keys(op.target), ['file'])
  await rejectsWithoutRun(() => service.tableData(wsA.id, sqlite.id, { database: 'temp', schema: 'main', table: 'items' }), invalidIdentifier)

  // --- query: MySQL can genuinely run with no default database; PG still uses the guide DB ---
  for (const sql of ['SHOW DATABASES', 'SELECT VERSION()', 'SELECT * FROM shop.orders']) {
    result = await service.query(wsA.id, mysqlAny.id, { sql })
    op = take()
    assert.equal(op.kind, 'query')
    assert.equal(Object.hasOwn(op.target, 'database'), false)
    assert.deepEqual(optionsWithoutTimeout(op), { sql, maxRows: 500 })
    assert.equal(op.secrets.password, 'secret-mysql')
  }
  result = await service.query(wsA.id, mysqlAny.id, { database: 'shop', sql: 'SELECT 1', maxRows: 10 })
  op = take()
  assert.equal(op.target.database, 'shop')
  assert.deepEqual(optionsWithoutTimeout(op), { sql: 'SELECT 1', maxRows: 10 })
  result = await service.query(wsA.id, mysqlGone.id, { sql: 'SELECT 1' })
  op = take()
  assert.equal(op.target.database, 'gone', 'query still uses the saved default database when one exists')
  result = await service.query(wsA.id, pgDefault.id, { sql: 'SELECT 1' })
  op = take()
  assert.equal(op.target.database, 'postgres')
  result = await service.query(wsA.id, pgGuide.id, { sql: 'SELECT 1', database: 'reporting' })
  op = take()
  assert.equal(op.target.database, 'reporting')
  assert.equal(Object.hasOwn(op.options, 'schema'), false)
  result = await service.query(wsA.id, pgGuide.id, { sql: 'SELECT 1', database: 'reporting', schema: 'Odd "Schema" name' })
  op = take()
  assert.equal(op.kind, 'query')
  assert.equal(op.driver, 'postgres')
  assert.equal(op.target.database, 'reporting')
  assert.deepEqual(optionsWithoutTimeout(op), { sql: 'SELECT 1', maxRows: 500, schema: 'Odd "Schema" name' })
  await rejectsWithoutRun(() => service.query(wsA.id, pgDefault.id, { sql: 'SELECT 1', schema: 'x'.repeat(129) }), validation)
  await rejectsWithoutRun(() => service.query(wsA.id, pgDefault.id, { sql: 'SELECT 1', schema: 'bad\u0001schema' }), validation)
  await rejectsWithoutRun(() => service.query(wsA.id, mysqlAny.id, { sql: 'SELECT 1', schema: 'shop' }), invalidOperation)
  await rejectsWithoutRun(() => service.query(wsA.id, sqlite.id, { sql: 'SELECT 1', schema: 'main' }), invalidOperation)
  result = await service.query(wsA.id, mysqlAny.id, { sql: 'DELETE FROM shop.orders' })
  op = take()
  assert.equal(op.kind, 'query')
  assert.equal(Object.hasOwn(op.target, 'database'), false)
  assert.deepEqual(optionsWithoutTimeout(op), { sql: 'DELETE FROM shop.orders', maxRows: 500 })
  await rejectsWithoutRun(() => service.query(wsA.id, sqlite.id, { database: 'other', sql: 'SELECT 1' }), invalidIdentifier)
  result = await service.query(wsA.id, sqlite.id, { database: 'main', sql: 'SELECT 1' })
  op = take()
  assert.equal(op.driver, 'sqlite')
  assert.deepEqual(Object.keys(op.target), ['file'])

  // --- catalog: SQLite only ---
  result = await service.catalog(wsA.id, sqlite.id)
  op = take()
  assert.equal(op.kind, 'catalog')
  assert.equal(op.driver, 'sqlite')
  assert.equal(result.connectionId, sqlite.id)
  await rejectsWithoutRun(() => service.catalog(wsA.id, mysqlAny.id), invalidOperation)
  await rejectsWithoutRun(() => service.catalog(wsA.id, pgDefault.id), invalidOperation)

  // --- cross-workspace isolation for every new action ---
  for (const call of [
    () => service.databases(wsB.id, mysqlAny.id),
    () => service.schemas(wsB.id, pgDefault.id, { database: 'reporting' }),
    () => service.objects(wsB.id, pgDefault.id, { database: 'reporting', schema: 'public' }),
    () => service.columns(wsB.id, pgDefault.id, { database: 'reporting', schema: 'public', table: 't' }),
    () => service.objects(wsB.id, sqlite.id, { database: 'main' }),
  ]) {
    await rejectsWithoutRun(call, (error) => error.code === 'CONNECTION_NOT_FOUND' && error.status === 404)
  }
  assert.equal(service.debugState().activeOperations, 0)
})

test('strict API shapes for metadata actions and their service dispatch', async () => {
  assert.deepEqual(validateRequest({ action: 'databases', workspaceId: 'ws', connectionId: 'conn' }), { action: 'databases', workspaceId: 'ws', connectionId: 'conn' })
  assert.deepEqual(validateRequest({ action: 'schemas', workspaceId: 'ws', connectionId: 'conn', database: 'db' }), { action: 'schemas', workspaceId: 'ws', connectionId: 'conn', database: 'db' })
  assert.deepEqual(validateRequest({ action: 'objects', workspaceId: 'ws', connectionId: 'conn', database: 'db' }), { action: 'objects', workspaceId: 'ws', connectionId: 'conn', database: 'db' })
  assert.deepEqual(validateRequest({ action: 'objects', workspaceId: 'ws', connectionId: 'conn', database: 'db', schema: 'public' }), { action: 'objects', workspaceId: 'ws', connectionId: 'conn', database: 'db', schema: 'public' })
  assert.deepEqual(validateRequest({ action: 'columns', workspaceId: 'ws', connectionId: 'conn', database: 'db', schema: 'public', table: 't' }), { action: 'columns', workspaceId: 'ws', connectionId: 'conn', database: 'db', schema: 'public', table: 't' })
  assert.deepEqual(validateRequest({ action: 'query', workspaceId: 'ws', connectionId: 'conn', sql: 'SELECT 1', database: 'db' }), { action: 'query', workspaceId: 'ws', connectionId: 'conn', sql: 'SELECT 1', database: 'db' })
  assert.deepEqual(validateRequest({ action: 'query', workspaceId: 'ws', connectionId: 'conn', sql: 'SELECT 1', database: 'db', schema: 'Odd "Schema" name' }), { action: 'query', workspaceId: 'ws', connectionId: 'conn', sql: 'SELECT 1', database: 'db', schema: 'Odd "Schema" name' })
  assert.deepEqual(validateRequest({ action: 'tableData', workspaceId: 'ws', connectionId: 'conn', database: 'db', schema: 'db', table: 't' }), { action: 'tableData', workspaceId: 'ws', connectionId: 'conn', database: 'db', schema: 'db', table: 't' })

  for (const action of ['databases', 'schemas', 'objects', 'columns', 'tableData', 'query', 'catalog']) {
    assert.throws(() => validateRequest({ action, workspaceId: 'ws', connectionId: 'conn', extra: true }), /Unexpected field "extra"/, action)
  }
  assert.throws(() => validateRequest({ action: 'databases', workspaceId: 'ws' }), /connectionId is required/)
  assert.throws(() => validateRequest({ action: 'schemas', workspaceId: 'ws', connectionId: 'conn' }), /database is required/)
  assert.throws(() => validateRequest({ action: 'schemas', workspaceId: 'ws', connectionId: 'conn', database: '' }), /database is required/)
  assert.throws(() => validateRequest({ action: 'schemas', workspaceId: 'ws', connectionId: 'conn', database: 7 }), /database is invalid/)
  assert.throws(() => validateRequest({ action: 'objects', workspaceId: 'ws', connectionId: 'conn' }), /database is required/)
  assert.throws(() => validateRequest({ action: 'objects', workspaceId: 'ws', connectionId: 'conn', database: 'db', schema: 5 }), /schema is invalid/)
  assert.throws(() => validateRequest({ action: 'objects', workspaceId: 'ws', connectionId: 'conn', database: 'db', schema: '' }), /schema is invalid/)
  assert.throws(() => validateRequest({ action: 'objects', workspaceId: 'ws', connectionId: 'conn', database: 'db', schema: null }), /schema is invalid/)
  for (const field of ['database', 'schema', 'table']) {
    const body = { action: 'columns', workspaceId: 'ws', connectionId: 'conn', database: 'db', schema: 'public', table: 't' }
    delete body[field]
    assert.throws(() => validateRequest(body), new RegExp(`${field} is required`), field)
    assert.throws(() => validateRequest({ ...body, [field]: 'x'.repeat(200_001) }), new RegExp(`${field} is invalid`), field)
  }
  assert.throws(() => validateRequest({ action: 'columns', workspaceId: 'ws', connectionId: 'conn', database: 'db', schema: 'public', table: 't', extra: true }), /Unexpected field "extra"/)
  assert.throws(() => validateRequest({ action: 'query', workspaceId: 'ws', connectionId: 'conn', sql: 'SELECT 1', database: 3 }), /database is invalid/)
  assert.throws(() => validateRequest({ action: 'tableData', workspaceId: 'ws', connectionId: 'conn', schema: 'db', table: 't', database: '' }), /database is invalid/)
  assert.throws(() => validateRequest({ action: 'query', workspaceId: 'ws', connectionId: 'conn', sql: 'SELECT 1', schema: 5 }), /schema is invalid/)
  assert.throws(() => validateRequest({ action: 'query', workspaceId: 'ws', connectionId: 'conn', sql: 'SELECT 1', schema: '' }), /schema is invalid/)
  assert.throws(() => validateRequest({ action: 'query', workspaceId: 'ws', connectionId: 'conn', sql: 'SELECT 1', schema: null }), /schema is invalid/)
  assert.deepEqual(validateRequest({ action: 'query', workspaceId: 'ws', connectionId: 'conn', sql: 'SELECT 1' }), { action: 'query', workspaceId: 'ws', connectionId: 'conn', sql: 'SELECT 1' })

  const calls = []
  const service = {}
  for (const name of ['list', 'catalog', 'tableData', 'query', 'databases', 'schemas', 'objects', 'columns']) {
    service[name] = async (...args) => {
      calls.push([name, ...args])
      return { action: name }
    }
  }
  const request = (body) => handleApiRequest(new Request('http://127.0.0.1/api/dbWorkbench', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), service)

  let response = await request({ action: 'databases', workspaceId: 'ws', connectionId: 'conn' })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, data: { action: 'databases' } })
  let call = calls.at(-1)
  assert.deepEqual(call.slice(0, 3), ['databases', 'ws', 'conn'])
  assert.deepEqual(Object.keys(call[3]), ['signal'])
  assert.equal(call[3].signal instanceof AbortSignal, true)

  response = await request({ action: 'schemas', workspaceId: 'ws', connectionId: 'conn', database: 'reporting' })
  assert.equal(response.status, 200)
  call = calls.at(-1)
  assert.deepEqual(call.slice(0, 4), ['schemas', 'ws', 'conn', { database: 'reporting' }])
  assert.equal(call[4].signal instanceof AbortSignal, true)

  response = await request({ action: 'objects', workspaceId: 'ws', connectionId: 'conn', database: 'reporting' })
  assert.equal(response.status, 200)
  call = calls.at(-1)
  assert.deepEqual(call.slice(0, 4), ['objects', 'ws', 'conn', { database: 'reporting' }])
  response = await request({ action: 'objects', workspaceId: 'ws', connectionId: 'conn', database: 'reporting', schema: 'public' })
  assert.equal(response.status, 200)
  call = calls.at(-1)
  assert.deepEqual(call.slice(0, 4), ['objects', 'ws', 'conn', { database: 'reporting', schema: 'public' }])

  response = await request({ action: 'columns', workspaceId: 'ws', connectionId: 'conn', database: 'reporting', schema: 'public', table: 'orders' })
  assert.equal(response.status, 200)
  call = calls.at(-1)
  assert.deepEqual(call.slice(0, 4), ['columns', 'ws', 'conn', { database: 'reporting', schema: 'public', table: 'orders' }])

  response = await request({ action: 'tableData', workspaceId: 'ws', connectionId: 'conn', database: 'reporting', schema: 'public', table: 'orders', limit: 5, offset: 10 })
  assert.equal(response.status, 200)
  call = calls.at(-1)
  assert.deepEqual(call.slice(0, 4), ['tableData', 'ws', 'conn', { database: 'reporting', schema: 'public', table: 'orders', limit: 5, offset: 10 }])
  response = await request({ action: 'tableData', workspaceId: 'ws', connectionId: 'conn', schema: 'main', table: 'items' })
  assert.equal(response.status, 200)
  call = calls.at(-1)
  assert.equal(Object.hasOwn(call[3], 'database'), false)
  assert.deepEqual(call[3], { schema: 'main', table: 'items' })

  response = await request({ action: 'query', workspaceId: 'ws', connectionId: 'conn', database: 'reporting', sql: 'SELECT 1', maxRows: 20 })
  assert.equal(response.status, 200)
  call = calls.at(-1)
  assert.deepEqual(call.slice(0, 4), ['query', 'ws', 'conn', { sql: 'SELECT 1', database: 'reporting', maxRows: 20 }])
  response = await request({ action: 'query', workspaceId: 'ws', connectionId: 'conn', database: 'reporting', schema: 'public', sql: 'SELECT 1', maxRows: 20 })
  assert.equal(response.status, 200)
  call = calls.at(-1)
  assert.deepEqual(call.slice(0, 4), ['query', 'ws', 'conn', { sql: 'SELECT 1', database: 'reporting', schema: 'public', maxRows: 20 }])
  response = await request({ action: 'query', workspaceId: 'ws', connectionId: 'conn', sql: 'SELECT 1' })
  assert.equal(response.status, 200)
  call = calls.at(-1)
  assert.equal(Object.hasOwn(call[3], 'database'), false)
  assert.equal(Object.hasOwn(call[3], 'schema'), false)
  assert.deepEqual(call[3], { sql: 'SELECT 1' })

  response = await request({ action: 'catalog', workspaceId: 'ws', connectionId: 'conn' })
  assert.equal(response.status, 200)
  call = calls.at(-1)
  assert.deepEqual(call.slice(0, 3), ['catalog', 'ws', 'conn'])

  const before = calls.length
  response = await request({ action: 'columns', workspaceId: 'ws', connectionId: 'conn', database: 'db', schema: 'public', table: 't', extra: true })
  assert.equal(response.status, 400)
  assert.equal((await response.json()).error.code, 'VALIDATION')
  assert.equal(calls.length, before)

  service.columns = async () => ({ columns: 'x'.repeat(5 * 1024 * 1024) })
  response = await request({ action: 'columns', workspaceId: 'ws', connectionId: 'conn', database: 'db', schema: 'public', table: 't' })
  assert.equal(response.status, 413)
  assert.equal((await response.json()).error.code, 'RESULT_TOO_LARGE')
})

test('MySQL lexical gate permits writes, DDL and SHOW/DESCRIBE while rejecting transaction control and multi-statements', () => {
  assert.equal(checkSql('mysql', 'SHOW DATABASES'), 'SHOW')
  assert.equal(checkSql('mysql', 'SHOW FULL TABLES FROM shop'), 'SHOW')
  assert.equal(checkSql('mysql', 'SHOW FULL COLUMNS FROM shop.orders'), 'SHOW')
  assert.equal(checkSql('mysql', 'DESCRIBE shop.orders'), 'DESCRIBE')
  assert.equal(checkSql('mysql', 'DESC orders'), 'DESC')
  assert.equal(checkSql('mysql', 'SELECT VERSION()'), 'SELECT')
  assert.equal(checkSql('mysql', 'SELECT * FROM shop.orders'), 'SELECT')
  for (const sql of ['DROP DATABASE shop', 'CREATE DATABASE x', 'ALTER TABLE t ADD COLUMN x INT', 'DELETE FROM t', 'GRANT ALL ON *.* TO u', 'INSERT INTO t VALUES (1)', 'TRUNCATE TABLE t', 'CREATE PROCEDURE p() BEGIN SELECT 1; INSERT INTO t VALUES (1); END']) {
    assert.equal(checkSql('mysql', sql), sql.split(' ')[0], sql)
  }
  for (const sql of ['BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT a', 'START TRANSACTION']) {
    assert.throws(() => checkSql('mysql', sql), (error) => error.code === 'SQL_TRANSACTION_UNSUPPORTED', sql)
  }
  assert.throws(() => checkSql('mysql', 'SHOW DATABASES; DROP DATABASE shop'), (error) => error.code === 'SQL_MULTIPLE_STATEMENTS')
  assert.throws(() => checkSql('mysql', 'SHOW DATABASES; SELECT 1'), (error) => error.code === 'SQL_MULTIPLE_STATEMENTS')
  // SQLite and PostgreSQL are write-capable shape checks as well.
  assert.equal(checkSql('sqlite', 'DELETE FROM items'), 'DELETE')
  assert.equal(checkSql('postgres', 'DELETE FROM items'), 'DELETE')
  assert.equal(checkSql('postgres', 'SELECT pg_catalog.pg_read_file(\'/etc/passwd\')'), 'SELECT')
  assert.throws(() => checkSql('sqlite', 'ATTACH DATABASE \'x.db\' AS x'), (error) => error.code === 'SQL_FORBIDDEN_STATEMENT')
  assert.throws(() => checkSql('postgres', 'BEGIN'), (error) => error.code === 'SQL_TRANSACTION_UNSUPPORTED')
})

test('executor maps MySQL/PostgreSQL permission, auth, database and no-database errors', () => {
  const cases = [
    [{ code: '1044', errno: 1044 }, 'DB_PERMISSION_DENIED', 403],
    [{ code: 1044, errno: 1044 }, 'DB_PERMISSION_DENIED', 403],
    [{ code: 'ER_DBACCESS_DENIED_ERROR', errno: 1044 }, 'DB_PERMISSION_DENIED', 403],
    [{ code: 'ER_TABLEACCESS_DENIED_ERROR', errno: 1142 }, 'DB_PERMISSION_DENIED', 403],
    [{ code: '1142' }, 'DB_PERMISSION_DENIED', 403],
    [{ errno: 1142 }, 'DB_PERMISSION_DENIED', 403],
    [{ code: 'ER_COLUMNACCESS_DENIED_ERROR', errno: 1143 }, 'DB_PERMISSION_DENIED', 403],
    [{ code: 1143 }, 'DB_PERMISSION_DENIED', 403],
    [{ code: '42501' }, 'DB_PERMISSION_DENIED', 403],
    [{ code: '1045', errno: 1045 }, 'DB_AUTH_FAILED', 401],
    [{ code: 1045 }, 'DB_AUTH_FAILED', 401],
    [{ code: 'ER_ACCESS_DENIED_ERROR', errno: 1045 }, 'DB_AUTH_FAILED', 401],
    [{ code: '1049', errno: 1049 }, 'DB_DATABASE_NOT_FOUND', 404],
    [{ code: 1049 }, 'DB_DATABASE_NOT_FOUND', 404],
    [{ code: 'ER_BAD_DB_ERROR', errno: 1049 }, 'DB_DATABASE_NOT_FOUND', 404],
    [{ code: '3D000' }, 'DB_DATABASE_NOT_FOUND', 404],
    [{ code: '1046', errno: 1046 }, 'DB_NO_DATABASE_SELECTED', 400],
    [{ code: 1046 }, 'DB_NO_DATABASE_SELECTED', 400],
    [{ code: 'ER_NO_DB_ERROR', errno: 1046 }, 'DB_NO_DATABASE_SELECTED', 400],
    // MySQL reports "no database selected" with SQLSTATE 3D000, which must
    // still be classified as DB_NO_DATABASE_SELECTED rather than not-found.
    [{ code: 'ER_NO_DB_ERROR', errno: 1046, sqlState: '3D000' }, 'DB_NO_DATABASE_SELECTED', 400],
    [{ code: 'ER_BAD_DB_ERROR', errno: 1049, sqlState: '42000' }, 'DB_DATABASE_NOT_FOUND', 404],
  ]
  for (const [error, code, status] of cases) {
    const mapped = normalizeError({ ...error, message: 'server said no' }, { secrets: { password: 'top-secret' } })
    assert.equal(mapped.code, code, JSON.stringify(error))
    assert.equal(mapped.status, status, JSON.stringify(error))
    assert.ok(!mapped.message.includes('top-secret'))
  }
  // TLS classification and its safe message are unchanged.
  const tls = normalizeError({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT', message: 'self-signed certificate top-secret' }, { secrets: { password: 'top-secret' } })
  assert.equal(tls.code, 'DB_TLS_ERROR')
  assert.equal(tls.status, 502)
  assert.equal(tls.message, 'The TLS connection could not be verified. Check the host, certificate and sslMode.')
  assert.equal(normalizeError({ code: 'ER_UNKNOWN_SOMETHING', errno: 9999, message: 'x' }, {}).code, 'DB_ERROR')
})

test('driver helpers: optional MySQL database, PostgreSQL fallback, deterministic listing caps and row mapping', async () => {
  const mysqlTarget = { kind: 'mysql', host: 'mysql.example', port: 3306, username: 'reader', sslMode: 'disable' }
  const mysqlWithout = mysqlConfigFor(mysqlTarget, { password: 'pw' })
  assert.equal(Object.hasOwn(mysqlWithout, 'database'), false)
  assert.equal(mysqlWithout.database, undefined)
  assert.equal(mysqlWithout.multipleStatements, false)
  assert.equal(mysqlWithout.password, 'pw')
  assert.equal(mysqlWithout.enableKeepAlive, false)
  assert.equal(mysqlConfigFor({ ...mysqlTarget, database: 'shop' }, { password: '' }).database, 'shop')

  const pgTarget = { kind: 'postgres', host: 'pg.example', port: 5432, username: 'reader', sslMode: 'disable' }
  const pgDefaultClient = postgresClientFor(pgTarget, { password: '' })
  assert.equal(pgDefaultClient.database, 'postgres')
  assert.equal(pgDefaultClient.user, 'reader')
  await pgDefaultClient.end()
  const pgExplicitClient = postgresClientFor({ ...pgTarget, database: 'guide' }, { password: '' })
  assert.equal(pgExplicitClient.database, 'guide')
  await pgExplicitClient.end()

  // PostgreSQL query context: the selected schema is a safely quoted identifier
  // for the session search_path, never raw SQL interpolation.
  assert.equal(searchPathStatement('public'), 'SET search_path TO "public"')
  assert.equal(searchPathStatement('Odd "Schema" name'), 'SET search_path TO "Odd ""Schema"" name"')
  assert.equal(searchPathStatement('x"; DROP TABLE records; --'), 'SET search_path TO "x""; DROP TABLE records; --"')
  assert.throws(() => searchPathStatement(''), (error) => error.code === 'INVALID_IDENTIFIER')
  assert.throws(() => searchPathStatement('bad\u0000schema'), (error) => error.code === 'INVALID_IDENTIFIER')

  const showRows = ['sys', 'mysql', 'Zeta', 'app', 'Beta', 'information_schema', 'performance_schema', 'zeta'].map((name) => ({ Database: name }))
  const names = databaseNamesFromShow(showRows)
  assert.deepEqual(names.databases, ['Beta', 'Zeta', 'app', 'zeta'])
  assert.equal(names.truncated, false)
  const manyDatabases = databaseNamesFromShow(Array.from({ length: 5001 }, (_, index) => ({ Database: 'db_' + String(index).padStart(5, '0') })))
  assert.equal(manyDatabases.databases.length, 5000)
  assert.equal(manyDatabases.truncated, true)

  assert.deepEqual(mysqlObjectListing([{ name: 't', tableType: 'BASE TABLE' }, { name: 'v', tableType: 'VIEW' }]).tables, [
    { name: 't', type: 'table' }, { name: 'v', type: 'view' },
  ])
  const manyMysqlObjects = mysqlObjectListing(Array.from({ length: 2001 }, (_, index) => ({ name: 't' + index, tableType: 'BASE TABLE' })))
  assert.equal(manyMysqlObjects.tables.length, 2000)
  assert.equal(manyMysqlObjects.truncated, true)
  assert.deepEqual(mysqlColumnMetadata([
    { name: 'id', type: 'int unsigned', nullable: 'NO', columnKey: 'PRI' },
    { name: 'note', type: 'varchar(20)', nullable: 'YES', columnKey: '' },
  ]).columns, [
    { name: 'id', type: 'int unsigned', nullable: false, primaryKey: true, generated: false },
    { name: 'note', type: 'varchar(20)', nullable: true, primaryKey: false, generated: false },
  ])
  const manyMysqlColumns = mysqlColumnMetadata(Array.from({ length: 513 }, (_, index) => ({ name: 'c' + index, type: 'int', nullable: 'YES', columnKey: '' })))
  assert.equal(manyMysqlColumns.columns.length, 512)
  assert.equal(manyMysqlColumns.truncated, true)

  const manyPgDatabases = pgDatabaseListing(Array.from({ length: 5001 }, (_, index) => ({ name: 'd' + index })))
  assert.equal(manyPgDatabases.databases.length, 5000)
  assert.equal(manyPgDatabases.truncated, true)
  assert.deepEqual(pgSchemaListing([{ name: 'public' }, { name: 'sales' }]).schemas, [{ name: 'public' }, { name: 'sales' }])
  const manyPgSchemas = pgSchemaListing(Array.from({ length: 501 }, (_, index) => ({ name: 's' + index })))
  assert.equal(manyPgSchemas.schemas.length, 500)
  assert.equal(manyPgSchemas.truncated, true)
  assert.deepEqual(pgObjectListing([{ name: 'a', type: 'view' }, { name: 'b', type: 'table' }]).tables, [
    { name: 'a', type: 'view' }, { name: 'b', type: 'table' },
  ])
  const manyPgObjects = pgObjectListing(Array.from({ length: 2001 }, (_, index) => ({ name: 't' + index, type: 'table' })))
  assert.equal(manyPgObjects.tables.length, 2000)
  assert.equal(manyPgObjects.truncated, true)
  assert.deepEqual(pgColumnMetadata([
    { name: 'id', type: 'integer', nullable: false },
    { name: 'note', type: 'character varying(20)', nullable: true },
  ]).columns, [
    { name: 'id', type: 'integer', nullable: false, primaryKey: false, generated: false },
    { name: 'note', type: 'character varying(20)', nullable: true, primaryKey: false, generated: false },
  ])
  const manyPgColumns = pgColumnMetadata(Array.from({ length: 513 }, (_, index) => ({ name: 'c' + index, type: 'text', nullable: true })))
  assert.equal(manyPgColumns.columns.length, 512)
  assert.equal(manyPgColumns.truncated, true)
})
