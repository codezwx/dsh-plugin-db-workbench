import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import mysql from 'mysql2'
import pg from 'pg'
import { handleApiRequest, validateRequest } from '../lib/api.js'
import { WorkbenchError } from '../lib/errors.js'
import {
  columnMetadataFromRows as pgColumnMetadataRows,
  runPostgres,
} from '../lib/postgres-driver.js'
import { runMysql, sessionSetupStatements } from '../lib/mysql-driver.js'
import { createWorkbenchService } from '../lib/service.js'
import {
  MutationOutcomeError,
  applyPreparedOperations,
  buildDeleteStatement,
  buildInsertStatement,
  buildMysqlEdit,
  buildPostgresEdit,
  buildSelectForUpdateStatement,
  buildSqliteEdit,
  buildUpdateStatement,
  canonicalDecimal,
  cellMatchesWire,
  normalizeMutateOperations,
  prepareMutationOperations,
  wireToParam,
} from '../lib/table-mutation.js'
import { MAX_TABLE_COLUMNS } from '../lib/table-query.js'
import { makeTemp, makeWorkspace, registryFor } from './helpers.js'

const WS = 'ws-backend-v5'
const CONN = '00000000-0000-4000-8000-000000000005'
const num = (value) => ({ kind: 'number', value })
const text = (value) => ({ kind: 'text', value })
const bool = (value) => ({ kind: 'boolean', value })
const nul = Object.freeze({ kind: 'null' })
const dflt = Object.freeze({ kind: 'default' })
const wire = (v) => v
const MYSQL_TARGET = { kind: 'mysql', host: 'mysql.example', port: 3306, username: 'writer', sslMode: 'disable', database: 'shop' }
const PG_TARGET = { kind: 'postgres', host: 'pg.example', port: 5432, username: 'writer', sslMode: 'disable', database: 'app' }
const MYSQL_DRAFT = { kind: 'mysql', name: 'MySQL', host: 'mysql.example', port: 3306, username: 'writer', sslMode: 'disable' }
const PG_DRAFT = { kind: 'postgres', name: 'PostgreSQL', host: 'pg.example', port: 5432, username: 'writer', sslMode: 'disable' }

function baseRequest(extra = {}) {
  return { action: 'mutateTable', workspaceId: WS, connectionId: CONN, schema: 'shop', table: 'orders', ...extra }
}

function rejectsWith(fn, code, messagePattern = undefined) {
  return assert.rejects(async () => fn(), (error) => {
    assert.equal(error.code, code)
    if (messagePattern !== undefined) assert.match(error.message, messagePattern)
    return true
  })
}

async function rejectsUnsupported(fn, reason) {
  await assert.rejects(async () => fn(), (error) => {
    assert.equal(error.code, 'EDIT_UNSUPPORTED')
    assert.equal(error.status, 409)
    assert.equal(error.details?.reason, reason)
    return true
  })
}

// ---------------------------------------------------------------------------
// Pure validation and capability/schema helpers
// ---------------------------------------------------------------------------

test('mutateTable API validation is strict, bounded and preserves wire values', () => {
  const minimal = validateRequest({ ...baseRequest(), operations: [{ op: 'insert', values: {} }] })
  assert.deepEqual(minimal, {
    action: 'mutateTable', workspaceId: WS, connectionId: CONN, schema: 'shop', table: 'orders',
    operations: [{ op: 'insert', values: {} }],
  })
  assert.deepEqual(
    validateRequest({
      ...baseRequest({ database: 'shop' }),
      operations: [
        { op: 'delete', key: { id: num('1') }, original: { id: num('1'), label: nul } },
        { op: 'update', key: { id: num('2') }, changes: { label: text("O'Brien"), active: bool(true), count: num('9007199254740993') }, original: { label: text('old'), active: nul, count: num('+0001.500') } },
        { op: 'insert', values: { label: text(''), active: dflt, count: nul } },
      ],
    }).operations.map((op) => op.op),
    ['delete', 'update', 'insert'],
  )

  // Exact request fields only.
  assert.throws(() => validateRequest({ ...baseRequest(), operations: [{ op: 'insert', values: {} }], sql: 'DELETE FROM orders' }), /Unexpected field "sql"/)
  assert.throws(() => validateRequest({ ...baseRequest(), operations: [{ op: 'insert', values: {} }], limit: 5 }), /Unexpected field "limit"/)
  assert.throws(() => validateRequest({ ...baseRequest({ workspaceId: '' }), operations: [{ op: 'insert', values: {} }] }), /workspaceId is required/)
  assert.throws(() => validateRequest({ ...baseRequest({ connectionId: undefined }), operations: [{ op: 'insert', values: {} }] }), /connectionId is required/)
  assert.throws(() => validateRequest({ ...baseRequest({ database: '' }), operations: [{ op: 'insert', values: {} }] }), /database is invalid/)
  for (const bad of [undefined, null, 5, {}, '']) {
    assert.throws(() => validateRequest({ ...baseRequest({ schema: bad }), operations: [{ op: 'insert', values: {} }] }), /schema is (required|invalid)/)
    assert.throws(() => validateRequest({ ...baseRequest({ table: bad }), operations: [{ op: 'insert', values: {} }] }), /table is (required|invalid)/)
  }
  for (const bad of [undefined, null, {}, 'x']) {
    assert.throws(() => validateRequest({ ...baseRequest({ operations: bad }) }), /operations must be an array/)
  }
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [] }) }), /between 1 and 200/)
  assert.throws(() => validateRequest({
    ...baseRequest({ operations: Array.from({ length: 201 }, () => ({ op: 'insert', values: {} })) }),
  }), /between 1 and 200/)

  // Operation-level strict shapes.
  for (const op of [null, 5, [], 'insert', {}]) {
    assert.throws(() => validateRequest({ ...baseRequest({ operations: [op] }) }), /must be an object|op is invalid/)
  }
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'upsert', values: {} }] }) }), /op is invalid/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'insert', values: {}, sql: 'x' }] }) }), /Unexpected field "sql"/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'insert' }] }) }), /values must be an object/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'insert', values: [] }] }) }), /values must be an object/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'insert', values: { a: wire({ kind: 'null', value: null }) } }] }) }), /only "kind"/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'insert', values: { a: wire({ kind: 'default', extra: 1 }) } }] }) }), /only "kind"/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'update', key: { id: num('1') }, changes: {}, original: {} }] }) }), /changes must contain between 1 and 512/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'update', key: {}, changes: { a: text('x') }, original: { a: text('y') } }] }) }), /key must contain between 1 and 512/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'update', key: { id: num('1') }, changes: { a: text('x') }, original: { b: text('y') } }] }) }), /exactly the same columns as changes/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'update', key: { id: num('1') }, changes: { a: text('x'), b: text('y') }, original: { a: text('z') } }] }) }), /exactly the same columns as changes/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'delete', key: {}, original: {} }] }) }), /key must contain between 1 and 512/)

  // Default/null are not valid keys; default is not a valid original value.
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'update', key: { id: dflt }, changes: { a: text('x') }, original: { a: text('y') } }] }) }), /key\.id cannot be a default/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'delete', key: { id: nul }, original: {} }] }) }), /key\.id cannot be null/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'delete', key: { id: num('1') }, original: { a: dflt } }] }) }), /original\.a cannot be a default/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'insert', values: { a: undefined } }] }) }), /wire value object/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'insert', values: { '': text('x') } }] }) }), /column identifier/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'insert', values: { ['bad\0col']: text('x') } }] }) }), /column identifier/)
  assert.throws(() => validateRequest({ ...baseRequest({ operations: [{ op: 'insert', values: { ['c'.repeat(513)]: text('x') } }] }) }), /column identifier/)

  // WireValue tagged union and numeric/text bounds.
  const validWires = [nul, dflt, text(''), text('a'.repeat(100_000)), num('0'), num('-0'), num('+12.50'), num('007'), num('1'.repeat(1_000)), bool(true), bool(false)]
  for (const value of validWires) {
    assert.doesNotThrow(() => validateRequest({ ...baseRequest({ operations: [{ op: 'insert', values: { c: value } }] }) }))
  }
  const invalidWires = [
    null, 5, [], {}, { kind: 'raw' }, { kind: 'text' }, { kind: 'text', value: 5 }, { kind: 'text', value: 'a'.repeat(100_001) },
    { kind: 'text', value: 'x', extra: true }, { kind: 'number', value: 5 }, { kind: 'number', value: '' },
    { kind: 'number', value: 'NaN' }, { kind: 'number', value: 'Infinity' }, { kind: 'number', value: '-Infinity' },
    { kind: 'number', value: '1e3' }, { kind: 'number', value: '1E3' }, { kind: 'number', value: '.5' }, { kind: 'number', value: '1.' },
    { kind: 'number', value: '+' }, { kind: 'number', value: '-' }, { kind: 'number', value: ' 1' }, { kind: 'number', value: '1 ' },
    { kind: 'number', value: '0x10' }, { kind: 'number', value: '1_000' }, { kind: 'number', value: '1,000' },
    { kind: 'number', value: '1'.repeat(1_001) }, { kind: 'boolean', value: 1 }, { kind: 'boolean', value: 'true' },
    { kind: 'boolean' }, { kind: 'null', value: null, x: 1 },
  ]
  for (const value of invalidWires) {
    assert.throws(
      () => validateRequest({ ...baseRequest({ operations: [{ op: 'insert', values: { c: value } }] }) }),
      /wire value|kind|value|only "kind"/,
      JSON.stringify(value).slice(0, 100),
    )
  }
  assert.throws(() => validateRequest({
    ...baseRequest({ operations: [{ op: 'insert', values: Object.fromEntries(Array.from({ length: 513 }, (_, i) => ['c' + i, nul])) }] }),
  }), /between 0 and 512/)
  assert.throws(() => validateRequest({
    ...baseRequest({ operations: [{ op: 'update', key: { id: num('1') }, changes: Object.fromEntries(Array.from({ length: 513 }, (_, i) => ['c' + i, nul])), original: Object.fromEntries(Array.from({ length: 513 }, (_, i) => ['c' + i, nul])) }] }),
  }), /between 1 and 512/)
  assert.throws(() => validateRequest({
    ...baseRequest({ operations: [{ op: 'delete', key: { id: num('1') }, original: Object.fromEntries(Array.from({ length: 513 }, (_, i) => ['c' + i, nul])) }] }),
  }), /between 0 and 512/)

  // Duplicate update/delete targets are refused; inserts may repeat a key for DB constraints.
  assert.throws(() => validateRequest({
    ...baseRequest({ operations: [
      { op: 'update', key: { id: num('1'), name: text('a') }, changes: { v: text('1') }, original: { v: text('0') } },
      { op: 'delete', key: { name: text('a'), id: num('01') }, original: {} },
    ] }),
  }), /targets the same row key/)
  assert.throws(() => validateRequest({
    ...baseRequest({ operations: [
      { op: 'update', key: { id: num('1') }, changes: { v: text('1') }, original: { v: text('0') } },
      { op: 'update', key: { id: num('1.0') }, changes: { v: text('2') }, original: { v: text('1') } },
    ] }),
  }), /targets the same row key/)
  assert.doesNotThrow(() => validateRequest({
    ...baseRequest({ operations: [
      { op: 'insert', values: { id: num('1') } },
      { op: 'insert', values: { id: num('1') } },
      { op: 'update', key: { id: num('2') }, changes: { v: text('2') }, original: { v: text('1') } },
    ] }),
  }))

  // A column named __proto__ is a legitimate own data key, never a prototype mutation.
  const special = JSON.parse('{"op":"insert","values":{"__proto__":{"kind":"text","value":"safe"},"constructor":{"kind":"null"}}}')
  const parsedSpecial = validateRequest({ ...baseRequest({ operations: [special] }) })
  assert.equal(Object.hasOwn(parsedSpecial.operations[0].values, '__proto__'), true)
  assert.deepEqual(parsedSpecial.operations[0].values['__proto__'], { kind: 'text', value: 'safe' })
  assert.equal(Object.getPrototypeOf(parsedSpecial.operations[0].values), Object.prototype)
  assert.equal(({}).polluted, undefined)
})

test('canonical decimal and strict cell comparison are lossless and type-aware', () => {
  assert.equal(canonicalDecimal('+0012.5000'), '12.5')
  assert.equal(canonicalDecimal('-0.000'), '0')
  assert.equal(canonicalDecimal('0'), '0')
  assert.equal(canonicalDecimal(0n), '0')
  assert.equal(canonicalDecimal(-0), '0')
  assert.equal(canonicalDecimal(42), '42')
  assert.equal(canonicalDecimal('1e-7'), '0.0000001')
  assert.equal(canonicalDecimal(1e-7), '0.0000001')
  assert.equal(canonicalDecimal(1.5e-7), '0.00000015')
  assert.equal(canonicalDecimal(1e21), '1000000000000000000000')
  assert.equal(canonicalDecimal(1.25e2), '125')
  assert.equal(canonicalDecimal(-2.5e-3), '-0.0025')
  assert.equal(canonicalDecimal(9007199254740993n), '9007199254740993')
  for (const bad of [NaN, Infinity, -Infinity, 'NaN', 'Infinity', '1e', 'e3', '1e100000', 'abc', '', ' 1', '1 ', null, undefined, {}, []]) {
    assert.equal(canonicalDecimal(bad), null, String(bad))
  }

  // NULL is distinct from empty string, zero and false.
  assert.equal(cellMatchesWire(null, nul), true)
  assert.equal(cellMatchesWire(undefined, nul), false)
  assert.equal(cellMatchesWire('', nul), false)
  assert.equal(cellMatchesWire(null, text('')), false)
  assert.equal(cellMatchesWire(null, num('0')), false)
  assert.equal(cellMatchesWire(null, bool(false)), false)

  // Exact bigints/decimals: strings, bigints and finite JS numbers compare by canonical decimal.
  assert.equal(cellMatchesWire(9007199254740993n, num('9007199254740993')), true)
  assert.equal(cellMatchesWire('9007199254740993', num('9007199254740993.0')), true)
  assert.equal(cellMatchesWire('1.50', num('1.5')), true)
  assert.equal(cellMatchesWire(42, num('42')), true)
  assert.equal(cellMatchesWire('42', num('42')), true)
  assert.equal(cellMatchesWire(1e-7, num('0.0000001')), true)
  assert.equal(cellMatchesWire(1e21, num('1000000000000000000000')), true)
  assert.equal(cellMatchesWire(1.5e-7, num('0.00000015')), true)
  assert.equal(cellMatchesWire(9007199254740992, num('9007199254740993')), false)
  assert.equal(cellMatchesWire(' 42', num('42')), false)
  assert.equal(cellMatchesWire('42 ', num('42')), false)
  assert.equal(cellMatchesWire('abc', num('42')), false)
  assert.equal(cellMatchesWire(0.30000000000000004, num('0.3')), false)
  assert.equal(cellMatchesWire('1e-7', num('0.0000001')), true, 'driver numeric strings with exponent still compare by exact decimal value')
  assert.equal(cellMatchesWire(true, num('1')), false)

  // Booleans by identity; strings byte-exact (no trim/case-fold).
  assert.equal(cellMatchesWire(true, bool(true)), true)
  assert.equal(cellMatchesWire(false, bool(false)), true)
  assert.equal(cellMatchesWire(1, bool(true)), false)
  assert.equal(cellMatchesWire('true', bool(true)), false)
  assert.equal(cellMatchesWire('alpha', text('alpha')), true)
  assert.equal(cellMatchesWire('Alpha', text('alpha')), false)
  assert.equal(cellMatchesWire('alpha ', text('alpha')), false)
  assert.equal(cellMatchesWire('alpha', text('Alpha')), false)
  assert.equal(cellMatchesWire(42, text('42')), false)
  assert.equal(cellMatchesWire(42n, text('42')), false)

  // Date objects are conservatively rejected: pg's millisecond Date can lose
  // microseconds, so it cannot prove an exact snapshot even against ISO text.
  const instant = '2024-01-02T03:04:05.678Z'
  assert.equal(cellMatchesWire(new Date(instant), text(instant)), false)
  assert.equal(cellMatchesWire(new Date(instant), num(String(new Date(instant).getTime()))), false)
  assert.equal(cellMatchesWire(new Date(instant), text('2024-01-02 03:04:05')), false)
  assert.equal(cellMatchesWire(new Date('invalid'), text('Invalid Date')), false)
  assert.equal(cellMatchesWire(Buffer.from('abc'), text('abc')), false)
  assert.equal(cellMatchesWire(Buffer.from('abc'), text('0x616263 [BLOB 3 bytes]')), false)
  assert.equal(cellMatchesWire({ a: 1 }, text('{"a":1}')), false)
  assert.equal(cellMatchesWire([1], text('[1]')), false)
  assert.equal(cellMatchesWire('anything', dflt), false)
  assert.equal(cellMatchesWire(undefined, undefined), false)
})

test('SQL builders quote catalog identifiers and bind every value with dialect placeholders', () => {
  const weirdSchema = 'sh op'
  const weirdTable = 'we"ird`'
  const entries = [
    { name: 'na`me', value: text("O'Brien\\tail") },
    { name: 'qty', value: num('9007199254740993') },
    { name: 'ratio', value: num('1.2500') },
    { name: 'ok', value: bool(true) },
    { name: 'nothing', value: nul },
  ]
  assert.equal(wireToParam('sqlite', num('9007199254740993')), 9007199254740993n)
  assert.equal(wireToParam('sqlite', num('1.2500')), '1.2500')
  assert.equal(wireToParam('sqlite', bool(true)), 1)
  assert.equal(wireToParam('sqlite', bool(false)), 0)
  assert.equal(wireToParam('sqlite', num('999999999999999999999999999999')), '999999999999999999999999999999')
  assert.equal(wireToParam('mysql', num('9007199254740993')), '9007199254740993')
  assert.equal(wireToParam('postgres', bool(false)), false)
  assert.throws(() => wireToParam('sqlite', dflt))
  assert.throws(() => wireToParam('oracle', nul))

  const mysqlInsert = buildInsertStatement('mysql', weirdSchema, weirdTable, entries)
  assert.equal(mysqlInsert.sql, 'INSERT INTO `sh op`.`we"ird``` (`na``me`, `qty`, `ratio`, `ok`, `nothing`) VALUES (?, ?, ?, ?, ?)')
  assert.deepEqual(mysqlInsert.params, ["O'Brien\\tail", '9007199254740993', '1.2500', true, null])
  assert.ok(!mysqlInsert.sql.includes("O'Brien") && !mysqlInsert.sql.includes('9007199254740993') && !mysqlInsert.sql.includes('1.2500'))
  assert.deepEqual(buildInsertStatement('mysql', weirdSchema, weirdTable, []), { sql: 'INSERT INTO `sh op`.`we"ird``` () VALUES ()', params: [] })
  assert.deepEqual(buildInsertStatement('postgres', weirdSchema, weirdTable, []), { sql: 'INSERT INTO "sh op"."we""ird`" DEFAULT VALUES', params: [] })
  assert.deepEqual(buildInsertStatement('sqlite', 'main', weirdTable, []), { sql: 'INSERT INTO "main"."we""ird`" DEFAULT VALUES', params: [] })

  const pgInsert = buildInsertStatement('postgres', weirdSchema, weirdTable, entries)
  assert.equal(pgInsert.sql, 'INSERT INTO "sh op"."we""ird`" ("na`me", "qty", "ratio", "ok", "nothing") VALUES ($1, $2, $3, $4, $5)')
  assert.deepEqual(pgInsert.params, ["O'Brien\\tail", '9007199254740993', '1.2500', true, null])
  const sqliteInsert = buildInsertStatement('sqlite', 'main', 'items', entries)
  assert.equal(sqliteInsert.sql, 'INSERT INTO "main"."items" ("na`me", "qty", "ratio", "ok", "nothing") VALUES (?, ?, ?, ?, ?)')
  assert.deepEqual(sqliteInsert.params, ["O'Brien\\tail", 9007199254740993n, '1.2500', 1, null])

  const keyEntries = [['id', num('42')], ['code', text("x' OR 1=1 --")]]
  const mysqlSelect = buildSelectForUpdateStatement('mysql', 'shop', 'orders', ['id', 'name'], keyEntries)
  assert.equal(mysqlSelect.sql, 'SELECT `id`, `name` FROM `shop`.`orders` WHERE `id` = ? AND `code` = ? LIMIT 2 FOR UPDATE')
  assert.deepEqual(mysqlSelect.params, ['42', "x' OR 1=1 --"])
  const pgSelect = buildSelectForUpdateStatement('postgres', 'public', 'orders', ['id', 'name'], keyEntries)
  assert.equal(pgSelect.sql, 'SELECT "id", "name" FROM "public"."orders" WHERE "id" = $1 AND "code" = $2 LIMIT 2 FOR UPDATE')
  assert.deepEqual(pgSelect.params, ['42', "x' OR 1=1 --"])
  const sqliteSelect = buildSelectForUpdateStatement('sqlite', 'main', 'orders', ['id', 'name'], keyEntries)
  assert.equal(sqliteSelect.sql, 'SELECT "id", "name" FROM "main"."orders" WHERE "id" = ? AND "code" = ? LIMIT 2')
  assert.deepEqual(sqliteSelect.params, [42n, "x' OR 1=1 --"])
  assert.throws(() => buildSelectForUpdateStatement('postgres', 'public', 'orders', ['id'], [['id', nul]]))

  const changes = [{ name: 'name', value: text('new') }, { name: 'note', value: dflt }, { name: 'qty', value: nul }]
  const mysqlUpdate = buildUpdateStatement('mysql', 'shop', 'orders', changes, [['id', num('42')]])
  assert.equal(mysqlUpdate.sql, 'UPDATE `shop`.`orders` SET `name` = ?, `note` = DEFAULT, `qty` = ? WHERE `id` = ?')
  assert.deepEqual(mysqlUpdate.params, ['new', null, '42'])
  const pgUpdate = buildUpdateStatement('postgres', 'public', 'orders', changes, [['id', num('42')]])
  assert.equal(pgUpdate.sql, 'UPDATE "public"."orders" SET "name" = $1, "note" = DEFAULT, "qty" = $2 WHERE "id" = $3')
  assert.deepEqual(pgUpdate.params, ['new', null, '42'])
  const sqliteUpdate = buildUpdateStatement('sqlite', 'main', 'orders', changes.slice(0, 1), [['id', num('42')]])
  assert.equal(sqliteUpdate.sql, 'UPDATE "main"."orders" SET "name" = ? WHERE "id" = ?')
  assert.deepEqual(sqliteUpdate.params, ['new', 42n])
  assert.throws(() => buildUpdateStatement('sqlite', 'main', 'orders', [changes[1]], [['id', num('42')]]), /DEFAULT/)
  const mysqlDelete = buildDeleteStatement('mysql', 'shop', 'orders', [['id', num('42')]])
  assert.equal(mysqlDelete.sql, 'DELETE FROM `shop`.`orders` WHERE `id` = ?')
  assert.deepEqual(mysqlDelete.params, ['42'])
  assert.equal(buildDeleteStatement('postgres', 'public', 'orders', [['id', num('42')]]).sql, 'DELETE FROM "public"."orders" WHERE "id" = $1')
  assert.equal(buildDeleteStatement('sqlite', 'main', 'orders', [['id', num('42')]]).sql, 'DELETE FROM "main"."orders" WHERE "id" = ?')
})

// ---------------------------------------------------------------------------
// Edit metadata builders (pure)
// ---------------------------------------------------------------------------

function mysqlRow(overrides) {
  return {
    tableSchema: 'shop', tableName: 'orders', tableType: 'BASE TABLE', engine: 'InnoDB',
    name: 'id', type: 'int', nullable: 'NO', columnKey: '', extra: '', generationExpression: '',
    columnDefault: null, pkOrd: null, ...overrides,
  }
}

test('MySQL edit metadata uses only real PRIMARY KEY rows, transactional engines and base tables', () => {
  const rows = [
    mysqlRow({ name: 'code', columnKey: 'MUL' }),
    mysqlRow({ name: 'uniq_not_pk', columnKey: 'PRI', pkOrd: null }), // UNIQUE NOT NULL is reported PRI by COLUMN_KEY
    mysqlRow({ name: 'b', columnKey: 'PRI', pkOrd: '2', nullable: 'YES' }),
    mysqlRow({ name: 'a', columnKey: 'PRI', pkOrd: '1', columnDefault: 'seed' }),
    mysqlRow({ name: 'g', columnKey: '', pkOrd: null, extra: 'STORED GENERATED', generationExpression: '`b` + 1' }),
    mysqlRow({ name: 'virt', pkOrd: null, extra: 'VIRTUAL GENERATED', generationExpression: '' }),
    mysqlRow({ name: 'd', pkOrd: null, extra: 'DEFAULT_GENERATED' }),
    mysqlRow({ name: 'auto', pkOrd: null, extra: 'auto_increment', columnDefault: null }),
    mysqlRow({ name: 'nullable', nullable: 'YES', pkOrd: null }),
  ]
  const edit = buildMysqlEdit(rows)
  assert.deepEqual(edit, {
    supported: true, tableType: 'table', engine: 'InnoDB', transactional: true,
    canInsert: true, canUpdate: true, canDelete: true, reasonCode: null,
    columns: [
      { name: 'code', type: 'int', nullable: false, primaryKey: false, generated: false, hasDefault: false },
      { name: 'uniq_not_pk', type: 'int', nullable: false, primaryKey: false, generated: false, hasDefault: false },
      { name: 'b', type: 'int', nullable: true, primaryKey: true, generated: false, hasDefault: false },
      { name: 'a', type: 'int', nullable: false, primaryKey: true, generated: false, hasDefault: true },
      { name: 'g', type: 'int', nullable: false, primaryKey: false, generated: true, hasDefault: false },
      { name: 'virt', type: 'int', nullable: false, primaryKey: false, generated: true, hasDefault: false },
      { name: 'd', type: 'int', nullable: false, primaryKey: false, generated: false, hasDefault: true },
      { name: 'auto', type: 'int', nullable: false, primaryKey: false, generated: false, hasDefault: true },
      { name: 'nullable', type: 'int', nullable: true, primaryKey: false, generated: false, hasDefault: false },
    ],
    primaryKey: ['a', 'b'],
  })

  // No declared PRIMARY KEY: unique NOT NULL must not unlock update/delete.
  const noPk = buildMysqlEdit([mysqlRow({ name: 'uniq_not_pk', columnKey: 'PRI', pkOrd: null })])
  assert.equal(noPk.supported, true)
  assert.equal(noPk.canInsert, true)
  assert.equal(noPk.canUpdate, false)
  assert.equal(noPk.canDelete, false)
  assert.equal(noPk.reasonCode, 'EDIT_NO_PRIMARY_KEY')
  assert.deepEqual(noPk.primaryKey, [])

  const nonTransactional = buildMysqlEdit([mysqlRow({ name: 'id', pkOrd: 1, engine: 'MyISAM' })])
  assert.equal(nonTransactional.supported, false)
  assert.equal(nonTransactional.transactional, false)
  assert.equal(nonTransactional.engine, 'MyISAM')
  assert.equal(nonTransactional.reasonCode, 'EDIT_NON_TRANSACTIONAL')
  assert.equal(nonTransactional.canInsert, false)
  assert.equal(nonTransactional.canUpdate, false)
  assert.equal(nonTransactional.canDelete, false)
  assert.equal(nonTransactional.columns.length, 1)
  const lowerEngine = buildMysqlEdit([mysqlRow({ name: 'id', pkOrd: 1, engine: 'innodb' })])
  assert.equal(lowerEngine.supported, true)
  assert.equal(lowerEngine.engine, 'InnoDB')

  const view = buildMysqlEdit([mysqlRow({ tableType: 'VIEW', engine: null, name: 'id', pkOrd: null })])
  assert.equal(view.supported, false)
  assert.equal(view.tableType, 'view')
  assert.equal(view.engine, null)
  assert.equal(view.transactional, false)
  assert.equal(view.reasonCode, 'EDIT_VIEW_READ_ONLY')
  assert.equal(view.canInsert, false)
  assert.deepEqual(view.columns.map((column) => column.name), ['id'])

  const unknownType = buildMysqlEdit([mysqlRow({ tableType: 'SYSTEM VIEW', engine: null, name: 'id' })])
  assert.equal(unknownType.reasonCode, 'EDIT_VIEW_READ_ONLY')
  const empty = buildMysqlEdit([])
  assert.equal(empty.supported, false)
  assert.equal(empty.reasonCode, 'EDIT_METADATA_UNAVAILABLE')
  assert.deepEqual(empty.columns, [])
  assert.deepEqual(empty.primaryKey, [])

  const tooWide = buildMysqlEdit(Array.from({ length: MAX_TABLE_COLUMNS + 1 }, (_, i) => mysqlRow({ name: 'c' + i, pkOrd: i === 0 ? 1 : null })))
  assert.equal(tooWide.supported, false)
  assert.equal(tooWide.canInsert, false)
  assert.equal(tooWide.reasonCode, 'EDIT_TOO_WIDE')
  assert.deepEqual(tooWide.columns, [])
})

test('PostgreSQL edit metadata handles relkind, partitioned tables and pg_index key ordinals', () => {
  const pgRow = (overrides) => ({
    relkind: 'r', name: 'id', type: 'bigint', nullable: false, generated: false,
    hasdef: false, identity: false, pkOrd: 0, ...overrides,
  })
  const rows = [
    pgRow({ name: 'b', pkOrd: 2 }),
    pgRow({ name: 'a', pkOrd: 1, hasdef: true }),
    pgRow({ name: 'included', pkOrd: 0 }), // INCLUDE column is not a key column
    pgRow({ name: 'gen', generated: true }),
    pgRow({ name: 'ident', identity: true }),
    pgRow({ name: 'nullable', type: 'text', nullable: true }),
  ]
  const edit = buildPostgresEdit(rows)
  assert.deepEqual(edit, {
    supported: true, tableType: 'table', engine: 'postgresql', transactional: true,
    canInsert: true, canUpdate: true, canDelete: true, reasonCode: null,
    columns: [
      { name: 'b', type: 'bigint', nullable: false, primaryKey: true, generated: false, hasDefault: false },
      { name: 'a', type: 'bigint', nullable: false, primaryKey: true, generated: false, hasDefault: true },
      { name: 'included', type: 'bigint', nullable: false, primaryKey: false, generated: false, hasDefault: false },
      { name: 'gen', type: 'bigint', nullable: false, primaryKey: false, generated: true, hasDefault: false },
      { name: 'ident', type: 'bigint', nullable: false, primaryKey: false, generated: false, hasDefault: true },
      { name: 'nullable', type: 'text', nullable: true, primaryKey: false, generated: false, hasDefault: false },
    ],
    primaryKey: ['a', 'b'],
  })

  const partitioned = buildPostgresEdit([pgRow({ relkind: 'p', name: 'a', pkOrd: 1 }), pgRow({ relkind: 'p', name: 'b', pkOrd: 2 })])
  assert.equal(partitioned.supported, true)
  assert.equal(partitioned.tableType, 'partitioned_table')
  assert.equal(partitioned.transactional, true)
  assert.deepEqual(partitioned.primaryKey, ['a', 'b'])

  for (const [relkind, tableType, reason] of [
    ['v', 'view', 'EDIT_VIEW_READ_ONLY'], ['m', 'materialized_view', 'EDIT_VIEW_READ_ONLY'], ['f', 'foreign_table', 'EDIT_NOT_BASE_TABLE'],
  ]) {
    const readOnly = buildPostgresEdit([pgRow({ relkind, name: 'id', pkOrd: 1 })])
    assert.equal(readOnly.supported, false)
    assert.equal(readOnly.tableType, tableType)
    assert.equal(readOnly.transactional, false)
    assert.equal(readOnly.reasonCode, reason)
    assert.equal(readOnly.canInsert || readOnly.canUpdate || readOnly.canDelete, false)
    assert.deepEqual(readOnly.primaryKey, [])
  }
  const noPk = buildPostgresEdit([pgRow({ name: 'a' }), pgRow({ name: 'b' })])
  assert.equal(noPk.supported, true)
  assert.equal(noPk.canInsert, true)
  assert.equal(noPk.canUpdate, false)
  assert.equal(noPk.canDelete, false)
  assert.equal(noPk.reasonCode, 'EDIT_NO_PRIMARY_KEY')
  const zeroColumn = buildPostgresEdit([pgRow({ name: null })])
  assert.equal(zeroColumn.reasonCode, 'EDIT_METADATA_UNAVAILABLE')
  const tooWide = buildPostgresEdit(Array.from({ length: 513 }, (_, i) => pgRow({ name: 'c' + i, pkOrd: i === 0 ? 1 : 0 })))
  assert.equal(tooWide.reasonCode, 'EDIT_TOO_WIDE')
  assert.equal(tooWide.supported, false)

  // Existing columns mapping helper now exposes the real PK ordinal as primaryKey.
  assert.deepEqual(pgColumnMetadataRows([
    { name: 'a', type: 'integer', nullable: false, generated: false, pkOrd: 1 },
    { name: 'b', type: 'integer', nullable: false, generated: false, pkOrd: 2 },
    { name: 'include_me', type: 'integer', nullable: true, generated: false, pkOrd: 0 },
    { name: 'doubled', type: 'integer', nullable: true, generated: true, pkOrd: 0 },
  ]).columns, [
    { name: 'a', type: 'integer', nullable: false, primaryKey: true, generated: false },
    { name: 'b', type: 'integer', nullable: false, primaryKey: true, generated: false },
    { name: 'include_me', type: 'integer', nullable: true, primaryKey: false, generated: false },
    { name: 'doubled', type: 'integer', nullable: true, primaryKey: false, generated: true },
  ])
})

test('SQLite edit metadata uses pragma key ordinals, generated flags and table kinds', () => {
  const rows = [
    { name: 'a', type: 'TEXT', notNull: 1, dfltValue: null, pk: 2, hidden: 0 },
    { name: 'b', type: 'INTEGER', notNull: 1, dfltValue: null, pk: 1, hidden: 0 },
    { name: 'note', type: 'TEXT', notNull: 0, dfltValue: "'none'", pk: 0, hidden: 0 },
    { name: 'g', type: 'INTEGER', notNull: 0, dfltValue: null, pk: 0, hidden: 2 },
    { name: 'stored', type: 'INTEGER', notNull: 0, dfltValue: null, pk: 0, hidden: 3 },
    { name: 'hidden_virtual', type: 'TEXT', notNull: 0, dfltValue: null, pk: 0, hidden: 1 },
  ]
  const table = { type: 'table', name: 't', sql: 'CREATE TABLE t(a TEXT, b INTEGER, note TEXT, PRIMARY KEY(b, a))' }
  const edit = buildSqliteEdit(table, rows)
  assert.deepEqual(edit, {
    supported: true, tableType: 'table', engine: 'sqlite', transactional: true,
    canInsert: true, canUpdate: true, canDelete: true, reasonCode: null,
    columns: [
      { name: 'a', type: 'TEXT', nullable: false, primaryKey: true, generated: false, hasDefault: false },
      { name: 'b', type: 'INTEGER', nullable: false, primaryKey: true, generated: false, hasDefault: false },
      { name: 'note', type: 'TEXT', nullable: true, primaryKey: false, generated: false, hasDefault: true },
      { name: 'g', type: 'INTEGER', nullable: true, primaryKey: false, generated: true, hasDefault: false },
      { name: 'stored', type: 'INTEGER', nullable: true, primaryKey: false, generated: true, hasDefault: false },
    ],
    primaryKey: ['b', 'a'],
  })
  const rowidAlias = buildSqliteEdit({ type: 'table', name: 't', sql: 'CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)' }, [
    { name: 'id', type: 'INTEGER', notNull: 0, dfltValue: null, pk: 1, hidden: 0 },
    { name: 'v', type: 'TEXT', notNull: 0, dfltValue: null, pk: 0, hidden: 0 },
  ])
  assert.equal(rowidAlias.columns[0].hasDefault, true)
  assert.equal(rowidAlias.columns[0].nullable, true)
  assert.deepEqual(rowidAlias.primaryKey, ['id'])

  const noPk = buildSqliteEdit({ type: 'table', name: 't', sql: 'CREATE TABLE t(a TEXT)' }, [
    { name: 'a', type: 'TEXT', notNull: 0, dfltValue: null, pk: 0, hidden: 0 },
  ])
  assert.equal(noPk.supported, true)
  assert.equal(noPk.canInsert, true)
  assert.equal(noPk.canUpdate, false)
  assert.equal(noPk.canDelete, false)
  assert.equal(noPk.reasonCode, 'EDIT_NO_PRIMARY_KEY')

  for (const [entry, tableType, reason] of [
    [{ type: 'view', name: 'v', sql: 'CREATE VIEW v AS SELECT 1' }, 'view', 'EDIT_VIEW_READ_ONLY'],
    [{ type: 'table', name: 'v', sql: 'CREATE VIRTUAL TABLE v USING fts5(x)' }, 'virtual_table', 'EDIT_NOT_BASE_TABLE'],
    [{ type: 'internal', name: 'sqlite_sequence', sql: '' }, 'table', 'EDIT_NOT_BASE_TABLE'],
  ]) {
    const readOnly = buildSqliteEdit(entry, [{ name: 'a', type: 'TEXT', notNull: 0, dfltValue: null, pk: 0, hidden: 0 }])
    assert.equal(readOnly.supported, false, entry.type)
    assert.equal(readOnly.tableType, tableType)
    assert.equal(readOnly.transactional, false)
    assert.equal(readOnly.reasonCode, reason)
    assert.equal(readOnly.canInsert || readOnly.canUpdate || readOnly.canDelete, false)
    assert.deepEqual(readOnly.primaryKey, [])
  }
  assert.equal(buildSqliteEdit(null, []).reasonCode, 'EDIT_METADATA_UNAVAILABLE')
  assert.equal(buildSqliteEdit({ type: 'table', name: 't', sql: '' }, []).reasonCode, 'EDIT_METADATA_UNAVAILABLE')
  const tooWide = buildSqliteEdit({ type: 'table', name: 't', sql: '' }, Array.from({ length: 513 }, (_, i) => ({ name: 'c' + i, type: 'TEXT', notNull: 0, dfltValue: null, pk: 0, hidden: 0 })))
  assert.equal(tooWide.reasonCode, 'EDIT_TOO_WIDE')
})

// ---------------------------------------------------------------------------
// Catalog revalidation and prepared operation application
// ---------------------------------------------------------------------------

function samplePgEdit() {
  return buildPostgresEdit([
    { relkind: 'r', name: 'id', type: 'bigint', nullable: false, generated: false, hasdef: false, identity: false, pkOrd: 1 },
    { relkind: 'r', name: 'name', type: 'text', nullable: true, generated: false, hasdef: false, identity: false, pkOrd: 0 },
    { relkind: 'r', name: 'note', type: 'text', nullable: true, generated: false, hasdef: true, identity: false, pkOrd: 0 },
    { relkind: 'r', name: 'gen', type: 'integer', nullable: true, generated: true, hasdef: false, identity: false, pkOrd: 0 },
  ])
}

test('prepareMutationOperations validates against real catalog and fixes select/param order', async () => {
  const edit = samplePgEdit()
  const ops = normalizeMutateOperations([
    { op: 'insert', values: { name: text('new'), note: dflt, gen: text('ignored?') } },
  ])
  // Generated columns are rejected even with a default marker.
  await rejectsUnsupported(() => prepareMutationOperations(edit, ops, 'postgres'), 'EDIT_GENERATED_COLUMN')
  await rejectsUnsupported(() => prepareMutationOperations(edit, normalizeMutateOperations([
    { op: 'insert', values: { nope: text('x') } },
  ]), 'postgres'), 'EDIT_UNKNOWN_COLUMN')

  const insertPrepared = prepareMutationOperations(edit, normalizeMutateOperations([
    { op: 'insert', values: { name: text('new'), note: dflt } },
    { op: 'insert', values: {} },
  ]), 'postgres')
  assert.deepEqual(insertPrepared[0], { op: 'insert', operationIndex: 0, entries: [{ name: 'name', value: { kind: 'text', value: 'new' } }] })
  assert.deepEqual(insertPrepared[1], { op: 'insert', operationIndex: 1, entries: [] })

  const updatePrepared = prepareMutationOperations(edit, normalizeMutateOperations([
    { op: 'update', key: { id: num('1') }, changes: { name: text('changed'), note: dflt }, original: { note: nul, name: text('old') } },
  ]), 'postgres')
  assert.deepEqual(updatePrepared[0], {
    op: 'update', operationIndex: 0,
    keyEntries: [['id', { kind: 'number', value: '1' }]],
    changes: [{ name: 'name', value: { kind: 'text', value: 'changed' } }, { name: 'note', value: { kind: 'default' } }],
    originalForChanges: [{ kind: 'text', value: 'old' }, { kind: 'null' }],
    selectColumns: ['id', 'name', 'note'],
  })

  // Delete original must cover exactly all non-generated columns (generated excluded).
  const deletePrepared = prepareMutationOperations(edit, normalizeMutateOperations([
    { op: 'delete', key: { id: num('1') }, original: { id: num('1'), name: text('old'), note: nul } },
  ]), 'postgres')
  assert.deepEqual(deletePrepared[0], {
    op: 'delete', operationIndex: 0,
    keyEntries: [['id', { kind: 'number', value: '1' }]],
    selectColumns: ['id', 'name', 'note'],
    originalValues: [{ kind: 'number', value: '1' }, { kind: 'text', value: 'old' }, { kind: 'null' }],
  })
  await rejectsUnsupported(() => prepareMutationOperations(edit, normalizeMutateOperations([
    { op: 'delete', key: { id: num('1') }, original: { id: num('1'), name: text('old') } },
  ]), 'postgres'), 'EDIT_ORIGINAL_MISMATCH')
  await rejectsUnsupported(() => prepareMutationOperations(edit, normalizeMutateOperations([
    { op: 'delete', key: { id: num('1') }, original: { id: num('1'), name: text('old'), note: nul, gen: nul } },
  ]), 'postgres'), 'EDIT_ORIGINAL_MISMATCH')

  // PK update is explicitly readonly; generated changes rejected; key sets exact.
  await rejectsUnsupported(() => prepareMutationOperations(edit, normalizeMutateOperations([
    { op: 'update', key: { id: num('1') }, changes: { id: num('2') }, original: { id: num('1') } },
  ]), 'postgres'), 'EDIT_PRIMARY_KEY_READONLY')
  await rejectsUnsupported(() => prepareMutationOperations(edit, normalizeMutateOperations([
    { op: 'update', key: { id: num('1') }, changes: { gen: num('2') }, original: { gen: num('1') } },
  ]), 'postgres'), 'EDIT_GENERATED_COLUMN')
  await rejectsUnsupported(() => prepareMutationOperations(edit, normalizeMutateOperations([
    { op: 'update', key: { id: num('1'), name: text('x') }, changes: { name: text('y') }, original: { name: text('x') } },
  ]), 'postgres'), 'EDIT_KEY_MISMATCH')
  await rejectsUnsupported(() => prepareMutationOperations(edit, normalizeMutateOperations([
    { op: 'update', key: { name: text('x') }, changes: { note: text('y') }, original: { note: text('z') } },
  ]), 'postgres'), 'EDIT_KEY_MISMATCH')

  // SQLite UPDATE DEFAULT unsupported; other dialects accept it.
  await rejectsUnsupported(() => prepareMutationOperations(edit, normalizeMutateOperations([
    { op: 'update', key: { id: num('1') }, changes: { note: dflt }, original: { note: nul } },
  ]), 'sqlite'), 'EDIT_DEFAULT_UNSUPPORTED')

  // No-PK table: insert allowed, update/delete refused.
  const noPk = buildMysqlEdit([mysqlRow({ name: 'id', pkOrd: null }), mysqlRow({ name: 'v', columnKey: '', pkOrd: null })])
  assert.doesNotThrow(() => prepareMutationOperations(noPk, normalizeMutateOperations([{ op: 'insert', values: { v: text('x') } }]), 'mysql'))
  await rejectsUnsupported(() => prepareMutationOperations(noPk, normalizeMutateOperations([
    { op: 'update', key: { id: num('1') }, changes: { v: text('x') }, original: { v: text('y') } },
  ]), 'mysql'), 'EDIT_NO_PRIMARY_KEY')
  await rejectsUnsupported(() => prepareMutationOperations(noPk, normalizeMutateOperations([
    { op: 'delete', key: { id: num('1') }, original: { id: num('1'), v: text('y') } },
  ]), 'mysql'), 'EDIT_NO_PRIMARY_KEY')

  // Non-editable catalog capabilities fail before DML.
  const view = buildPostgresEdit([{ relkind: 'v', name: 'id', type: 'integer', nullable: false, generated: false, hasdef: false, identity: false, pkOrd: 0 }])
  await rejectsUnsupported(() => prepareMutationOperations(view, normalizeMutateOperations([{ op: 'insert', values: {} }]), 'postgres'), 'EDIT_VIEW_READ_ONLY')
  const nonTransactional = buildMysqlEdit([mysqlRow({ name: 'id', pkOrd: 1, engine: 'MyISAM' })])
  await rejectsUnsupported(() => prepareMutationOperations(nonTransactional, normalizeMutateOperations([{ op: 'insert', values: {} }]), 'mysql'), 'EDIT_NON_TRANSACTIONAL')
})

test('applyPreparedOperations enforces request order, row locking results and strict conflict reasons', async () => {
  const edit = samplePgEdit()
  const prepared = prepareMutationOperations(edit, normalizeMutateOperations([
    { op: 'delete', key: { id: num('3') }, original: { id: num('3'), name: text('c'), note: nul } },
    { op: 'update', key: { id: num('2') }, changes: { name: text('B2'), note: dflt }, original: { name: text('B'), note: nul } },
    { op: 'insert', values: { id: num('4'), name: text('d') } },
  ]), 'postgres')
  const trace = []
  const progress = { index: -1, op: null }
  const adapter = {
    async selectForUpdate(columns, keyEntries) {
      trace.push({ kind: 'select', index: progress.index, op: progress.op, columns, keyEntries })
      if (keyEntries[0][1].value === '3') return [['3', 'c', null]]
      return [['2', 'B', null]]
    },
    async update(op) { trace.push({ kind: 'update', index: progress.index, sql: buildUpdateStatement('postgres', 'public', 'items', op.changes, op.keyEntries).sql }); return 1 },
    async delete(op) { trace.push({ kind: 'delete', index: progress.index, sql: buildDeleteStatement('postgres', 'public', 'items', op.keyEntries).sql }); return 1 },
    async insert(op) { trace.push({ kind: 'insert', index: progress.index, sql: buildInsertStatement('postgres', 'public', 'items', op.entries).sql }); return 1 },
  }
  assert.deepEqual(await applyPreparedOperations('postgres', prepared, adapter, progress), { inserted: 1, updated: 1, deleted: 1 })
  assert.deepEqual(trace.map((entry) => `${entry.index}:${entry.kind}`), ['0:select', '0:delete', '1:select', '1:update', '2:insert'])
  assert.deepEqual(trace[0].columns, ['id', 'name', 'note'])
  assert.equal(trace[2].opus, undefined)

  const conflictCase = async (dialect, rows, overrides = {}, adapterPatch = {}) => {
    const op = { op: 'update', key: { id: num('1') }, changes: { name: text('new') }, original: { name: text('old') } }
    const [preparedOp] = prepareMutationOperations(edit, normalizeMutateOperations([op]), dialect)
    const calls = []
    const baseAdapter = {
      async selectForUpdate() { calls.push('select'); return rows },
      async update() { calls.push('update'); return 1 },
      async delete() { calls.push('delete'); return 1 },
      async insert() { calls.push('insert'); return 1 },
    }
    const target = { ...baseAdapter, ...adapterPatch }
    await assert.rejects(
      () => applyPreparedOperations(dialect, [preparedOp], target, { index: 0, op: 'update' }),
      (error) => {
        assert.ok(error instanceof WorkbenchError)
        assert.ok(error instanceof MutationOutcomeError)
        assert.equal(error.code, overrides.code ?? 'EDIT_CONFLICT')
        assert.equal(error.status, 409)
        assert.equal(error.details.operationIndex, 0)
        assert.equal(error.details.op, 'update')
        if (overrides.reason) assert.equal(error.details.reason, overrides.reason)
        return true
      },
    )
    return calls
  }
  assert.deepEqual(await conflictCase('postgres', [], { reason: 'row_missing' }), ['select'])
  assert.deepEqual(await conflictCase('postgres', [['1', 'old'], ['1', 'old']], { reason: 'not_unique' }), ['select'])
  assert.deepEqual(await conflictCase('postgres', [['1', 'OLD']], { reason: 'value_changed' }), ['select'])
  assert.deepEqual(await conflictCase('postgres', [['1', 'old ']], { reason: 'value_changed' }), ['select'])
  assert.deepEqual(await conflictCase('postgres', [['2', 'old']], { reason: 'value_changed' }), ['select'])
  assert.deepEqual(await conflictCase('postgres', [[true, 'old']], { reason: 'value_changed' }), ['select'])
  // non-array / wrong-width locked rows are rejected before DML too
  for (const malformedRows of [[{ id: 1, name: 'old' }], [['1']]]) {
    const [preparedOp] = prepareMutationOperations(edit, normalizeMutateOperations([
      { op: 'update', key: { id: num('1') }, changes: { name: text('new') }, original: { name: text('old') } },
    ]), 'postgres')
    let touchedDml = false
    await assert.rejects(() => applyPreparedOperations('postgres', [preparedOp], {
      async selectForUpdate() { return malformedRows },
      async update() { touchedDml = true; return 1 },
      async delete() { touchedDml = true; return 1 },
      async insert() { touchedDml = true; return 1 },
    }), /unexpected result shape/)
    assert.equal(touchedDml, false)
  }

  // Affected-row checks: MySQL accepts 0 or 1 on UPDATE after the lock, others require exactly 1.
  const [pgUpdate] = prepareMutationOperations(edit, normalizeMutateOperations([
    { op: 'update', key: { id: num('1') }, changes: { name: text('new') }, original: { name: text('old') } },
  ]), 'postgres')
  for (const [dialect, count, expectedCode, reason] of [
    ['postgres', 0, 'EDIT_CONFLICT', 'affected_rows'], ['postgres', 2, 'EDIT_CONFLICT', 'affected_rows'],
    ['sqlite', 0, 'EDIT_CONFLICT', 'affected_rows'], ['sqlite', 2, 'EDIT_CONFLICT', 'affected_rows'],
    ['mysql', 2, 'EDIT_CONFLICT', 'affected_rows'], ['mysql', 0, null, null], ['mysql', 1, null, null],
  ]) {
    const [preparedOp] = prepareMutationOperations(edit, normalizeMutateOperations([
      { op: 'update', key: { id: num('1') }, changes: { name: text('new') }, original: { name: text('old') } },
    ]), dialect)
    const adapter = {
      async selectForUpdate() { return [['1', 'old']] },
      async update() { return count },
      async delete() { return 1 },
      async insert() { return 1 },
    }
    if (expectedCode) {
      await assert.rejects(() => applyPreparedOperations(dialect, [preparedOp], adapter), (error) => (
        error.code === expectedCode && error.details.reason === reason
      ), `${dialect} ${count}`)
    } else {
      assert.deepEqual(await applyPreparedOperations(dialect, [preparedOp], adapter), { inserted: 0, updated: 1, deleted: 0 })
    }
  }
  assert.ok(pgUpdate.selectColumns.includes('id'))

  // Delete compares every non-generated current value, including NULL vs '' and numeric exactness.
  const [pgDelete] = prepareMutationOperations(edit, normalizeMutateOperations([
    { op: 'delete', key: { id: num('1') }, original: { id: num('1'), name: text('old'), note: nul } },
  ]), 'postgres')
  for (const [row, reason] of [
    [['1', 'old', ''], 'value_changed'], [['1', 'old ', null], 'value_changed'], [['2', 'old', null], 'value_changed'],
    [['1', 'Old', null], 'value_changed'], [[true, 'old', null], 'value_changed'],
  ]) {
    const adapter = {
      async selectForUpdate() { return [row] },
      async delete() { throw new Error('delete must not run after a conflict') },
      async update() { return 1 },
      async insert() { return 1 },
    }
    await assert.rejects(() => applyPreparedOperations('postgres', [pgDelete], adapter), (error) => (
      error.code === 'EDIT_CONFLICT' && ['value_changed', 'affected_rows'].includes(error.details.reason)
    ))
    assert.notEqual(reason, undefined)
  }
  const deleteAdapter = {
    async selectForUpdate() { return [['1', 'old', null]] },
    async delete() { return 0 },
    async update() { return 1 },
    async insert() { return 1 },
  }
  await assert.rejects(() => applyPreparedOperations('postgres', [pgDelete], deleteAdapter), (error) => (
    error.code === 'EDIT_CONFLICT' && error.details.reason === 'affected_rows' && error.details.op === 'delete'
  ))
})

// ---------------------------------------------------------------------------
// Fake MySQL driver tests (no MySQL service started)
// ---------------------------------------------------------------------------

function installFakeMysql(handler = {}) {
  const original = mysql.createConnection
  const state = { connections: 0, destroyed: 0, queries: [], executes: [], config: null, stream: null }
  mysql.createConnection = (config) => {
    state.connections++
    state.config = config
    const connection = new EventEmitter()
    connection.connect = (callback) => process.nextTick(() => callback(null))
    connection.destroy = () => { state.destroyed++ }
    const settle = (callback, outcome) => {
      if (outcome instanceof Error) callback(outcome)
      else if (outcome && outcome.error) callback(outcome.error)
      else callback(null, outcome?.rows ?? [], outcome?.fields ?? [])
    }
    connection.query = (first, values, callback) => {
      if (typeof values === 'function') { callback = values; values = undefined }
      const sql = typeof first === 'object' && first !== null ? first.sql : first
      const entry = { sql, values }
      state.queries.push(entry)
      if (typeof first === 'object' && first !== null) {
        const stream = new EventEmitter()
        state.stream = entry
        process.nextTick(() => {
          stream.emit('fields', handler.streamFields ?? [])
          for (const row of handler.streamRows ?? []) stream.emit('result', row)
          stream.emit('end')
        })
        return stream
      }
      process.nextTick(() => {
        try {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
            settle(callback, handler.lifecycle ? handler.lifecycle(sql, state) : undefined)
            return
          }
          if (sql.startsWith('SET SESSION')) { callback(null, [], []); return }
          if (sql.includes('information_schema.key_column_usage')) {
            const rawOutcome = typeof handler.catalog === 'function' ? handler.catalog(sql, values, state) : handler.catalog
            const outcome = Array.isArray(rawOutcome) ? { rows: rawOutcome } : rawOutcome
            settle(callback, outcome)
            return
          }
          if (handler.query) settle(callback, handler.query(sql, values, entry, state))
          else callback(null, [], [])
        } catch (error) { callback(error) }
      })
    }
    connection.execute = (options, values, callback) => {
      if (typeof values === 'function') { callback = values; values = undefined }
      const sql = typeof options === 'object' && options !== null ? options.sql : options
      const entry = { sql, values, options }
      state.executes.push(entry)
      process.nextTick(() => {
        try {
          const outcome = handler.execute ? handler.execute(sql, values, entry, state) : { header: { affectedRows: 1 } }
          if (outcome instanceof Error) callback(outcome)
          else if (outcome && outcome.error) callback(outcome.error)
          else if (outcome && Object.hasOwn(outcome, 'rows')) callback(null, outcome.rows, outcome.fields)
          else callback(null, outcome?.header ?? { affectedRows: 1 })
        } catch (error) { callback(error) }
      })
    }
    return connection
  }
  return { state, restore: () => { mysql.createConnection = original } }
}

const MYSQL_EDIT_ROWS = [
  mysqlRow({ name: 'id', type: 'int', nullable: 'NO', columnKey: 'PRI', pkOrd: 1 }),
  mysqlRow({ name: 'name', type: 'varchar(20)', nullable: 'YES', columnKey: '', pkOrd: null }),
  mysqlRow({ name: 'g', type: 'int', nullable: 'YES', extra: 'VIRTUAL GENERATED', generationExpression: '`id`+1', pkOrd: null }),
]
const MYSQL_SELECT_SQL = 'SELECT * FROM information_schema.tables WHERE 1 = 0'

test('MySQL mutation runs single-connection BEGIN/catalog/prepared DML/COMMIT with bound params', async (t) => {
  const handler = {
    catalog: () => MYSQL_EDIT_ROWS,
    execute(sql, values) {
      if (sql.startsWith('INSERT')) return { header: { affectedRows: 1 } }
      if (sql.startsWith('SELECT')) {
        if (values[0] === '2') return { rows: [[2, 'old']] }
        return { rows: [[1, 'alpha']] }
      }
      if (sql.startsWith('UPDATE')) return { header: { affectedRows: 1 } }
      if (sql.startsWith('DELETE')) return { header: { affectedRows: 1 } }
      throw new Error('Unexpected SQL ' + sql)
    },
  }
  const fake = installFakeMysql(handler)
  t.after(() => fake.restore())
  const operations = [
    { op: 'insert', values: { name: text('new') } },
    { op: 'update', key: { id: num('1') }, changes: { name: text("O'Brien") }, original: { name: text('alpha') } },
    { op: 'delete', key: { id: num('2') }, original: { id: num('2'), name: text('old') } },
  ]
  const result = await runMysql({
    kind: 'mutate-table', target: MYSQL_TARGET, secrets: { password: 'secret-pw' },
    options: { timeoutMs: 9000, schema: 'shop', table: 'orders', operations },
  })
  assert.equal(result.committed, true)
  assert.deepEqual(result.applied, { inserted: 1, updated: 1, deleted: 1 })
  assert.equal(result.operationCount, 3)
  assert.equal(typeof result.durationMs, 'number')
  assert.equal(Object.hasOwn(result, 'mutationError'), false)
  assert.equal(fake.state.connections, 1)
  assert.equal(fake.state.destroyed, 1)
  assert.equal(fake.state.config.multipleStatements, false)
  const sqls = fake.state.queries.map((entry) => entry.sql)
  assert.deepEqual(sqls.slice(0, 2), sessionSetupStatements(9000))
  assert.equal(sqls[2], 'BEGIN')
  assert.match(sqls[3], /information_schema\.key_column_usage/)
  assert.match(sqls[3], /CONSTRAINT_NAME = 'PRIMARY'/)
  assert.deepEqual(fake.state.queries[3].values, ['shop', 'orders'])
  assert.equal(sqls[4], 'COMMIT')
  assert.equal(fake.state.queries.some((entry) => entry.sql === 'ROLLBACK'), false)

  const executes = fake.state.executes
  assert.equal(executes.length, 5)
  assert.equal(executes[0].sql, 'INSERT INTO `shop`.`orders` (`name`) VALUES (?)')
  assert.deepEqual(executes[0].values, ['new'])
  assert.equal(executes[0].options.rowsAsArray, true)
  assert.equal(executes[1].sql, 'SELECT `id`, `name` FROM `shop`.`orders` WHERE `id` = ? LIMIT 2 FOR UPDATE')
  assert.deepEqual(executes[1].values, ['1'])
  assert.equal(executes[2].sql, 'UPDATE `shop`.`orders` SET `name` = ? WHERE `id` = ?')
  assert.deepEqual(executes[2].values, ["O'Brien", '1'])
  assert.equal(executes[3].sql, 'SELECT `id`, `name` FROM `shop`.`orders` WHERE `id` = ? LIMIT 2 FOR UPDATE')
  assert.deepEqual(executes[3].values, ['2'])
  assert.equal(executes[4].sql, 'DELETE FROM `shop`.`orders` WHERE `id` = ?')
  assert.deepEqual(executes[4].values, ['2'])
  for (const entry of executes) {
    assert.ok(!entry.sql.includes("O'Brien") && !entry.sql.includes('alpha') && !entry.sql.includes('old'))
    assert.ok(Array.isArray(entry.values))
  }
})

test('MySQL mutation rejects non-PK updates before DML and maps conflicts, constraints, commit and rollback failures', async (t) => {
  // A table with only a UNIQUE NOT NULL key (COLUMN_KEY PRI) is insert-only.
  {
    const fake = installFakeMysql({
      catalog: () => [mysqlRow({ name: 'uniq_not_pk', columnKey: 'PRI', pkOrd: null })],
      lifecycle: () => ({}),
    })
    t.after(() => fake.restore())
    const result = await runMysql({
      kind: 'mutate-table', target: MYSQL_TARGET, secrets: { password: 'pw' },
      options: { timeoutMs: 9000, schema: 'shop', table: 'orders', operations: [
        { op: 'update', key: { uniq_not_pk: num('1') }, changes: { uniq_not_pk: num('2') }, original: { uniq_not_pk: num('1') } },
      ] },
    })
    fake.restore()
    assert.equal(result.mutationError.code, 'EDIT_UNSUPPORTED')
    assert.equal(result.mutationError.details.reason, 'EDIT_NO_PRIMARY_KEY')
    assert.equal(result.mutationError.details.operationIndex, 0)
    assert.equal(result.mutationError.details.op, 'update')
    assert.equal(result.mutationError.details.rolledBack, true)
    assert.equal(fake.state.executes.length, 0)
    assert.ok(fake.state.queries.some((entry) => entry.sql === 'ROLLBACK'))
  }
  {
    const fake = installFakeMysql({
      catalog: () => [mysqlRow({ name: 'a', columnKey: '', pkOrd: null }), mysqlRow({ name: 'b', columnKey: 'PRI', pkOrd: null })],
      lifecycle: () => ({}),
    })
    t.after(() => fake.restore())
    const result = await runMysql({
      kind: 'mutate-table', target: MYSQL_TARGET, secrets: { password: 'pw' },
      options: { timeoutMs: 9000, schema: 'shop', table: 'orders', operations: [
        { op: 'update', key: { b: num('1') }, changes: { a: text('x') }, original: { a: text('y') } },
      ] },
    })
    fake.restore()
    assert.equal(result.mutationError.code, 'EDIT_UNSUPPORTED')
    assert.equal(result.mutationError.details.reason, 'EDIT_NO_PRIMARY_KEY')
    assert.equal(result.mutationError.details.operationIndex, 0)
    assert.equal(result.mutationError.details.op, 'update')
    assert.equal(result.mutationError.details.rolledBack, true)
    assert.equal(fake.state.executes.length, 0)
  }

  // Strict JS compare rejects case/trailing-space differences that MySQL's collation would accept.
  {
    const fake = installFakeMysql({
      catalog: () => MYSQL_EDIT_ROWS,
      lifecycle: () => ({}),
      execute(sql) {
        if (sql.startsWith('SELECT')) return { rows: [[1, 'ALPHA ']] }
        throw new Error('DML must not run after conflict')
      },
    })
    t.after(() => fake.restore())
    const result = await runMysql({
      kind: 'mutate-table', target: MYSQL_TARGET, secrets: { password: 'pw' },
      options: { timeoutMs: 9000, schema: 'shop', table: 'orders', operations: [
        { op: 'update', key: { id: num('1') }, changes: { name: text('next') }, original: { name: text('alpha') } },
      ] },
    })
    fake.restore()
    assert.equal(fake.state.executes.length, 1)
    assert.match(fake.state.executes[0].sql, /^SELECT /)
    assert.equal(result.mutationError.code, 'EDIT_CONFLICT')
    assert.equal(result.mutationError.status, 409)
    assert.deepEqual(result.mutationError.details, { operationIndex: 0, op: 'update', reason: 'value_changed', rolledBack: true })
    const sqls = fake.state.queries.map((entry) => entry.sql)
    assert.equal(sqls.includes('ROLLBACK'), true)
    assert.equal(sqls.includes('COMMIT'), false)
    assert.equal(fake.state.destroyed, 1)
  }

  // Constraint/data error -> generic safe EDIT_CONSTRAINT after confirmed rollback.
  {
    const driverError = Object.assign(new Error('Duplicate entry secret-value for key orders.uniq'), {
      code: 'ER_DUP_ENTRY', errno: 1062, sqlState: '23000', sqlMessage: 'Duplicate entry secret-value for key orders.uniq',
    })
    const fake = installFakeMysql({
      catalog: () => MYSQL_EDIT_ROWS,
      lifecycle: () => ({}),
      execute(sql) { if (sql.startsWith('INSERT')) return { error: driverError }; return { rows: [] } },
    })
    t.after(() => fake.restore())
    const result = await runMysql({
      kind: 'mutate-table', target: MYSQL_TARGET, secrets: { password: 'pw' },
      options: { timeoutMs: 9000, schema: 'shop', table: 'orders', operations: [
        { op: 'insert', values: { name: text('secret-value') } },
        { op: 'insert', values: { name: text('never reached') } },
      ] },
    })
    fake.restore()
    assert.equal(result.mutationError.code, 'EDIT_CONSTRAINT')
    assert.equal(result.mutationError.status, 409)
    assert.equal(result.mutationError.details.operationIndex, 0)
    assert.equal(result.mutationError.details.op, 'insert')
    assert.equal(result.mutationError.details.sqlState, '23000')
    assert.equal(result.mutationError.details.driverCode, '1062')
    assert.equal(result.mutationError.details.rolledBack, true)
    assert.ok(!result.mutationError.message.includes('secret-value'))
    assert.ok(!JSON.stringify(result).includes('secret-value'))
    assert.equal(fake.state.executes.length, 1)
    assert.ok(fake.state.queries.some((entry) => entry.sql === 'ROLLBACK'))
    assert.equal(fake.state.queries.some((entry) => entry.sql === 'COMMIT'), false)
    assert.equal(fake.state.destroyed, 1)
  }

  // COMMIT rejection is always unknown and is never reported as rolled back.
  {
    const fake = installFakeMysql({
      catalog: () => MYSQL_EDIT_ROWS,
      lifecycle(sql) { return sql === 'COMMIT' ? Object.assign(new Error('connection lost during commit'), { code: 'PROTOCOL_CONNECTION_LOST' }) : undefined },
      execute() { return { header: { affectedRows: 1 } } },
    })
    t.after(() => fake.restore())
    const result = await runMysql({
      kind: 'mutate-table', target: MYSQL_TARGET, secrets: { password: 'pw' },
      options: { timeoutMs: 9000, schema: 'shop', table: 'orders', operations: [{ op: 'insert', values: { name: text('x') } }] },
    })
    fake.restore()
    assert.equal(result.mutationError.code, 'EDIT_OUTCOME_UNKNOWN')
    assert.equal(result.mutationError.status, 503)
    assert.deepEqual(result.mutationError.details, { commitAttempted: true, mayHaveCommitted: true })
    assert.equal(Object.hasOwn(result.mutationError.details, 'rolledBack'), false)
    const sqls = fake.state.queries.map((entry) => entry.sql)
    assert.equal(sqls.includes('COMMIT'), true)
    assert.equal(sqls.includes('ROLLBACK'), false)
    assert.equal(fake.state.destroyed, 1)
  }

  // A failed ROLLBACK after a DML error is also unknown, never a constraint claim.
  {
    const fake = installFakeMysql({
      catalog: () => MYSQL_EDIT_ROWS,
      lifecycle(sql) { return sql === 'ROLLBACK' ? new Error('rollback connection lost') : undefined },
      execute() { return { error: Object.assign(new Error('constraint'), { code: 'ER_DUP_ENTRY', errno: 1062, sqlState: '23000' }) } },
    })
    const result = await runMysql({
      kind: 'mutate-table', target: MYSQL_TARGET, secrets: { password: 'pw' },
      options: { timeoutMs: 9000, schema: 'shop', table: 'orders', operations: [{ op: 'insert', values: { name: text('x') } }] },
    })
    fake.restore()
    assert.equal(result.mutationError.code, 'EDIT_OUTCOME_UNKNOWN')
    assert.equal(result.mutationError.status, 503)
    assert.equal(result.mutationError.details.commitAttempted, false)
    assert.equal(result.mutationError.details.mayHaveCommitted, true)
    assert.equal(result.mutationError.details.operationIndex, 0)
    assert.equal(Object.hasOwn(result.mutationError.details, 'rolledBack'), false)
  }

  // Non-strict sql_mode can turn truncation/data problems into warnings on a
  // successful DML header. Any warnings must roll back and become EDIT_CONSTRAINT.
  {
    const fake = installFakeMysql({
      catalog: () => MYSQL_EDIT_ROWS,
      lifecycle: () => undefined,
      execute(sql) {
        if (sql.startsWith('INSERT')) return { header: { affectedRows: 1, warningStatus: 0 } }
        if (sql.startsWith('SELECT')) return { rows: [[1, 'alpha']] }
        if (sql.startsWith('UPDATE')) return { header: { affectedRows: 1, warningStatus: 1, info: 'Data truncated' } }
        throw new Error('Unexpected SQL ' + sql)
      },
    })
    t.after(() => fake.restore())
    const result = await runMysql({
      kind: 'mutate-table', target: MYSQL_TARGET, secrets: { password: 'pw' },
      options: { timeoutMs: 9000, schema: 'shop', table: 'orders', operations: [
        { op: 'insert', values: { name: text('ok') } },
        { op: 'update', key: { id: num('1') }, changes: { name: text('too long value') }, original: { name: text('alpha') } },
        { op: 'insert', values: { name: text('never reached') } },
      ] },
    })
    fake.restore()
    assert.equal(result.mutationError.code, 'EDIT_CONSTRAINT')
    assert.equal(result.mutationError.status, 409)
    assert.equal(result.mutationError.details.operationIndex, 1)
    assert.equal(result.mutationError.details.op, 'update')
    assert.equal(result.mutationError.details.driverCode, 'MYSQL_WARNING_STATUS')
    assert.equal(result.mutationError.details.rolledBack, true)
    assert.ok(!JSON.stringify(result).includes('too long value'))
    assert.equal(fake.state.executes.length, 3, 'the third insert must never run after the warning')
    assert.deepEqual(fake.state.executes.map((entry) => entry.sql.split(' ')[0]), ['INSERT', 'SELECT', 'UPDATE'])
    const sqls = fake.state.queries.map((entry) => entry.sql)
    assert.ok(sqls.includes('ROLLBACK'))
    assert.ok(!sqls.includes('COMMIT'))
    assert.equal(fake.state.destroyed, 1)
  }

  // Missing table and non-transactional engine are refused inside the transaction before DML.
  {
    const missing = installFakeMysql({ catalog: () => [], lifecycle: () => undefined })
    t.after(() => missing.restore())
    const result = await runMysql({
      kind: 'mutate-table', target: MYSQL_TARGET, secrets: { password: 'pw' },
      options: { timeoutMs: 9000, schema: 'shop', table: 'gone', operations: [{ op: 'insert', values: {} }] },
    })
    assert.equal(result.mutationError.code, 'DB_OBJECT_NOT_FOUND')
    assert.equal(result.mutationError.status, 404)
    assert.equal(result.mutationError.details.rolledBack, true)
    assert.equal(missing.state.executes.length, 0)
  }
  {
    const fake = installFakeMysql({ catalog: () => MYSQL_EDIT_ROWS.map((row) => ({ ...row, engine: 'MyISAM' })), lifecycle: () => undefined })
    t.after(() => fake.restore())
    const result = await runMysql({
      kind: 'mutate-table', target: MYSQL_TARGET, secrets: { password: 'pw' },
      options: { timeoutMs: 9000, schema: 'shop', table: 'orders', operations: [{ op: 'insert', values: { name: text('x') } }] },
    })
    fake.restore()
    assert.equal(result.mutationError.code, 'EDIT_UNSUPPORTED')
    assert.equal(result.mutationError.details.reason, 'EDIT_NON_TRANSACTIONAL')
    assert.equal(result.mutationError.details.rolledBack, true)
    assert.equal(fake.state.executes.length, 0)
  }
})

test('MySQL tableData attaches full edit metadata from the same worker connection', async (t) => {
  const fake = installFakeMysql({
    catalog: () => MYSQL_EDIT_ROWS,
    streamFields: [{ name: 'id' }, { name: 'name' }],
    streamRows: [[1, 'alpha'], [2, 'beta']],
  })
  t.after(() => fake.restore())
  const result = await runMysql({
    kind: 'table-data', target: MYSQL_TARGET, secrets: { password: 'pw' },
    options: { timeoutMs: 9000, schema: 'shop', table: 'orders', limit: 1, offset: 0 },
  })
  assert.equal(result.source, 'table')
  assert.equal(result.rowCount, 1)
  assert.equal(result.hasMore, true)
  assert.equal(result.edit.supported, true)
  assert.equal(result.edit.engine, 'InnoDB')
  assert.deepEqual(result.edit.primaryKey, ['id'])
  assert.deepEqual(result.edit.columns.map((column) => column.name), ['id', 'name', 'g'])
  assert.equal(result.edit.columns[2].generated, true)
  assert.equal(fake.state.connections, 1)
  assert.equal(fake.state.destroyed, 1)
  assert.equal(fake.state.executes.length, 0)
})

// ---------------------------------------------------------------------------
// Fake PostgreSQL driver tests (no PostgreSQL service started)
// ---------------------------------------------------------------------------

function installFakePg(handler = {}) {
  const proto = pg.Client.prototype
  const originals = { connect: proto.connect, end: proto.end, query: proto.query }
  const state = { connects: 0, ends: 0, queries: [] }
  proto.connect = async function connect() { state.connects++ }
  proto.end = async function end() { state.ends++ }
  proto.query = function query(config, values) {
    if (config && typeof config === 'object' && typeof config.submit === 'function') {
      const text = config.text
      state.queries.push({ kind: 'stream', text, values: config.values, rowMode: config.rowMode ?? config._rowMode })
      process.nextTick(() => {
        for (const row of handler.streamRows ?? []) config.emit('row', row)
        config.emit('end', { fields: handler.streamFields ?? [], command: 'SELECT', rowCount: (handler.streamRows ?? []).length })
      })
      return config
    }
    const text = typeof config === 'string' ? config : config.text
    const bound = typeof config === 'object' ? config.values : values
    const rowMode = typeof config === 'object' ? config.rowMode : undefined
    state.queries.push({ kind: 'simple', text, values: bound, rowMode })
    if (text.startsWith('SET ')) return Promise.resolve({ rows: [], rowCount: null })
    return Promise.resolve().then(() => {
      let outcome
      if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') {
        outcome = handler.lifecycle ? handler.lifecycle(text, state) : undefined
      } else if (text.includes('relkind')) {
        outcome = typeof handler.catalog === 'function' ? handler.catalog(text, bound, state) : handler.catalog
      } else if (text.startsWith('SELECT ') && text.includes('FOR UPDATE')) {
        outcome = handler.select ? handler.select(text, bound, state) : { rows: [] }
      } else if (text.startsWith('INSERT ') || text.startsWith('UPDATE ') || text.startsWith('DELETE ')) {
        outcome = handler.dml ? handler.dml(text, bound, state) : { rowCount: 1, rows: [] }
      } else if (handler.query) {
        outcome = handler.query(text, bound, state)
      } else {
        outcome = { rows: [], rowCount: null }
      }
      if (outcome instanceof Error) throw outcome
      if (outcome && outcome.error) throw outcome.error
      return outcome ?? { rows: [], rowCount: null }
    })
  }
  return {
    state,
    restore: () => {
      proto.connect = originals.connect
      proto.end = originals.end
      proto.query = originals.query
    },
  }
}

const PG_EDIT_ROWS = [
  { relkind: 'r', name: 'id', type: 'bigint', nullable: false, generated: false, hasdef: true, identity: false, pkOrd: 1 },
  { relkind: 'r', name: 'name', type: 'text', nullable: true, generated: false, hasdef: false, identity: false, pkOrd: 0 },
  { relkind: 'r', name: 'g', type: 'integer', nullable: true, generated: true, hasdef: false, identity: false, pkOrd: 0 },
]

test('PostgreSQL mutation uses one client transaction, parameterized DML, rowMode arrays and exact locked-row checks', async (t) => {
  // fresh clone per invocation because the driver/server adapter must not share state
  const catalogRows = () => PG_EDIT_ROWS.map((row) => ({ ...row }))
  const handler = {
    catalog: () => ({ rows: catalogRows() }),
    select(sql, values) {
      if (values[0] === '2') return { rows: [['2', 'bye']], rowCount: 1 }
      return { rows: [['9007199254740993', 'old']], rowCount: 1 }
    },
    dml(sql) { return { rowCount: 1, rows: [] } },
  }
  const fake = installFakePg(handler)
  t.after(() => fake.restore())
  const operations = [
    { op: 'update', key: { id: num('9007199254740993') }, changes: { name: text('O\'Brien') }, original: { name: text('old') } },
    { op: 'insert', values: { id: num('5'), name: text('new') } },
    { op: 'delete', key: { id: num('2') }, original: { id: num('2'), name: text('bye') } },
  ]
  const result = await runPostgres({
    kind: 'mutate-table', target: PG_TARGET, secrets: { password: 'secret-pw' },
    options: { timeoutMs: 9000, schema: 'public', table: 'items', operations },
  })
  assert.equal(result.committed, true)
  assert.deepEqual(result.applied, { inserted: 1, updated: 1, deleted: 1 })
  assert.equal(result.operationCount, 3)
  assert.equal(fake.state.connects, 1)
  assert.equal(fake.state.ends, 1)
  const entries = fake.state.queries
  assert.equal(entries[0].text, 'SET statement_timeout = 9000')
  assert.equal(entries[1].text, 'SET lock_timeout = 2000')
  assert.equal(entries[2].text, 'BEGIN')
  assert.match(entries[3].text, /c\.relkind/)
  assert.match(entries[3].text, /indnkeyatts/)
  assert.ok(!entries[3].text.includes('information_schema'))
  assert.deepEqual(entries[3].values, ['public', 'items'])
  const expected = [
    ['SELECT', 'SELECT "id", "name" FROM "public"."items" WHERE "id" = $1 LIMIT 2 FOR UPDATE', ['9007199254740993']],
    ['UPDATE', 'UPDATE "public"."items" SET "name" = $1 WHERE "id" = $2', ["O'Brien", '9007199254740993']],
    ['INSERT', 'INSERT INTO "public"."items" ("id", "name") VALUES ($1, $2)', ['5', 'new']],
    ['SELECT', 'SELECT "id", "name" FROM "public"."items" WHERE "id" = $1 LIMIT 2 FOR UPDATE', ['2']],
    ['DELETE', 'DELETE FROM "public"."items" WHERE "id" = $1', ['2']],
  ]
  assert.equal(entries.length, 4 + expected.length + 1)
  for (let i = 0; i < expected.length; i++) {
    const entry = entries[4 + i]
    assert.equal(entry.kind, 'simple')
    assert.ok(entry.text.startsWith(expected[i][0] + ' '), entry.text)
    assert.equal(entry.text, expected[i][1])
    assert.deepEqual(entry.values, expected[i][2])
    if (expected[i][0] === 'SELECT') assert.equal(entry.rowMode, 'array')
  }
  assert.equal(entries.at(-1).text, 'COMMIT')
  for (const entry of entries.slice(4, -1)) {
    assert.ok(!entry.text.includes("O'Brien") && !entry.text.includes('9007199254740993') && !entry.text.includes('bye'))
  }
})

test('PostgreSQL mutation maps conflicts, constraints, commit failure, rollback failure and read-only relations', async (t) => {
  {
    const fake = installFakePg({
      catalog: () => ({ rows: PG_EDIT_ROWS }),
      select: () => ({ rows: [['1', 'OLD']], rowCount: 1 }),
      dml: () => { throw new Error('DML must not run after strict conflict') },
      lifecycle: () => undefined,
    })
    t.after(() => fake.restore())
    const result = await runPostgres({
      kind: 'mutate-table', target: PG_TARGET, secrets: { password: 'pw' },
      options: { timeoutMs: 9000, schema: 'public', table: 'items', operations: [
        { op: 'update', key: { id: num('1') }, changes: { name: text('next') }, original: { name: text('old') } },
      ] },
    })
    fake.restore()
    assert.equal(result.mutationError.code, 'EDIT_CONFLICT')
    assert.equal(result.mutationError.status, 409)
    assert.deepEqual(result.mutationError.details, { operationIndex: 0, op: 'update', reason: 'value_changed', rolledBack: true })
    const texts = fake.state.queries.map((entry) => entry.text)
    assert.ok(texts.includes('ROLLBACK'))
    assert.ok(!texts.includes('COMMIT'))
    assert.equal(fake.state.ends, 1)
    assert.equal(texts.filter((text) => text.startsWith('UPDATE ')).length, 0)
  }
  {
    const dmlError = Object.assign(new Error('duplicate key value violates unique constraint "items_pkey" secret-value'), {
      code: '23505', constraint: 'items_pkey', detail: 'Key (id)=(secret-value) already exists.',
    })
    const fake = installFakePg({
      catalog: () => ({ rows: PG_EDIT_ROWS }),
      dml: () => { throw dmlError },
      lifecycle: () => undefined,
    })
    t.after(() => fake.restore())
    const result = await runPostgres({
      kind: 'mutate-table', target: PG_TARGET, secrets: { password: 'pw' },
      options: { timeoutMs: 9000, schema: 'public', table: 'items', operations: [
        { op: 'insert', values: { id: num('1'), name: text('secret-value') } },
        { op: 'insert', values: { id: num('2'), name: text('never') } },
      ] },
    })
    fake.restore()
    assert.equal(result.mutationError.code, 'EDIT_CONSTRAINT')
    assert.equal(result.mutationError.status, 409)
    assert.equal(result.mutationError.details.operationIndex, 0)
    assert.equal(result.mutationError.details.op, 'insert')
    assert.equal(result.mutationError.details.sqlState, '23505')
    assert.equal(result.mutationError.details.driverCode, '23505')
    assert.equal(result.mutationError.details.constraint, 'items_pkey')
    assert.equal(result.mutationError.details.rolledBack, true)
    assert.ok(!JSON.stringify(result).includes('secret-value'))
    assert.equal(fake.state.queries.filter((entry) => entry.text.startsWith('INSERT ')).length, 1)
    assert.ok(fake.state.queries.some((entry) => entry.text === 'ROLLBACK'))
    assert.equal(fake.state.ends, 1)
  }
  {
    const fake = installFakePg({
      catalog: () => ({ rows: PG_EDIT_ROWS }),
      dml: () => ({ rowCount: 1, rows: [] }),
      lifecycle(text) { return text === 'COMMIT' ? new Error('connection terminated during commit') : undefined },
    })
    t.after(() => fake.restore())
    const result = await runPostgres({
      kind: 'mutate-table', target: PG_TARGET, secrets: { password: 'pw' },
      options: { timeoutMs: 9000, schema: 'public', table: 'items', operations: [{ op: 'insert', values: { id: num('1'), name: text('x') } }] },
    })
    fake.restore()
    assert.equal(result.mutationError.code, 'EDIT_OUTCOME_UNKNOWN')
    assert.equal(result.mutationError.status, 503)
    assert.deepEqual(result.mutationError.details, { commitAttempted: true, mayHaveCommitted: true })
    assert.ok(!fake.state.queries.some((entry) => entry.text === 'ROLLBACK'))
    assert.equal(fake.state.ends, 1)
  }
  {
    const fake = installFakePg({
      catalog: () => ({ rows: PG_EDIT_ROWS }),
      dml: () => { throw Object.assign(new Error('constraint'), { code: '23505' }) },
      lifecycle(text) { return text === 'ROLLBACK' ? new Error('rollback failed') : undefined },
    })
    t.after(() => fake.restore())
    const result = await runPostgres({
      kind: 'mutate-table', target: PG_TARGET, secrets: { password: 'pw' },
      options: { timeoutMs: 9000, schema: 'public', table: 'items', operations: [{ op: 'insert', values: { id: num('1'), name: text('x') } }] },
    })
    fake.restore()
    assert.equal(result.mutationError.code, 'EDIT_OUTCOME_UNKNOWN')
    assert.equal(result.mutationError.status, 503)
    assert.equal(result.mutationError.details.commitAttempted, false)
    assert.equal(result.mutationError.details.mayHaveCommitted, true)
    assert.equal(result.mutationError.details.operationIndex, 0)
    assert.equal(Object.hasOwn(result.mutationError.details, 'rolledBack'), false)
    assert.equal(fake.state.ends, 1)
  }
  for (const [relkind, reason] of [['v', 'EDIT_VIEW_READ_ONLY'], ['m', 'EDIT_VIEW_READ_ONLY'], ['f', 'EDIT_NOT_BASE_TABLE'], ['p', 'EDIT_NO_PRIMARY_KEY']]) {
    const rows = relkind === 'p'
      ? [{ relkind: 'p', name: 'a', type: 'integer', nullable: false, generated: false, hasdef: false, identity: false, pkOrd: 0 }]
      : [{ relkind, name: 'id', type: 'integer', nullable: false, generated: false, hasdef: false, identity: false, pkOrd: 1 }]
    const fake = installFakePg({
      catalog: () => ({ rows }),
      dml: () => { throw new Error('DML must not run for unsupported relations') },
      lifecycle: () => undefined,
    })
    t.after(() => fake.restore())
    const op = relkind === 'p'
      ? { op: 'update', key: { a: num('1') }, changes: { a: num('2') }, original: { a: num('1') } }
      : { op: 'insert', values: {} }
    const result = await runPostgres({
      kind: 'mutate-table', target: PG_TARGET, secrets: { password: 'pw' },
      options: { timeoutMs: 9000, schema: 'public', table: 'items', operations: [op] },
    })
    fake.restore()
    assert.equal(result.mutationError.code, 'EDIT_UNSUPPORTED', relkind)
    assert.equal(result.mutationError.status, 409)
    assert.equal(result.mutationError.details.reason, reason)
    assert.equal(result.mutationError.details.rolledBack, true)
    assert.equal(fake.state.queries.filter((entry) => entry.text.startsWith('INSERT ') || entry.text.startsWith('UPDATE ')).length, 0)
    assert.ok(fake.state.queries.some((entry) => entry.text === 'ROLLBACK'))
  }
})

test('PostgreSQL tableData attaches full edit metadata including real primary key', async (t) => {
  const rows = [
    { relkind: 'r', name: 'id', type: 'integer', nullable: false, generated: false, hasdef: true, identity: false, pkOrd: 1 },
    { relkind: 'r', name: 'name', type: 'text', nullable: true, generated: false, hasdef: false, identity: false, pkOrd: 0 },
  ]
  const fake = installFakePg({
    catalog: () => ({ rows }),
    streamFields: [{ name: 'id' }, { name: 'name' }],
    streamRows: [[1, 'alpha'], [2, 'beta']],
  })
  t.after(() => fake.restore())
  const result = await runPostgres({
    kind: 'table-data', target: PG_TARGET, secrets: { password: 'pw' },
    options: { timeoutMs: 9000, schema: 'public', table: 'items', limit: 1, offset: 0 },
  })
  assert.equal(result.rowCount, 1)
  assert.equal(result.hasMore, true)
  assert.equal(result.edit.supported, true)
  assert.equal(result.edit.engine, 'postgresql')
  assert.equal(result.edit.transactional, true)
  assert.deepEqual(result.edit.primaryKey, ['id'])
  assert.deepEqual(result.edit.columns.map((column) => column.name), ['id', 'name'])
  assert.equal(result.edit.columns[0].primaryKey, true)
  assert.equal(result.edit.columns[0].hasDefault, true)
  assert.equal(fake.state.connects, 1)
  assert.equal(fake.state.ends, 1)
})

// ---------------------------------------------------------------------------
// Real SQLite worker integration (service + API route)
// ---------------------------------------------------------------------------

async function realSqliteFixture(t) {
  const root = await makeTemp(t)
  const ws = await makeWorkspace(t, root, 'ws')
  await mkdir(join(ws.path, 'data'), { recursive: true })
  const file = join(ws.path, 'data', 'v5.db')
  const db = new DatabaseSync(file)
  try {
    db.exec(`
      CREATE TABLE items(
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        note TEXT,
        qty INTEGER DEFAULT 7,
        price NUMERIC,
        flag BOOLEAN,
        doubled INTEGER GENERATED ALWAYS AS (qty * 2) STORED
      );
      INSERT INTO items(id, name, note, qty, price, flag) VALUES
        (1, 'alpha', 'x', 3, 1.50, 1),
        (2, 'beta', NULL, 4, 2.25, 0);
      CREATE TABLE no_pk(a TEXT, b INTEGER DEFAULT 5);
      INSERT INTO no_pk(a) VALUES ('one');
      CREATE TABLE defaults_only(id INTEGER PRIMARY KEY, v TEXT DEFAULT 'd', n INTEGER DEFAULT 9);
      CREATE TABLE composite(a TEXT, b INTEGER, val TEXT, PRIMARY KEY (b, a));
      INSERT INTO composite(a, b, val) VALUES ('x', 1, 'v1'), ('y', 2, 'v2');
      CREATE TABLE big_pk(id INTEGER PRIMARY KEY, v TEXT);
      CREATE VIEW item_view AS SELECT id, name FROM items;
    `)
  } finally {
    db.close()
  }
  const service = createWorkbenchService({
    workspaceRegistry: registryFor([ws]),
    dataDirectory: join(root, 'plugin-data'),
  })
  t.after(async () => { await service.dispose() })
  const saved = await service.save(ws.id, null, { kind: 'sqlite', name: 'SQLite v5', sqlitePath: 'data/v5.db' })
  return { root, ws, service, saved, file }
}

test('real SQLite tableData.edit reports full ordered columns, generated flags, defaults and real primary keys', async (t) => {
  const { ws, service, saved } = await realSqliteFixture(t)
  const items = await service.tableData(ws.id, saved.id, { schema: 'main', table: 'items', orderBy: 'id' })
  assert.deepEqual(items.edit, {
    supported: true, tableType: 'table', engine: 'sqlite', transactional: true,
    canInsert: true, canUpdate: true, canDelete: true, reasonCode: null,
    columns: [
      { name: 'id', type: 'INTEGER', nullable: true, primaryKey: true, generated: false, hasDefault: true },
      { name: 'name', type: 'TEXT', nullable: false, primaryKey: false, generated: false, hasDefault: false },
      { name: 'note', type: 'TEXT', nullable: true, primaryKey: false, generated: false, hasDefault: false },
      { name: 'qty', type: 'INTEGER', nullable: true, primaryKey: false, generated: false, hasDefault: true },
      { name: 'price', type: 'NUMERIC', nullable: true, primaryKey: false, generated: false, hasDefault: false },
      { name: 'flag', type: 'BOOLEAN', nullable: true, primaryKey: false, generated: false, hasDefault: false },
      { name: 'doubled', type: 'INTEGER', nullable: true, primaryKey: false, generated: true, hasDefault: false },
    ],
    primaryKey: ['id'],
  })
  assert.deepEqual(items.rows[0], [1, 'alpha', 'x', 3, 1.5, 1, 6])
  assert.deepEqual(items.rows[1], [2, 'beta', null, 4, 2.25, 0, 8])

  const composite = await service.tableData(ws.id, saved.id, { schema: 'main', table: 'composite', orderBy: 'b' })
  assert.deepEqual(composite.edit.primaryKey, ['b', 'a'])
  assert.deepEqual(composite.edit.columns.map((column) => [column.name, column.primaryKey]), [['a', true], ['b', true], ['val', false]])

  const noPk = await service.tableData(ws.id, saved.id, { schema: 'main', table: 'no_pk' })
  assert.equal(noPk.edit.supported, true)
  assert.equal(noPk.edit.canInsert, true)
  assert.equal(noPk.edit.canUpdate, false)
  assert.equal(noPk.edit.canDelete, false)
  assert.equal(noPk.edit.reasonCode, 'EDIT_NO_PRIMARY_KEY')
  assert.deepEqual(noPk.edit.primaryKey, [])
  assert.equal(noPk.edit.columns[1].hasDefault, true)

  const view = await service.tableData(ws.id, saved.id, { schema: 'main', table: 'item_view' })
  assert.equal(view.edit.supported, false)
  assert.equal(view.edit.tableType, 'view')
  assert.equal(view.edit.engine, 'sqlite')
  assert.equal(view.edit.transactional, false)
  assert.equal(view.edit.canInsert, false)
  assert.equal(view.edit.canUpdate, false)
  assert.equal(view.edit.canDelete, false)
  assert.equal(view.edit.reasonCode, 'EDIT_VIEW_READ_ONLY')
  assert.deepEqual(view.edit.columns.map((column) => column.name), ['id', 'name'])
  assert.deepEqual(view.edit.primaryKey, [])
})

test('real SQLite mutateTable applies delete/update/insert/defaults strictly in request order and commits', async (t) => {
  const { ws, service, saved } = await realSqliteFixture(t)
  const result = await service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'items', operations: [
      { op: 'delete', key: { id: num('2') }, original: { id: num('2'), name: text('beta'), note: nul, qty: num('4'), price: num('2.25'), flag: num('0') } },
      { op: 'insert', values: { id: num('2'), name: text('beta2'), note: dflt, qty: num('5'), price: num('2.25'), flag: bool(true) } },
      { op: 'update', key: { id: num('1') }, changes: { name: text('ALPHA'), note: text('updated'), qty: num('10') }, original: { name: text('alpha'), note: text('x'), qty: num('3') } },
      { op: 'insert', values: { id: num('10'), name: text('explicit'), note: dflt, qty: dflt, price: num('99.95') } },
    ],
  })
  assert.equal(result.committed, true)
  assert.deepEqual(result.applied, { inserted: 2, updated: 1, deleted: 1 })
  assert.equal(result.operationCount, 4)
  assert.equal(typeof result.durationMs, 'number')
  const after = await service.tableData(ws.id, saved.id, { schema: 'main', table: 'items', orderBy: 'id' })
  assert.deepEqual(after.rows, [
    [1, 'ALPHA', 'updated', 10, 1.5, 1, 20],
    [2, 'beta2', null, 5, 2.25, 1, 10],
    [10, 'explicit', null, 7, 99.95, null, 14],
  ])

  // Empty/omitted concrete values use INSERT ... DEFAULT VALUES.
  const defaults = await service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'defaults_only', operations: [{ op: 'insert', values: {} }],
  })
  assert.deepEqual(defaults.applied, { inserted: 1, updated: 0, deleted: 0 })
  assert.deepEqual((await service.tableData(ws.id, saved.id, { schema: 'main', table: 'defaults_only' })).rows, [[1, 'd', 9]])

  // No-PK table accepts inserts (and column defaults) but refuses update/delete.
  const noPkInsert = await service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'no_pk', operations: [{ op: 'insert', values: { a: text('two'), b: dflt } }, { op: 'insert', values: { a: text('three'), b: num('8') } }],
  })
  assert.deepEqual(noPkInsert.applied, { inserted: 2, updated: 0, deleted: 0 })
  assert.deepEqual((await service.tableData(ws.id, saved.id, { schema: 'main', table: 'no_pk', orderBy: 'a' })).rows, [['one', 5], ['three', 8], ['two', 5]])
  await rejectsUnsupported(() => service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'no_pk', operations: [{ op: 'update', key: { a: text('one') }, changes: { b: num('1') }, original: { b: num('5') } }],
  }), 'EDIT_NO_PRIMARY_KEY')
  await rejectsUnsupported(() => service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'no_pk', operations: [{ op: 'delete', key: { a: text('one') }, original: { a: text('one'), b: num('5') } }],
  }), 'EDIT_NO_PRIMARY_KEY')
  assert.deepEqual((await service.tableData(ws.id, saved.id, { schema: 'main', table: 'no_pk', orderBy: 'a' })).rows, [['one', 5], ['three', 8], ['two', 5]])

  // Composite PK key order is catalog ordinal order, independent of key object order.
  const composite = await service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'composite', operations: [
      { op: 'update', key: { a: text('x'), b: num('1') }, changes: { val: text('changed') }, original: { val: text('v1') } },
    ],
  })
  assert.deepEqual(composite.applied, { inserted: 0, updated: 1, deleted: 0 })
  assert.deepEqual((await service.tableData(ws.id, saved.id, { schema: 'main', table: 'composite', orderBy: 'b' })).rows, [['x', 1, 'changed'], ['y', 2, 'v2']])

  // > Number.MAX_SAFE_INTEGER integer PK is compared/bound as BigInt/message-free exact decimal.
  await service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'big_pk', operations: [{ op: 'insert', values: { id: num('9007199254740993'), v: text('big') } }],
  })
  const bigUpdate = await service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'big_pk', operations: [
      { op: 'update', key: { id: num('9007199254740993') }, changes: { v: text('big2') }, original: { v: text('big') } },
    ],
  })
  assert.deepEqual(bigUpdate.applied, { inserted: 0, updated: 1, deleted: 0 })
  const bigRows = await service.tableData(ws.id, saved.id, { schema: 'main', table: 'big_pk' })
  assert.deepEqual(bigRows.rows, [['9007199254740993', 'big2']])
  assert.deepEqual(bigRows.cellMeta, [['b', 's']])
})

test('real SQLite failed batches roll back every earlier effect; conflicts and constraints report truthful details', async (t) => {
  const { ws, service, saved } = await realSqliteFixture(t)
  const snapshot = async () => (await service.tableData(ws.id, saved.id, { schema: 'main', table: 'items', orderBy: 'id' })).rows
  const before = await snapshot()

  // Conflict on operation index 2 after an insert and an update: both are rolled back.
  await assert.rejects(() => service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'items', operations: [
      { op: 'insert', values: { id: num('20'), name: text('temporary') } },
      { op: 'update', key: { id: num('1') }, changes: { note: text('should rollback') }, original: { note: text('x') } },
      { op: 'delete', key: { id: num('2') }, original: { id: num('2'), name: text('wrong original'), note: nul, qty: num('4'), price: num('2.25'), flag: num('0') } },
    ],
  }), (error) => {
    assert.equal(error.code, 'EDIT_CONFLICT')
    assert.equal(error.status, 409)
    assert.deepEqual(error.details, { operationIndex: 2, op: 'delete', reason: 'value_changed', rolledBack: true })
    return true
  })
  assert.deepEqual(await snapshot(), before)

  // Case change alone is a strict value mismatch (no collation-based compare for original).
  await assert.rejects(() => service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'items', operations: [
      { op: 'update', key: { id: num('1') }, changes: { name: text('next') }, original: { name: text('ALPHA') } },
    ],
  }), (error) => error.code === 'EDIT_CONFLICT' && error.details.reason === 'value_changed' && error.details.rolledBack === true)
  // Trailing space and NULL-vs-empty are also strict mismatches.
  await assert.rejects(() => service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'items', operations: [
      { op: 'update', key: { id: num('1') }, changes: { name: text('next') }, original: { name: text('alpha ') } },
    ],
  }), (error) => error.code === 'EDIT_CONFLICT' && error.details.reason === 'value_changed')
  await assert.rejects(() => service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'items', operations: [
      { op: 'update', key: { id: num('2') }, changes: { note: text('n') }, original: { note: text('') } },
    ],
  }), (error) => error.code === 'EDIT_CONFLICT' && error.details.reason === 'value_changed')
  // Missing target row.
  await assert.rejects(() => service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'items', operations: [
      { op: 'update', key: { id: num('999') }, changes: { name: text('x') }, original: { name: text('y') } },
    ],
  }), (error) => error.code === 'EDIT_CONFLICT' && error.details.reason === 'row_missing' && error.details.operationIndex === 0 && error.details.rolledBack === true)
  await assert.rejects(() => service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'items', operations: [
      { op: 'delete', key: { id: num('999') }, original: { id: num('999'), name: text('y'), note: nul, qty: num('1'), price: nul, flag: nul } },
    ],
  }), (error) => error.code === 'EDIT_CONFLICT' && error.details.reason === 'row_missing')
  assert.deepEqual(await snapshot(), before)

  // Constraint violation on second insert rolls back the first insert too.
  await assert.rejects(() => service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'items', operations: [
      { op: 'insert', values: { id: num('21'), name: text('temporary') } },
      { op: 'insert', values: { id: num('1'), name: text('duplicate pk') } },
    ],
  }), (error) => {
    assert.equal(error.code, 'EDIT_CONSTRAINT')
    assert.equal(error.status, 409)
    assert.equal(error.details.operationIndex, 1)
    assert.equal(error.details.op, 'insert')
    assert.equal(error.details.rolledBack, true)
    assert.equal(typeof error.details.driverCode, 'string')
    assert.ok(!JSON.stringify(error).includes('duplicate pk'))
    return true
  })
  await assert.rejects(() => service.mutateTable(ws.id, saved.id, {
    schema: 'main', table: 'items', operations: [{ op: 'insert', values: { id: num('30') } }],
  }), (error) => error.code === 'EDIT_CONSTRAINT' && error.details.rolledBack === true && error.details.operationIndex === 0)
  assert.deepEqual(await snapshot(), before)
})

test('real SQLite catalog-level refusals happen before any DML and leave data unchanged', async (t) => {
  const { ws, service, saved } = await realSqliteFixture(t)
  const snapshot = async () => (await service.tableData(ws.id, saved.id, { schema: 'main', table: 'items', orderBy: 'id' })).rows
  const before = await snapshot()
  const mutate = (operations, table = 'items', extra = {}) => service.mutateTable(ws.id, saved.id, { schema: 'main', table, operations, ...extra })
  const unsupported = async (operations, reason, table = 'items', extra = {}) => {
    await assert.rejects(() => mutate(operations, table, extra), (error) => {
      assert.equal(error.code, 'EDIT_UNSUPPORTED', reason)
      assert.equal(error.status, 409)
      assert.equal(error.details.reason, reason)
      if (reason === 'EDIT_DEFAULT_UNSUPPORTED') {
        // Rejected at the Host before spawning a worker; no transaction started.
        assert.equal(Object.hasOwn(error.details, 'rolledBack'), false)
      } else {
        assert.equal(error.details.rolledBack, true)
      }
      return true
    })
  }

  await unsupported([{ op: 'insert', values: { id: num('9'), name: text('x'), doubled: num('1') } }], 'EDIT_GENERATED_COLUMN')
  await unsupported([{ op: 'insert', values: { nope: text('x') } }], 'EDIT_UNKNOWN_COLUMN')
  await assert.rejects(() => mutate([{ op: 'insert', values: { id: num('9'), name: text('x'), doubled: num('1') } }]), (error) => {
    assert.equal(error.details.operationIndex, 0)
    assert.equal(error.details.op, 'insert')
    return true
  })
  await unsupported([{ op: 'update', key: { id: num('1') }, changes: { id: num('2') }, original: { id: num('1') } }], 'EDIT_PRIMARY_KEY_READONLY')
  await unsupported([{ op: 'update', key: { id: num('1') }, changes: { doubled: num('2') }, original: { doubled: num('6') } }], 'EDIT_GENERATED_COLUMN')
  await unsupported([{ op: 'update', key: { id: num('1') }, changes: { nope: text('2') }, original: { nope: num('6') } }], 'EDIT_UNKNOWN_COLUMN')
  await unsupported([{ op: 'update', key: { id: num('1'), extra: text('x') }, changes: { note: text('n') }, original: { note: text('x') } }], 'EDIT_KEY_MISMATCH')
  await unsupported([{ op: 'update', key: { name: text('alpha') }, changes: { note: text('n') }, original: { note: text('x') } }], 'EDIT_KEY_MISMATCH')
  await unsupported([{ op: 'update', key: { id: num('1') }, changes: { qty: dflt }, original: { qty: num('3') } }], 'EDIT_DEFAULT_UNSUPPORTED')
  await unsupported([{ op: 'delete', key: { id: num('1') }, original: { id: num('1'), name: text('alpha') } }], 'EDIT_ORIGINAL_MISMATCH')
  await unsupported([{ op: 'delete', key: { id: num('1') }, original: { id: num('1'), name: text('alpha'), note: text('x'), qty: num('3'), price: num('1.50'), flag: num('1'), doubled: num('6') } }], 'EDIT_ORIGINAL_MISMATCH')
  await unsupported([{ op: 'insert', values: { id: num('9'), name: text('x') } }], 'EDIT_VIEW_READ_ONLY', 'item_view')
  assert.deepEqual(await snapshot(), before)

  // API-level validation fails before a worker could run.
  await assert.rejects(() => mutate([{ op: 'update', key: { id: num('1') }, changes: { name: text('x') }, original: {} }]), (error) => (
    error.code === 'VALIDATION' && error.status === 400
  ))
  await assert.rejects(() => mutate([{ op: 'insert', values: { name: num('1e3') } }]), (error) => error.code === 'VALIDATION' && error.status === 400)
  await assert.rejects(() => mutate([{ op: 'insert', values: {} }], 'items', { schema: 'temp' }), (error) => error.code === 'INVALID_IDENTIFIER' && error.status === 400)
  await assert.rejects(() => mutate([{ op: 'insert', values: {} }], 'items', { database: 'temp' }), (error) => error.code === 'INVALID_IDENTIFIER' && error.status === 400)
  assert.deepEqual(await snapshot(), before)
})

test('HTTP mutateTable route validates, dispatches and returns committed/error details', async (t) => {
  const { ws, service, saved } = await realSqliteFixture(t)
  const request = (body) => handleApiRequest(new Request('http://127.0.0.1/api/dbWorkbench', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), service)
  const base = { action: 'mutateTable', workspaceId: ws.id, connectionId: saved.id, schema: 'main', table: 'defaults_only' }

  let response = await request({ ...base, operations: [{ op: 'insert', values: {} }] })
  assert.equal(response.status, 200)
  let payload = await response.json()
  assert.equal(payload.ok, true)
  assert.equal(payload.data.committed, true)
  assert.deepEqual(payload.data.applied, { inserted: 1, updated: 0, deleted: 0 })
  assert.equal(payload.data.operationCount, 1)

  // Conflict returns HTTP 409 with structured details.
  response = await request({ ...base, table: 'items', operations: [
    { op: 'update', key: { id: num('1') }, changes: { note: text('n') }, original: { note: text('wrong') } },
  ] })
  assert.equal(response.status, 409)
  payload = await response.json()
  assert.deepEqual(payload, { ok: false, error: { code: 'EDIT_CONFLICT', message: 'The row changed since it was loaded.', details: { operationIndex: 0, op: 'update', reason: 'value_changed', rolledBack: true } } })

  // Constraint error returns HTTP 409 EDIT_CONSTRAINT.
  response = await request({ ...base, table: 'items', operations: [{ op: 'insert', values: { id: num('1'), name: text('dup') } }] })
  assert.equal(response.status, 409)
  payload = await response.json()
  assert.equal(payload.ok, false)
  assert.equal(payload.error.code, 'EDIT_CONSTRAINT')
  assert.equal(payload.error.details.rolledBack, true)
  assert.equal(payload.error.details.operationIndex, 0)

  // Read-only view -> 409 EDIT_UNSUPPORTED.
  response = await request({ ...base, table: 'item_view', operations: [{ op: 'insert', values: { id: num('1'), name: text('x') } }] })
  assert.equal(response.status, 409)
  payload = await response.json()
  assert.equal(payload.error.code, 'EDIT_UNSUPPORTED')
  assert.equal(payload.error.details.reason, 'EDIT_VIEW_READ_ONLY')
  assert.equal(payload.error.details.rolledBack, true)

  // SQLite UPDATE DEFAULT is refused at the Host before spawning a worker; no details lost.
  response = await request({ ...base, table: 'items', operations: [
    { op: 'insert', values: { id: num('30'), name: text('never') } },
    { op: 'update', key: { id: num('1') }, changes: { qty: dflt }, original: { qty: num('3') } },
  ] })
  assert.equal(response.status, 409)
  payload = await response.json()
  assert.equal(payload.error.code, 'EDIT_UNSUPPORTED')
  assert.deepEqual(payload.error.details, { reason: 'EDIT_DEFAULT_UNSUPPORTED', operationIndex: 1, op: 'update', column: 'qty' })
  assert.equal((await service.tableData(ws.id, saved.id, { schema: 'main', table: 'items' })).rows.some((row) => row[0] === 30), false)

  // Root/operation shape violations -> 400 VALIDATION; no side effects.
  for (const body of [
    { ...base, operations: [], extra: true },
    { ...base, operations: [] },
    { ...base, operations: [{ op: 'insert', values: {}, sql: 'DROP TABLE items' }] },
    { ...base, operations: [{ op: 'insert', values: { name: { kind: 'number', value: '1e3' } } }] },
    { ...base, operations: [{ op: 'update', key: { id: num('1') }, changes: { name: text('x') }, original: { other: text('x') } }] },
    { ...base, operations: [{ op: 'delete', key: { id: dflt }, original: {} }] },
  ]) {
    response = await request(body)
    assert.equal(response.status, 400, JSON.stringify(body).slice(0, 120))
    payload = await response.json()
    assert.equal(payload.ok, false)
    assert.equal(payload.error.code, 'VALIDATION')
  }

  // Stub-service dispatch check: exact wire fields and optional database forwarding.
  const calls = []
  const stub = { mutateTable: async (...args) => { calls.push(args); return { committed: true } } }
  const stubRequest = (body) => handleApiRequest(new Request('http://127.0.0.1/api/dbWorkbench', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), stub)
  response = await stubRequest({ ...base, operations: [{ op: 'insert', values: { name: dflt } }] })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, data: { committed: true } })
  assert.deepEqual(calls.at(-1).slice(0, 2), [ws.id, saved.id])
  assert.deepEqual(calls.at(-1)[2], { schema: 'main', table: 'defaults_only', operations: [{ op: 'insert', values: { name: { kind: 'default' } } }] })
  assert.equal(Object.hasOwn(calls.at(-1)[2], 'database'), false)
  assert.equal(calls.at(-1)[3].signal instanceof AbortSignal, true)
  response = await stubRequest({ ...base, database: 'shop', operations: [{ op: 'insert', values: {} }] })
  assert.equal(response.status, 200)
  assert.equal(calls.at(-1)[2].database, 'shop')
})

// ---------------------------------------------------------------------------
// Service routing and runner-level failure classification (mocked runner)
// ---------------------------------------------------------------------------

test('service mutateTable validates before spawn, routes dialect targets, and maps failure envelopes/timeouts', async (t) => {
  const root = await makeTemp(t)
  const wsA = await makeWorkspace(t, root, 'workspace-a')
  const wsB = await makeWorkspace(t, root, 'workspace-b')
  const operationsLog = []
  let nextOutcome
  const service = createWorkbenchService({
    workspaceRegistry: registryFor([wsA, wsB]),
    dataDirectory: join(root, 'plugin-data'),
    runOperation: async (operation) => {
      operationsLog.push(JSON.parse(JSON.stringify(operation)))
      if (typeof nextOutcome === 'function') return nextOutcome(operation)
      if (nextOutcome instanceof Error) throw nextOutcome
      if (nextOutcome !== undefined) return nextOutcome
      return { committed: true, applied: { inserted: 1, updated: 0, deleted: 0 }, operationCount: 1, durationMs: 3 }
    },
  })
  t.after(async () => { await service.dispose() })
  const mysqlShop = await service.save(wsA.id, null, { ...MYSQL_DRAFT, name: 'MySQL shop', database: 'shop' }, { password: 'secret-shop' })
  const pgGuide = await service.save(wsA.id, null, { ...PG_DRAFT, name: 'PG guide', database: 'guide' }, { password: 'secret-guide' })
  const pgNoDefault = await service.save(wsA.id, null, { ...PG_DRAFT, name: 'PG no default' }, { password: 'secret-pg2' })
  await mkdir(join(wsA.path, 'data'), { recursive: true })
  {
    const db = new DatabaseSync(join(wsA.path, 'data', 'v5.db'))
    try { db.exec('CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT)') } finally { db.close() }
  }
  const sqlite = await service.save(wsA.id, null, { kind: 'sqlite', name: 'SQLite', sqlitePath: 'data/v5.db' })

  const insertOp = [{ op: 'insert', values: { name: text('x') } }]
  // MySQL: schema defaults database; target database uses the requested schema.
  await service.mutateTable(wsA.id, mysqlShop.id, { schema: 'shop', table: 'orders', operations: insertOp })
  let op = operationsLog.at(-1)
  assert.equal(op.kind, 'mutate-table')
  assert.equal(op.driver, 'mysql')
  assert.equal(op.target.database, 'shop')
  assert.equal(op.secrets.password, 'secret-shop')
  assert.equal(op.options.schema, 'shop')
  assert.equal(op.options.table, 'orders')
  assert.deepEqual(op.options.operations, insertOp)
  assert.equal(typeof op.options.timeoutMs, 'number')
  assert.equal(Object.hasOwn(op.target, 'password'), false)
  // MySQL explicit database must match schema, and mismatches reject without spawn.
  await service.mutateTable(wsA.id, mysqlShop.id, { database: 'shop', schema: 'shop', table: 'orders', operations: insertOp })
  assert.equal(operationsLog.at(-1).target.database, 'shop')
  let count = operationsLog.length
  await assert.rejects(() => service.mutateTable(wsA.id, mysqlShop.id, { database: 'other', schema: 'shop', table: 'orders', operations: insertOp }), (error) => error.code === 'INVALID_IDENTIFIER' && error.status === 400)
  assert.equal(operationsLog.length, count)

  // PG: database defaults to record.database and can be overridden per request.
  await service.mutateTable(wsA.id, pgGuide.id, { schema: 'public', table: 'orders', operations: insertOp })
  op = operationsLog.at(-1)
  assert.equal(op.driver, 'postgres')
  assert.equal(op.target.database, 'guide')
  assert.equal(op.kind, 'mutate-table')
  await service.mutateTable(wsA.id, pgGuide.id, { database: 'reporting', schema: 'public', table: 'orders', operations: insertOp })
  assert.equal(operationsLog.at(-1).target.database, 'reporting')
  // A PostgreSQL connection always carries its guide database (default "postgres").
  await service.mutateTable(wsA.id, pgNoDefault.id, { schema: 'public', table: 'orders', operations: insertOp })
  assert.equal(operationsLog.at(-1).target.database, 'postgres')
  await service.mutateTable(wsA.id, pgNoDefault.id, { database: 'explicit', schema: 'public', table: 'orders', operations: insertOp })
  assert.equal(operationsLog.at(-1).target.database, 'explicit')
  count = operationsLog.length

  // SQLite: main only; database omitted or main; default update rejected before spawn.
  await service.mutateTable(wsA.id, sqlite.id, { schema: 'main', table: 'items', operations: insertOp })
  op = operationsLog.at(-1)
  assert.equal(op.driver, 'sqlite')
  assert.deepEqual(Object.keys(op.target), ['file'])
  assert.equal(op.kind, 'mutate-table')
  await service.mutateTable(wsA.id, sqlite.id, { database: 'main', schema: 'main', table: 'items', operations: insertOp })
  assert.equal(operationsLog.length, count + 2)
  count = operationsLog.length
  await assert.rejects(() => service.mutateTable(wsA.id, sqlite.id, { schema: 'main', table: 'items', operations: [
    { op: 'insert', values: { id: num('1'), name: text('x') } },
    { op: 'update', key: { id: num('1') }, changes: { name: text('y'), extra: dflt }, original: { name: text('x'), extra: nul } },
  ] }), (error) => error.code === 'EDIT_UNSUPPORTED' && error.status === 409 && error.details.reason === 'EDIT_DEFAULT_UNSUPPORTED' && error.details.operationIndex === 1 && error.details.op === 'update')
  await assert.rejects(() => service.mutateTable(wsA.id, sqlite.id, { schema: 'temp', table: 'items', operations: insertOp }), (error) => error.code === 'INVALID_IDENTIFIER')
  await assert.rejects(() => service.mutateTable(wsA.id, sqlite.id, { database: 'temp', schema: 'main', table: 'items', operations: insertOp }), (error) => error.code === 'INVALID_IDENTIFIER')
  assert.equal(operationsLog.length, count, 'invalid requests must not spawn a worker')

  // Ownership, identity and shape are enforced before spawn.
  await assert.rejects(() => service.mutateTable(wsB.id, mysqlShop.id, { schema: 'shop', table: 'orders', operations: insertOp }), (error) => error.code === 'CONNECTION_NOT_FOUND' && error.status === 404)
  for (const badOps of [
    [], [{ op: 'insert', values: {} }, { op: 'insert', values: { a: num('1e3') } }],
    [{ op: 'delete', key: { id: num('1') }, original: { id: dflt } }],
    [{ op: 'update', key: { id: num('1') }, changes: { a: text('x') }, original: { b: text('y') } }],
    [{ op: 'update', key: { id: num('1') }, changes: { a: text('x') }, original: { a: text('y') } }, { op: 'delete', key: { id: num('1.0') }, original: {} }],
    Array.from({ length: 201 }, () => ({ op: 'insert', values: {} })),
  ]) {
    await assert.rejects(() => service.mutateTable(wsA.id, mysqlShop.id, { schema: 'shop', table: 'orders', operations: badOps }), (error) => error.code === 'VALIDATION' && error.status === 400)
  }
  await assert.rejects(() => service.mutateTable(wsA.id, mysqlShop.id, { schema: 'bad\0schema', table: 'orders', operations: insertOp }), (error) => error.code === 'VALIDATION' && error.status === 400)
  assert.equal(operationsLog.length, count)

  // Structured driver failure envelope keeps exact details.
  nextOutcome = { mutationError: { code: 'EDIT_CONFLICT', message: 'The row no longer exists.', status: 409, details: { operationIndex: 0, op: 'delete', reason: 'row_missing', rolledBack: true } } }
  await assert.rejects(() => service.mutateTable(wsA.id, pgGuide.id, { schema: 'public', table: 'orders', operations: [{ op: 'delete', key: { id: num('1') }, original: {} }] }), (error) => {
    assert.equal(error.code, 'EDIT_CONFLICT')
    assert.equal(error.status, 409)
    assert.deepEqual(error.details, { operationIndex: 0, op: 'delete', reason: 'row_missing', rolledBack: true })
    return true
  })
  nextOutcome = { mutationError: { code: 'EDIT_OUTCOME_UNKNOWN', message: 'The transaction outcome is unknown.', status: 503, details: { commitAttempted: true, mayHaveCommitted: true } } }
  await assert.rejects(() => service.mutateTable(wsA.id, pgGuide.id, { schema: 'public', table: 'orders', operations: insertOp }), (error) => (
    error.code === 'EDIT_OUTCOME_UNKNOWN' && error.status === 503 && error.details.commitAttempted === true && error.details.mayHaveCommitted === true && !('rolledBack' in error.details)
  ))

  // Worker-level timeout / worker death cannot masquerade as ordinary query timeout/validation.
  for (const error of [
    new WorkbenchError('QUERY_TIMEOUT', 'The operation exceeded its time limit.', { status: 504 }),
    new WorkbenchError('WORKER_PROTOCOL_ERROR', 'The database worker returned no usable response.', { status: 500 }),
    new WorkbenchError('WORKER_START_FAILED', 'Worker failed.', { status: 500 }),
    new WorkbenchError('OPERATION_ABORTED', 'Cancelled.', { status: 499 }),
    new Error('unexpected transport failure'),
  ]) {
    nextOutcome = error
    await assert.rejects(() => service.mutateTable(wsA.id, pgGuide.id, { schema: 'public', table: 'orders', operations: insertOp }), (thrown) => (
      thrown.code === 'EDIT_OUTCOME_UNKNOWN' && thrown.status === 503
      && thrown.details.mayHaveCommitted === true && thrown.details.commitAttempted === false
      && Object.hasOwn(thrown.details, 'rolledBack') === false
    ), error.code ?? error.message)
  }

  // Driver-reported pre-transaction failures remain known and are not mislabeled unknown.
  for (const [error, expectedCode, expectedStatus] of [
    [new WorkbenchError('DB_CONNECT_REFUSED', 'The database server refused the connection.', { status: 502 }), 'DB_CONNECT_REFUSED', 502],
    [new WorkbenchError('EDIT_UNSUPPORTED', 'Only base tables.', { status: 409 }), 'EDIT_UNSUPPORTED', 409],
    [new WorkbenchError('VALIDATION', 'Invalid.', { status: 400 }), 'VALIDATION', 400],
  ]) {
    nextOutcome = error
    await assert.rejects(() => service.mutateTable(wsA.id, pgGuide.id, { schema: 'public', table: 'orders', operations: insertOp }), (thrown) => (
      thrown.code === expectedCode && thrown.status === expectedStatus
    ))
  }

  // A worker that returns success without a confirmed commit is never reported as committed.
  for (const malformed of [{ committed: false }, null, {}, { committed: 'yes' }]) {
    nextOutcome = malformed
    await assert.rejects(() => service.mutateTable(wsA.id, pgGuide.id, { schema: 'public', table: 'orders', operations: insertOp }), (error) => (
      error.code === 'EDIT_OUTCOME_UNKNOWN' && error.status === 503 && error.details.mayHaveCommitted === true && error.details.commitAttempted === false
    ))
  }
  nextOutcome = undefined
  const success = await service.mutateTable(wsA.id, pgGuide.id, { schema: 'public', table: 'orders', operations: insertOp })
  assert.equal(success.committed, true)
})
