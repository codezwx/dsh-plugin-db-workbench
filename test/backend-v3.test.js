import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import mysql from 'mysql2'
import { handleApiRequest, validateRequest } from '../lib/api.js'
import { normalizeError, runOperation } from '../lib/executor.js'
import {
  mysqlShowCreateOutcome,
  objectListingFromRows as mysqlObjects,
  routineListingFromRows as mysqlRoutines,
  sessionSetupStatements,
} from '../lib/mysql-driver.js'
import {
  objectListingFromRows as pgObjects,
  routineListingFromRows as pgRoutines,
  searchPathStatement,
} from '../lib/postgres-driver.js'
import { checkSql, commandFromSql } from '../lib/sql-policy.js'
import { createWorkbenchService } from '../lib/service.js'
import { createSqliteFixture, makeTemp, makeWorkspace, registryFor } from './helpers.js'

async function setup(t, runner) {
  const root = await makeTemp(t)
  const wsA = await makeWorkspace(t, root, 'workspace-a')
  const wsB = await makeWorkspace(t, root, 'workspace-b')
  const operations = []
  const runOperation = runner ?? ((operation) => {
    operations.push(JSON.parse(JSON.stringify(operation)))
    return Promise.resolve({ stub: true, kind: operation.kind })
  })
  const service = createWorkbenchService({
    workspaceRegistry: registryFor([wsA, wsB]),
    dataDirectory: join(root, 'plugin-data'),
    runOperation,
  })
  t.after(async () => { await service.dispose() })
  return { root, wsA, wsB, operations, service }
}

const MYSQL_DRAFT = { kind: 'mysql', name: 'MySQL', host: 'mysql.example', port: 3306, username: 'reader', sslMode: 'verify-full' }
const PG_DRAFT = { kind: 'postgres', name: 'PostgreSQL', host: 'pg.example', port: 5432, username: 'reader', sslMode: 'verify-full' }

function optionsWithoutTimeout(operation) {
  const { timeoutMs, ...rest } = operation.options
  assert.equal(typeof timeoutMs, 'number')
  return rest
}

test('SQL shape gate and command detection cover routine bodies, writes and transaction refusal', () => {
  assert.equal(commandFromSql('INSERT INTO t VALUES (1)'), 'INSERT')
  assert.equal(commandFromSql('UPDATE t SET a = 1'), 'UPDATE')
  assert.equal(commandFromSql('DELETE FROM t'), 'DELETE')
  assert.equal(commandFromSql('CREATE TABLE t(a)'), 'CREATE')
  assert.equal(commandFromSql('WITH x AS (SELECT 1) UPDATE t SET a = 1'), 'UPDATE')
  assert.equal(commandFromSql('WITH x AS (SELECT 1), y AS (SELECT 2) DELETE FROM t'), 'DELETE')
  assert.equal(commandFromSql('WITH x AS (SELECT 1) SELECT * FROM x'), 'SELECT')
  assert.equal(commandFromSql('WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x'), 'INSERT')
  assert.equal(commandFromSql('CALL refresh_cache()'), 'CALL')

  // Single CREATE statements whose bodies contain semicolons/nested CASE blocks.
  assert.equal(checkSql('mysql', 'CREATE PROCEDURE p() BEGIN DECLARE x INT; IF x > 0 THEN SET x = CASE WHEN x = 1 THEN 2 ELSE 3 END; END IF; INSERT INTO t VALUES (x); SELECT * FROM t; END'), 'CREATE')
  assert.equal(checkSql('mysql', 'CREATE FUNCTION f(x INT) RETURNS INT DETERMINISTIC BEGIN RETURN x + 1; END'), 'CREATE')
  assert.equal(checkSql('mysql', 'CREATE TRIGGER tr BEFORE INSERT ON t FOR EACH ROW BEGIN SET NEW.a = 1; END'), 'CREATE')
  assert.equal(checkSql('mysql', 'CREATE EVENT e ON SCHEDULE EVERY 1 HOUR DO BEGIN DELETE FROM t; INSERT INTO log VALUES (1); END'), 'CREATE')
  assert.equal(checkSql('sqlite', 'CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE t SET x = CASE WHEN new.x > 0 THEN 1 ELSE 0 END; INSERT INTO log VALUES (1); END'), 'CREATE')
  assert.equal(checkSql('postgres', 'CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RETURN 1; END; $$'), 'CREATE')
  assert.equal(checkSql('postgres', 'CREATE PROCEDURE p() LANGUAGE sql BEGIN ATOMIC SELECT CASE WHEN true THEN 1 ELSE 2 END; SELECT 2; END'), 'CREATE')
  // Writes/DDL/routines pass shape validation for every dialect.
  for (const dialect of ['sqlite', 'postgres', 'mysql']) {
    for (const sql of ['INSERT INTO t(a) VALUES (1)', 'UPDATE t SET a = 2', 'DELETE FROM t', 'CREATE TABLE t2(a)', 'ALTER TABLE t ADD COLUMN b TEXT', 'DROP TABLE t2', 'TRUNCATE TABLE t', 'CALL p()']) {
      assert.equal(checkSql(dialect, sql), sql.split(' ')[0], `${dialect}: ${sql}`)
    }
    for (const sql of ['BEGIN', 'START TRANSACTION', 'COMMIT', 'ROLLBACK', 'SAVEPOINT s', 'RELEASE SAVEPOINT s']) {
      assert.throws(() => checkSql(dialect, sql), (error) => error.code === 'SQL_TRANSACTION_UNSUPPORTED', `${dialect}: ${sql}`)
    }
    assert.throws(() => checkSql(dialect, 'SELECT 1; DELETE FROM t'), (error) => error.code === 'SQL_MULTIPLE_STATEMENTS')
  }
  assert.throws(() => checkSql('sqlite', 'ATTACH DATABASE \'x.db\' AS x'), (error) => error.code === 'SQL_FORBIDDEN_STATEMENT')
  assert.throws(() => checkSql('sqlite', 'DETACH DATABASE main'), (error) => error.code === 'SQL_FORBIDDEN_STATEMENT')
  assert.throws(() => checkSql('sqlite', 'VACUUM INTO \'x.db\''), (error) => error.code === 'SQL_FORBIDDEN_STATEMENT')
  assert.equal(checkSql('sqlite', 'VACUUM'), 'VACUUM')
  assert.throws(() => checkSql('mysql', 'SELECT /*!50000 1 */'), (error) => error.code === 'SQL_FORBIDDEN_COMMENT')
  assert.equal(checkSql('mysql', 'SELECT /* normal; comment */ 1'), 'SELECT')
})

test('executor maps write/constraint and missing-object errors without read-only codes', () => {
  const cases = [
    [{ code: '23505', message: 'duplicate key' }, 'DB_CONSTRAINT_VIOLATION', 409],
    [{ code: '23503' }, 'DB_CONSTRAINT_VIOLATION', 409],
    [{ code: '23000' }, 'DB_CONSTRAINT_VIOLATION', 409],
    [{ code: 'ER_DUP_ENTRY', errno: 1062 }, 'DB_CONSTRAINT_VIOLATION', 409],
    [{ code: '1062' }, 'DB_CONSTRAINT_VIOLATION', 409],
    [{ errno: 1452 }, 'DB_CONSTRAINT_VIOLATION', 409],
    [{ code: 'ER_NO_REFERENCED_ROW_2', errno: 1452 }, 'DB_CONSTRAINT_VIOLATION', 409],
    [{ code: 'ER_BAD_NULL_ERROR', errno: 1048 }, 'DB_CONSTRAINT_VIOLATION', 409],
    [{ code: 'ER_CHECK_CONSTRAINT_VIOLATED', errno: 3819 }, 'DB_CONSTRAINT_VIOLATION', 409],
    [{ code: 'ERR_SQLITE_ERROR', errcode: 787, message: 'FOREIGN KEY constraint failed' }, 'DB_CONSTRAINT_VIOLATION', 409],
    [{ code: 'ERR_SQLITE_ERROR', errcode: 2067, message: 'UNIQUE constraint failed: t.a' }, 'DB_CONSTRAINT_VIOLATION', 409],
    [{ code: 'ERR_SQLITE_ERROR', errcode: 1299, message: 'NOT NULL constraint failed: t.a' }, 'DB_CONSTRAINT_VIOLATION', 409],
    [{ code: 'ER_SP_DOES_NOT_EXIST', errno: 1305 }, 'DB_OBJECT_NOT_FOUND', 404],
    [{ code: '1305' }, 'DB_OBJECT_NOT_FOUND', 404],
    [{ code: 'ER_NO_SUCH_TABLE', errno: 1146 }, 'DB_OBJECT_NOT_FOUND', 404],
    [{ code: '42P01' }, 'DB_OBJECT_NOT_FOUND', 404],
    [{ code: '42601', message: 'syntax error at or near "x"' }, 'DB_SYNTAX_ERROR', 400],
    [{ code: 'ER_PARSE_ERROR', errno: 1064 }, 'DB_SYNTAX_ERROR', 400],
  ]
  for (const [error, code, status] of cases) {
    const mapped = normalizeError({ message: 'server said no', ...error }, { secrets: { password: 'top-secret' } })
    assert.equal(mapped.code, code, JSON.stringify(error))
    assert.equal(mapped.status, status, JSON.stringify(error))
    assert.ok(!mapped.message.includes('top-secret'))
    assert.ok(!/READ_ONLY/.test(mapped.code))
  }
  // Permission/auth/database/TLS classifications from the previous contract are unchanged.
  assert.equal(normalizeError({ code: 'ER_TABLEACCESS_DENIED_ERROR', errno: 1142 }, {}).code, 'DB_PERMISSION_DENIED')
  assert.equal(normalizeError({ code: '42501' }, {}).code, 'DB_PERMISSION_DENIED')
  assert.equal(normalizeError({ code: '1045', errno: 1045 }, {}).code, 'DB_AUTH_FAILED')
  assert.equal(normalizeError({ code: '1046', errno: 1046 }, {}).code, 'DB_NO_DATABASE_SELECTED')
  assert.equal(normalizeError({ code: 'ER_BAD_DB_ERROR', errno: 1049 }, {}).code, 'DB_DATABASE_NOT_FOUND')
  assert.equal(normalizeError({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT', message: 'self-signed certificate' }, {}).code, 'DB_TLS_ERROR')
})

test('service query passes write SQL through unchanged with no readOnly fields and never retries', async (t) => {
  const { wsA, operations, service } = await setup(t)
  const mysqlSaved = await service.save(wsA.id, null, MYSQL_DRAFT, { password: 'secret-mysql' })
  const pgSaved = await service.save(wsA.id, null, PG_DRAFT, { password: 'secret-pg' })
  await mkdir(join(wsA.path, 'data'), { recursive: true })
  createSqliteFixture(join(wsA.path, 'data', 'v3.db'))
  const sqliteSaved = await service.save(wsA.id, null, { kind: 'sqlite', name: 'SQLite', sqlitePath: 'data/v3.db' })

  for (const [id, sql] of [
    [mysqlSaved.id, 'CALL refresh_cache(1)'],
    [mysqlSaved.id, "UPDATE shop.orders SET status = 'done' WHERE id = 1"],
    [pgSaved.id, "INSERT INTO public.orders(id) VALUES (1) RETURNING id"],
    [pgSaved.id, 'CREATE TABLE public.orders(id integer)'],
    [sqliteSaved.id, "INSERT INTO items(name) VALUES ('x')"],
  ]) {
    await service.query(wsA.id, id, { sql, maxRows: 10 })
    const op = operations.at(-1)
    assert.equal(op.kind, 'query')
    assert.deepEqual(optionsWithoutTimeout(op), { sql, maxRows: 10 })
    assert.equal(Object.hasOwn(op, 'readOnly'), false)
    assert.equal(Object.hasOwn(op.options, 'readOnly'), false)
    assert.equal(Object.hasOwn(op.target, 'password'), false)
  }
  await service.query(wsA.id, pgSaved.id, { sql: 'DELETE FROM public.orders', schema: 'public', database: 'app' })
  const op = operations.at(-1)
  assert.equal(op.target.database, 'app')
  assert.deepEqual(optionsWithoutTimeout(op), { sql: 'DELETE FROM public.orders', maxRows: 500, schema: 'public' })

  // A failing write is attempted once and surfaced; there is no automatic retry.
  let attempts = 0
  const failure = Object.assign(new Error('duplicate key'), { code: 'ER_DUP_ENTRY', errno: 1062 })
  const retryService = createWorkbenchService({
    workspaceRegistry: registryFor([wsA]),
    dataDirectory: join(await makeTemp(t), 'data'),
    runOperation: () => { attempts++; return Promise.reject(failure) },
  })
  t.after(async () => { await retryService.dispose() })
  const retrySaved = await retryService.save(wsA.id, null, MYSQL_DRAFT, { password: 'secret' })
  await assert.rejects(() => retryService.query(wsA.id, retrySaved.id, { sql: "INSERT INTO t VALUES ('dup')" }), (error) => error === failure)
  assert.equal(attempts, 1)
})

test('strict API shape and dispatch for the definition action', async () => {
  assert.deepEqual(
    validateRequest({ action: 'definition', workspaceId: 'ws', connectionId: 'conn', name: 'orders', objectType: 'table' }),
    { action: 'definition', workspaceId: 'ws', connectionId: 'conn', name: 'orders', objectType: 'table' },
  )
  assert.deepEqual(
    validateRequest({ action: 'definition', workspaceId: 'ws', connectionId: 'conn', database: 'db', schema: 'public', name: 'f', objectType: 'function', identity: '16385' }),
    { action: 'definition', workspaceId: 'ws', connectionId: 'conn', database: 'db', schema: 'public', name: 'f', objectType: 'function', identity: '16385' },
  )
  const valid = { action: 'definition', workspaceId: 'ws', connectionId: 'conn', name: 't', objectType: 'table' }
  assert.throws(() => validateRequest({ ...valid, extra: true }), /Unexpected field "extra"/)
  assert.throws(() => validateRequest({ ...valid, path: 'x' }), /Unexpected field "path"/)
  assert.throws(() => validateRequest({ action: 'definition', workspaceId: 'ws', connectionId: 'conn', objectType: 'table' }), /name is required/)
  assert.throws(() => validateRequest({ action: 'definition', workspaceId: 'ws', connectionId: 'conn', name: 't' }), /objectType is required/)
  assert.throws(() => validateRequest({ ...valid, name: 7 }), /name is invalid/)
  assert.throws(() => validateRequest({ ...valid, name: '' }), /name is required/)
  assert.throws(() => validateRequest({ ...valid, objectType: 'sequence' }), /objectType is invalid/)
  assert.throws(() => validateRequest({ ...valid, objectType: 5 }), /objectType is invalid/)
  for (const objectType of ['table', 'view', 'materialized_view', 'function', 'procedure', 'trigger', 'index']) {
    assert.equal(validateRequest({ ...valid, objectType }).objectType, objectType)
  }
  assert.throws(() => validateRequest({ ...valid, database: '' }), /database is invalid/)
  assert.throws(() => validateRequest({ ...valid, database: 5 }), /database is invalid/)
  assert.throws(() => validateRequest({ ...valid, schema: '' }), /schema is invalid/)
  assert.throws(() => validateRequest({ ...valid, identity: '' }), /identity is invalid/)
  assert.throws(() => validateRequest({ ...valid, identity: null }), /identity is invalid/)

  const calls = []
  const service = {
    definition: async (...args) => { calls.push(args); return { action: 'definition' } },
  }
  const request = (body) => handleApiRequest(new Request('http://127.0.0.1/api/dbWorkbench', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), service)
  let response = await request({ action: 'definition', workspaceId: 'ws', connectionId: 'conn', name: 'orders', objectType: 'table' })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, data: { action: 'definition' } })
  let call = calls.at(-1)
  assert.deepEqual(call.slice(0, 3), ['ws', 'conn', { name: 'orders', objectType: 'table' }])
  assert.equal(call[3].signal instanceof AbortSignal, true)

  response = await request({ action: 'definition', workspaceId: 'ws', connectionId: 'conn', database: 'reporting', schema: 'public', name: 'f', objectType: 'function', identity: '16385' })
  assert.equal(response.status, 200)
  call = calls.at(-1)
  assert.deepEqual(call.slice(0, 3), ['ws', 'conn', { database: 'reporting', schema: 'public', name: 'f', objectType: 'function', identity: '16385' }])
  assert.equal(call[3].signal instanceof AbortSignal, true)

  response = await request({ action: 'definition', workspaceId: 'ws', connectionId: 'conn', name: 't', objectType: 'sequence' })
  assert.equal(response.status, 400)
  assert.equal((await response.json()).error.code, 'VALIDATION')
  assert.equal(calls.length, 2)
})

test('service definition resolves databases/schemas and validates routine identities before spawning', async (t) => {
  const { wsA, wsB, operations, service } = await setup(t)
  const mysqlAny = await service.save(wsA.id, null, MYSQL_DRAFT, { password: 'secret-mysql' })
  const mysqlShop = await service.save(wsA.id, null, { ...MYSQL_DRAFT, name: 'MySQL shop', database: 'shop' }, { password: 'secret-shop' })
  const pgDefault = await service.save(wsA.id, null, PG_DRAFT, { password: 'secret-pg' })
  const pgGuide = await service.save(wsA.id, null, { ...PG_DRAFT, name: 'PG guide', database: 'maintenance' }, { password: 'secret-guide' })
  await mkdir(join(wsA.path, 'data'), { recursive: true })
  createSqliteFixture(join(wsA.path, 'data', 'v3.db'))
  const sqlite = await service.save(wsA.id, null, { kind: 'sqlite', name: 'SQLite', sqlitePath: 'data/v3.db' })

  const take = () => operations.at(-1)
  const rejectsWithoutRun = async (operation, check) => {
    const count = operations.length
    await assert.rejects(operation, check)
    assert.equal(operations.length, count, 'rejected definition must not spawn an operation')
  }
  const validation = (error) => error.code === 'VALIDATION' && error.status === 400
  const invalidIdentifier = (error) => error.code === 'INVALID_IDENTIFIER' && error.status === 400
  const invalidOperation = (error) => error.code === 'INVALID_OPERATION' && error.status === 400

  // MySQL database/schema resolution: database ?? schema ?? record.database.
  let result = await service.definition(wsA.id, mysqlShop.id, { name: 'orders', objectType: 'table' })
  let op = take()
  assert.equal(op.kind, 'definition')
  assert.equal(op.driver, 'mysql')
  assert.equal(op.target.database, 'shop')
  assert.deepEqual(optionsWithoutTimeout(op), { name: 'orders', objectType: 'table' })
  assert.equal(op.secrets.password, 'secret-shop')
  assert.equal(Object.hasOwn(op.target, 'password'), false)
  assert.equal(result.connectionId, mysqlShop.id)
  result = await service.definition(wsA.id, mysqlAny.id, { database: 'adhoc', name: 'v', objectType: 'view' })
  op = take()
  assert.equal(op.target.database, 'adhoc')
  assert.deepEqual(optionsWithoutTimeout(op), { name: 'v', objectType: 'view' })
  result = await service.definition(wsA.id, mysqlAny.id, { schema: 'adhoc', name: 'v', objectType: 'view' })
  op = take()
  assert.equal(op.target.database, 'adhoc')
  result = await service.definition(wsA.id, mysqlShop.id, { database: 'shop', schema: 'shop', name: 'p', objectType: 'procedure', identity: 'p' })
  op = take()
  assert.equal(op.target.database, 'shop')
  assert.deepEqual(optionsWithoutTimeout(op), { name: 'p', objectType: 'procedure' })
  await rejectsWithoutRun(() => service.definition(wsA.id, mysqlShop.id, { database: 'a', schema: 'b', name: 't', objectType: 'table' }), invalidIdentifier)
  await rejectsWithoutRun(() => service.definition(wsA.id, mysqlAny.id, { name: 't', objectType: 'table' }), validation)
  for (const objectType of ['materialized_view', 'trigger', 'index']) {
    await rejectsWithoutRun(() => service.definition(wsA.id, mysqlShop.id, { name: 'x', objectType }), invalidOperation)
  }

  // PostgreSQL: schema required; database defaults to the saved guide DB; identity is a numeric oid for routines.
  result = await service.definition(wsA.id, pgGuide.id, { name: 'orders', objectType: 'table', schema: 'public' })
  op = take()
  assert.equal(op.kind, 'definition')
  assert.equal(op.driver, 'postgres')
  assert.equal(op.target.database, 'maintenance')
  assert.deepEqual(optionsWithoutTimeout(op), { name: 'orders', objectType: 'table', schema: 'public' })
  assert.equal(op.secrets.password, 'secret-guide')
  assert.equal(result.connectionId, pgGuide.id)
  result = await service.definition(wsA.id, pgDefault.id, { database: 'reporting', name: 'Sales "Orders"', objectType: 'view', schema: 'Odd "Schema" name' })
  op = take()
  assert.equal(op.target.database, 'reporting')
  assert.deepEqual(optionsWithoutTimeout(op), { name: 'Sales "Orders"', objectType: 'view', schema: 'Odd "Schema" name' })
  result = await service.definition(wsA.id, pgDefault.id, { name: 'f', objectType: 'function', schema: 'public', identity: '16385' })
  op = take()
  assert.equal(op.target.database, 'postgres')
  assert.deepEqual(optionsWithoutTimeout(op), { name: 'f', objectType: 'function', schema: 'public', identity: '16385' })
  await rejectsWithoutRun(() => service.definition(wsA.id, pgDefault.id, { name: 'orders', objectType: 'table' }), validation)
  await rejectsWithoutRun(() => service.definition(wsA.id, pgDefault.id, { name: 'f', objectType: 'function', schema: 'public', identity: 'abc' }), validation)
  await rejectsWithoutRun(() => service.definition(wsA.id, pgDefault.id, { name: 'f', objectType: 'function', schema: 'public', identity: '1; DROP TABLE x' }), validation)
  await rejectsWithoutRun(() => service.definition(wsA.id, pgDefault.id, { name: 'f', objectType: 'procedure', schema: 'public', identity: 42 }), validation)
  await rejectsWithoutRun(() => service.definition(wsA.id, pgDefault.id, { name: 'tr', objectType: 'trigger', schema: 'public' }), invalidOperation)

  // SQLite: main-only database/schema; only table/view/trigger/index definitions.
  result = await service.definition(wsA.id, sqlite.id, { name: 'items', objectType: 'table' })
  op = take()
  assert.equal(op.kind, 'definition')
  assert.equal(op.driver, 'sqlite')
  assert.deepEqual(Object.keys(op.target), ['file'])
  assert.deepEqual(optionsWithoutTimeout(op), { name: 'items', objectType: 'table' })
  assert.equal(result.connectionId, sqlite.id)
  await service.definition(wsA.id, sqlite.id, { database: 'main', schema: 'main', name: 'items', objectType: 'view' })
  op = take()
  assert.deepEqual(optionsWithoutTimeout(op), { name: 'items', objectType: 'view' })
  await rejectsWithoutRun(() => service.definition(wsA.id, sqlite.id, { database: 'temp', name: 'items', objectType: 'table' }), invalidIdentifier)
  await rejectsWithoutRun(() => service.definition(wsA.id, sqlite.id, { schema: 'temp', name: 'items', objectType: 'table' }), invalidIdentifier)
  for (const objectType of ['function', 'procedure', 'materialized_view']) {
    await rejectsWithoutRun(() => service.definition(wsA.id, sqlite.id, { name: 'x', objectType }), invalidOperation)
  }
  await rejectsWithoutRun(() => service.definition(wsA.id, mysqlShop.id, { name: '', objectType: 'table' }), validation)
  await rejectsWithoutRun(() => service.definition(wsA.id, sqlite.id, { name: 'x'.repeat(129), objectType: 'table' }), validation)
  await rejectsWithoutRun(() => service.definition(wsA.id, mysqlShop.id, { name: 'x', objectType: 'sequence' }), validation)
  await rejectsWithoutRun(() => service.definition(wsB.id, mysqlShop.id, { name: 'orders', objectType: 'table' }), (error) => error.code === 'CONNECTION_NOT_FOUND' && error.status === 404)
})

test('object/routine mappings and MySQL session setup statements', () => {
  assert.deepEqual(sessionSetupStatements(10_000), ['SET SESSION autocommit = 1', 'SET SESSION max_execution_time = 10000'])
  assert.equal(sessionSetupStatements(100)[0], 'SET SESSION autocommit = 1')
  assert.equal(sessionSetupStatements(100)[1], 'SET SESSION max_execution_time = 250')
  assert.equal(searchPathStatement('Odd "Schema" name'), 'SET search_path TO "Odd ""Schema"" name"')

  assert.deepEqual(mysqlObjects([{ name: 't', tableType: 'BASE TABLE' }, { name: 'v', tableType: 'VIEW' }]).tables, [
    { name: 't', type: 'table' }, { name: 'v', type: 'view' },
  ])
  const mysqlRoutineRows = [
    { name: 'fn', routineType: 'FUNCTION', returnType: 'int' },
    { name: 'proc', routineType: 'PROCEDURE', returnType: null },
  ]
  assert.deepEqual(mysqlRoutines(mysqlRoutineRows).routines, [
    { name: 'fn', type: 'function', signature: 'fn', identity: 'fn', returnType: 'int' },
    { name: 'proc', type: 'procedure', signature: 'proc', identity: 'proc' },
  ])
  assert.equal(mysqlRoutines(mysqlRoutineRows).routinesTruncated, false)
  const manyMysqlRoutines = mysqlRoutines(Array.from({ length: 1001 }, (_, index) => ({ name: 'r' + index, routineType: 'FUNCTION', returnType: 'int' })))
  assert.equal(manyMysqlRoutines.routines.length, 1000)
  assert.equal(manyMysqlRoutines.routinesTruncated, true)

  assert.deepEqual(pgObjects([
    { name: 't', type: 'table' }, { name: 'v', type: 'view' }, { name: 'm', type: 'materialized_view' }, { name: 'f', type: 'foreign_table' }, { name: 'rawm', relkind: 'm' },
  ]).tables, [
    { name: 't', type: 'table' }, { name: 'v', type: 'view' }, { name: 'm', type: 'materialized_view' }, { name: 'f', type: 'foreign_table' }, { name: 'rawm', type: 'materialized_view' },
  ])
  const pgRoutineRows = [
    { identity: '11', name: 'fn', routineType: 'function', signature: 'fn(integer)', returnType: 'integer', language: 'sql' },
    { identity: '12', name: 'proc', routineType: 'procedure', signature: 'proc(integer)', returnType: null, language: 'plpgsql' },
  ]
  assert.deepEqual(pgRoutines(pgRoutineRows).routines, [
    { name: 'fn', type: 'function', signature: 'fn(integer)', identity: '11', returnType: 'integer', language: 'sql' },
    { name: 'proc', type: 'procedure', signature: 'proc(integer)', identity: '12', language: 'plpgsql' },
  ])
  assert.equal(pgRoutines(pgRoutineRows).routinesTruncated, false)
  const manyPgRoutines = pgRoutines(Array.from({ length: 1001 }, (_, index) => ({ identity: String(index + 1), name: 'f' + index, routineType: 'function', signature: 'f' + index + '()', returnType: 'integer', language: 'sql' })))
  assert.equal(manyPgRoutines.routines.length, 1000)
  assert.equal(manyPgRoutines.routinesTruncated, true)
})

test('definition works end to end on real SQLite files and over the HTTP route', async (t) => {
  const root = await makeTemp(t)
  const wsA = await makeWorkspace(t, root, 'workspace-a')
  const wsB = await makeWorkspace(t, root, 'workspace-b')
  const service = createWorkbenchService({
    workspaceRegistry: registryFor([wsA, wsB]),
    dataDirectory: join(root, 'plugin-data'),
  })
  t.after(async () => { await service.dispose() })
  const { mkdir: makeDir } = await import('node:fs/promises')
  await makeDir(join(wsA.path, 'data'), { recursive: true })
  createSqliteFixture(join(wsA.path, 'data', 'synthetic.db'))
  const saved = await service.save(wsA.id, null, { kind: 'sqlite', name: 'Synthetic', sqlitePath: 'data/synthetic.db' })

  await service.query(wsA.id, saved.id, { sql: 'CREATE INDEX items_name_idx ON items(name)' })
  await service.query(wsA.id, saved.id, { sql: 'CREATE TRIGGER items_touch AFTER UPDATE ON items BEGIN UPDATE items SET active = active WHERE id = new.id; END' })

  let definition = await service.definition(wsA.id, saved.id, { name: 'items', objectType: 'table' })
  assert.equal(definition.kind, 'sqlite')
  assert.equal(definition.database, 'main')
  assert.equal(definition.schema, 'main')
  assert.equal(definition.objectType, 'table')
  assert.equal(definition.name, 'items')
  assert.equal(definition.connectionId, saved.id)
  assert.match(definition.sql, /^CREATE TABLE items/)
  assert.equal(typeof definition.durationMs, 'number')
  assert.equal(Object.hasOwn(definition, 'readOnly'), false)

  definition = await service.definition(wsA.id, saved.id, { name: 'item_names', objectType: 'view' })
  assert.match(definition.sql, /^CREATE VIEW item_names/)
  definition = await service.definition(wsA.id, saved.id, { name: 'items_touch', objectType: 'trigger' })
  assert.match(definition.sql, /^CREATE TRIGGER items_touch/)
  definition = await service.definition(wsA.id, saved.id, { name: 'items_name_idx', objectType: 'index' })
  assert.match(definition.sql, /^CREATE INDEX items_name_idx/)

  // Case-insensitive lookup, matching SQLite object-name rules.
  definition = await service.definition(wsA.id, saved.id, { name: 'ITEMS', objectType: 'table' })
  assert.equal(definition.name, 'ITEMS')
  assert.match(definition.sql, /^CREATE TABLE items/)

  await assert.rejects(() => service.definition(wsA.id, saved.id, { name: 'missing', objectType: 'table' }), (error) => error.code === 'DB_OBJECT_NOT_FOUND' && error.status === 404)
  await assert.rejects(() => service.definition(wsA.id, saved.id, { name: 'items', objectType: 'view' }), (error) => error.code === 'DB_OBJECT_NOT_FOUND')
  for (const objectType of ['function', 'procedure', 'materialized_view']) {
    await assert.rejects(() => service.definition(wsA.id, saved.id, { name: 'items', objectType }), (error) => error.code === 'INVALID_OPERATION' && error.status === 400)
  }
  await assert.rejects(() => service.definition(wsB.id, saved.id, { name: 'items', objectType: 'table' }), (error) => error.code === 'CONNECTION_NOT_FOUND')

  // HTTP route reaches the real service.
  const request = (body) => handleApiRequest(new Request('http://127.0.0.1/api/dbWorkbench', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), service)
  let response = await request({ action: 'definition', workspaceId: wsA.id, connectionId: saved.id, name: 'items', objectType: 'table' })
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.ok, true)
  assert.match(payload.data.sql, /^CREATE TABLE items/)
  assert.equal(payload.data.connectionId, saved.id)
  assert.ok(!JSON.stringify(payload).includes('password'))
  response = await request({ action: 'definition', workspaceId: wsA.id, connectionId: saved.id, name: 'items', objectType: 'table', extra: true })
  assert.equal(response.status, 400)
  assert.equal((await response.json()).error.code, 'VALIDATION')
  response = await request({ action: 'definition', workspaceId: wsA.id, connectionId: saved.id, name: 'missing', objectType: 'table' })
  assert.equal(response.status, 404)
  assert.equal((await response.json()).error.code, 'DB_OBJECT_NOT_FOUND')
  assert.ok(root)
})

test('MySQL driver: explicit session autocommit, CALL drain/aggregation and ResultSetHeader metadata (fake mysql2 connection)', async (t) => {
  const originalCreateConnection = mysql.createConnection
  const instances = []
  const callbackQueries = []
  const streamSpecs = new Map()
  mysql.createConnection = (config) => {
    const connection = new EventEmitter()
    const instance = { config, destroyed: false, streamEnded: false, destroyedEarly: false }
    instances.push(instance)
    connection.connect = (cb) => process.nextTick(() => cb(null))
    connection.destroy = () => {
      instance.destroyed = true
      if (!instance.streamEnded) instance.destroyedEarly = true
    }
    connection.query = (first, values, cb) => {
      if (typeof first === 'object' && first !== null) {
        const stream = new EventEmitter()
        stream.once('end', () => { instance.streamEnded = true })
        const events = streamSpecs.get(first.sql) ?? []
        process.nextTick(() => {
          for (const [event, payload] of events) stream.emit(event, payload)
          stream.emit('end')
        })
        return stream
      }
      if (typeof values === 'function') {
        cb = values
        values = undefined
      }
      callbackQueries.push(first)
      process.nextTick(() => {
        if (first === 'SELECT VERSION() AS version') cb(null, [{ version: '8.0.36-fake' }], [])
        else cb(null, [], [])
      })
      return undefined
    }
    return connection
  }
  t.after(() => { mysql.createConnection = originalCreateConnection })

  const target = { kind: 'mysql', host: 'mysql.example', port: 3306, username: 'reader', sslMode: 'disable' }
  const secrets = { password: 'pw' }

  streamSpecs.set('CALL refresh_cache(1)', [
    ['fields', [{ name: 'id' }, { name: 'name' }]],
    ['result', [1, 'a']],
    ['result', [2, 'b']],
    ['result', [3, 'c']],
    ['fields', [{ name: 'note' }]],
    ['result', ['second-set-row']],
    ['fields', undefined],
    ['result', { affectedRows: 4, insertId: 0, warningStatus: 2 }],
    ['fields', undefined],
    ['result', { affectedRows: 3, insertId: 7, warningStatus: 1 }],
  ])
  const call = await runOperation({
    driver: 'mysql',
    kind: 'query',
    target,
    secrets,
    options: { sql: 'CALL refresh_cache(1)', maxRows: 1, timeoutMs: 9_000 },
  })
  assert.equal(call.ok, true)
  const callResult = call.data
  assert.equal(callResult.command, 'CALL')
  assert.equal(callResult.hasResultSet, true)
  assert.deepEqual(callResult.columns, [{ name: 'id' }, { name: 'name' }])
  assert.deepEqual(callResult.rows, [[1, 'a']])
  assert.equal(callResult.rowCount, 1)
  assert.equal(callResult.truncated, true)
  assert.equal(callResult.affectedRows, 7)
  assert.equal(callResult.insertId, 7)
  assert.equal(callResult.warningCount, 3)
  assert.equal(callResult.resultSetCount, 4)
  assert.equal(Object.hasOwn(callResult, 'readOnly'), false)
  assert.ok(!callResult.rows.some((row) => !Array.isArray(row)), 'no ResultSetHeader appears in rows')
  assert.equal(instances[0].destroyedEarly, false, 'connection must drain to end before destroy')
  assert.equal(instances[0].config.multipleStatements, false)
  assert.deepEqual(callbackQueries, ['SET SESSION autocommit = 1', 'SET SESSION max_execution_time = 9000'])
  assert.ok(!callbackQueries.some((sql) => /READ ONLY|transaction_read_only|START TRANSACTION/i.test(sql)))
  assert.equal(instances[0].destroyed, true)

  streamSpecs.clear()
  instances.length = 0
  callbackQueries.length = 0
  streamSpecs.set("INSERT INTO t(a) VALUES (1)", [
    ['fields', undefined],
    ['result', { affectedRows: 1, insertId: 42, warningStatus: 0 }],
  ])
  const inserted = await runOperation({
    driver: 'mysql',
    kind: 'query',
    target,
    secrets,
    options: { sql: 'INSERT INTO t(a) VALUES (1)', maxRows: 50, timeoutMs: 9_000 },
  })
  assert.equal(inserted.ok, true)
  assert.equal(inserted.data.command, 'INSERT')
  assert.equal(inserted.data.hasResultSet, false)
  assert.deepEqual(inserted.data.columns, [])
  assert.deepEqual(inserted.data.rows, [])
  assert.equal(inserted.data.rowCount, 0)
  assert.equal(inserted.data.affectedRows, 1)
  assert.equal(inserted.data.insertId, 42)
  assert.equal(inserted.data.warningCount, 0)
  assert.equal(inserted.data.resultSetCount, 1)
  assert.equal(instances[0].destroyedEarly, false)

  streamSpecs.clear()
  instances.length = 0
  callbackQueries.length = 0
  const tested = await runOperation({ driver: 'mysql', kind: 'test', target, secrets, options: { timeoutMs: 9_000 } })
  assert.equal(tested.ok, true)
  assert.equal(tested.data.serverVersion, 'MySQL 8.0.36-fake')
  assert.equal(Object.hasOwn(tested.data, 'readOnly'), false)
  assert.deepEqual(callbackQueries, ['SET SESSION autocommit = 1', 'SET SESSION max_execution_time = 9000', 'SELECT VERSION() AS version'])
})

test('MySQL SHOW CREATE distinguishes forbidden routine DDL from a missing object', () => {
  // MySQL returns an existing row with a NULL Create Function/Procedure field
  // when the account lacks body visibility (not DEFINER and no SHOW_ROUTINE).
  assert.deepEqual(mysqlShowCreateOutcome({ Function: 'double_it', 'Create Function': null }, 'function'), { status: 'forbidden' })
  assert.deepEqual(mysqlShowCreateOutcome({ Procedure: 'secret', 'Create Procedure': null }, 'procedure'), { status: 'forbidden' })
  assert.deepEqual(mysqlShowCreateOutcome({ Function: 'empty', 'Create Function': '' }, 'function'), { status: 'forbidden' })
  assert.deepEqual(mysqlShowCreateOutcome(null, 'function'), { status: 'missing' })
  assert.deepEqual(mysqlShowCreateOutcome(undefined, 'procedure'), { status: 'missing' })
  assert.deepEqual(mysqlShowCreateOutcome({ Table: 't' }, 'table'), { status: 'forbidden' })
  assert.deepEqual(mysqlShowCreateOutcome({ Function: 'x', 'create function': 'CREATE FUNCTION x() RETURNS int RETURN 1' }, 'function'), { status: 'ok', sql: 'CREATE FUNCTION x() RETURNS int RETURN 1' })
  assert.deepEqual(mysqlShowCreateOutcome({ 'Create View': 'CREATE VIEW v AS SELECT 1' }, 'view'), { status: 'ok', sql: 'CREATE VIEW v AS SELECT 1' })
})
