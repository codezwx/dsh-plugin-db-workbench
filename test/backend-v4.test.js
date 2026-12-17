import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import mysql from 'mysql2'
import pg from 'pg'
import { handleApiRequest, validateRequest } from '../lib/api.js'
import {
  columnMetadataFromRows as mysqlColumnMetadata,
  runMysql,
  sessionSetupStatements,
} from '../lib/mysql-driver.js'
import {
  columnMetadataFromRows as pgColumnMetadata,
  runPostgres,
} from '../lib/postgres-driver.js'
import { createWorkbenchService } from '../lib/service.js'
import {
  buildTableQuery,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_FRAGMENT_CHARS,
  normalizeTableColumns,
  quoteTableIdentifier,
  validateTableFragments,
} from '../lib/table-query.js'
import { createSqliteFixture, makeTemp, makeWorkspace, registryFor } from './helpers.js'

const MYSQL_TARGET = { kind: 'mysql', host: 'mysql.example', port: 3306, username: 'reader', sslMode: 'disable' }
const PG_TARGET = { kind: 'postgres', host: 'pg.example', port: 5432, username: 'reader', sslMode: 'disable', database: 'app' }
const MYSQL_DRAFT = { kind: 'mysql', name: 'MySQL', host: 'mysql.example', port: 3306, username: 'reader', sslMode: 'verify-full' }
const PG_DRAFT = { kind: 'postgres', name: 'PostgreSQL', host: 'pg.example', port: 5432, username: 'reader', sslMode: 'verify-full' }

function validation(error) {
  assert.equal(error.code, 'VALIDATION')
  assert.equal(error.status, 400)
  return true
}

function optionsWithoutTimeout(operation) {
  const { timeoutMs, ...rest } = operation.options
  assert.equal(typeof timeoutMs, 'number')
  return rest
}

test('buildTableQuery composes safe controlled SELECTs with quoted identifiers for every dialect', () => {
  const sqlite = buildTableQuery('sqlite', { schema: 'main', table: 'weird "table', limit: 2, offset: 5 })
  assert.equal(sqlite.sql, 'SELECT *\nFROM "main"."weird ""table"\nLIMIT ? OFFSET ?')
  assert.deepEqual(sqlite.params, [3, 5])
  assert.equal(sqlite.columns, undefined)
  assert.equal(sqlite.where, undefined)
  assert.equal(sqlite.orderBy, undefined)

  const mysqlBuilt = buildTableQuery('mysql', {
    schema: 'sh op',
    table: 'we`ird',
    limit: 1,
    offset: 0,
    columns: ['id', 'na`me', 'id'],
    where: "active = 1 AND name = 'a;b'",
    orderBy: '`id` DESC, `na``me` ASC',
  })
  assert.deepEqual(mysqlBuilt.columns, ['id', 'na`me'])
  assert.equal(mysqlBuilt.sql, [
    'SELECT `id`, `na``me`',
    'FROM `sh op`.`we``ird`',
    'WHERE (',
    "active = 1 AND name = 'a;b'",
    ')',
    'ORDER BY',
    '`id` DESC, `na``me` ASC',
    'LIMIT ? OFFSET ?',
  ].join('\n'))
  assert.deepEqual(mysqlBuilt.params, [2, 0])

  const pgBuilt = buildTableQuery('postgres', {
    schema: 'Odd "Schema"',
    table: 'weird "table"',
    limit: 2,
    offset: 3,
    columns: ['Col "A"', 'id'],
    where: 'name IS DISTINCT FROM NULL',
    orderBy: '"Col ""A""" DESC',
  })
  assert.deepEqual(pgBuilt.columns, ['Col "A"', 'id'])
  assert.equal(pgBuilt.sql, [
    'SELECT "Col ""A""", "id"',
    'FROM "Odd ""Schema"""."weird ""table"""',
    'WHERE (',
    'name IS DISTINCT FROM NULL',
    ')',
    'ORDER BY',
    '"Col ""A""" DESC',
    'LIMIT $1 OFFSET $2',
  ].join('\n'))
  assert.deepEqual(pgBuilt.params, [3, 3])

  assert.equal(quoteTableIdentifier('postgres', 'a"b'), '"a""b"')
  assert.equal(quoteTableIdentifier('sqlite', 'a"b'), '"a""b"')
  assert.equal(quoteTableIdentifier('mysql', 'a`b'), '`a``b`')
  for (const dialect of ['sqlite', 'mysql', 'postgres']) {
    assert.throws(() => quoteTableIdentifier(dialect, ''), (error) => error.code === 'INVALID_IDENTIFIER' && error.status === 400)
    assert.throws(() => quoteTableIdentifier(dialect, 'a\0b'), (error) => error.code === 'INVALID_IDENTIFIER')
    assert.throws(() => buildTableQuery(dialect, { schema: '', table: 't', limit: 1, offset: 0 }), (error) => error.code === 'INVALID_IDENTIFIER')
    assert.throws(() => buildTableQuery(dialect, { schema: 's', table: '', limit: 1, offset: 0 }), (error) => error.code === 'INVALID_IDENTIFIER')
    assert.throws(() => buildTableQuery(dialect, { schema: 's', table: 't', limit: 0, offset: 0 }), validation)
    assert.throws(() => buildTableQuery(dialect, { schema: 's', table: 't', limit: 1, offset: -1 }), validation)
    assert.throws(() => buildTableQuery(dialect, { schema: 's', table: 't', limit: 1, offset: 0, columns: [] }), validation)
    assert.throws(() => buildTableQuery(dialect, { schema: 's', table: 't', limit: 1, offset: 0, columns: ['id', 5] }), validation)
    const blank = buildTableQuery(dialect, { schema: 's', table: 't', limit: 1, offset: 0, where: ' \n\t ', orderBy: '  ' })
    assert.equal(blank.sql, buildTableQuery(dialect, { schema: 's', table: 't', limit: 1, offset: 0 }).sql)
    const noOrder = buildTableQuery(dialect, { schema: 's', table: 't', limit: 1, offset: 0, where: '1 = 1' })
    assert.equal(noOrder.sql, buildTableQuery(dialect, { schema: 's', table: 't', limit: 1, offset: 0, where: '1 = 1' }).sql)
    assert.ok(noOrder.sql.includes('WHERE (\n1 = 1\n)'))
    assert.ok(!noOrder.sql.includes('ORDER BY'))
  }
})

test('table fragments allow one expression/list, SQL-standard comments/strings and IS DISTINCT FROM; reject statement/clause injection', () => {
  const validWhere = [
    'active = 1',
    "name = 'a;b'",
    "name = '-- not a comment'",
    "name = '/* not a comment */'",
    "COALESCE(note, '') <> '' AND id > 0",
    "(active = 1 OR active = 0) AND id IN (SELECT id FROM other WHERE note = 'x;y')",
    'EXISTS (SELECT 1 FROM other WHERE active = 1 LIMIT 1)',
    'id = 1 -- trailing comment',
    '-- leading comment\nid = 1',
    '/* leading block */ id = 1 /* trailing block */',
    'col IS DISTINCT FROM NULL',
    'col IS NOT DISTINCT FROM NULL',
    'id IS DISTINCT FROM (SELECT 1)',
    'CASE WHEN id > 1 THEN 1 ELSE 0 END = 1',
    '"weird;--column" = 1',
  ]
  const validOrder = [
    'id',
    'id DESC, name ASC',
    '"weird;--col" DESC',
    "COALESCE(note, '') ASC NULLS LAST",
    'id -- trailing order comment',
    'CASE WHEN id > 1 THEN 0 ELSE 1 END, id',
    'id, /* middle */ name',
    "id, (SELECT count(*) FROM other WHERE x = ';') DESC",
    'id, /* comment */ name -- last',
  ]
  for (const dialect of ['sqlite', 'mysql', 'postgres']) {
    for (const where of validWhere) {
      const fragments = validateTableFragments(dialect, { where })
      assert.equal(fragments.where, where, `${dialect}: ${where}`)
      const built = buildTableQuery(dialect, { schema: 's', table: 't', limit: 5, offset: 1, where })
      assert.ok(built.sql.includes(`WHERE (\n${where}\n)`), `${dialect}: ${where}`)
    }
    for (const orderBy of validOrder) {
      const fragments = validateTableFragments(dialect, { orderBy })
      assert.equal(fragments.orderBy, orderBy, `${dialect}: ${orderBy}`)
      const built = buildTableQuery(dialect, { schema: 's', table: 't', limit: 5, offset: 1, orderBy })
      assert.ok(built.sql.includes(`ORDER BY\n${orderBy}\nLIMIT`), `${dialect}: ${orderBy}`)
    }
  }

  // Dialect-specific quoting/comment handling.
  for (const where of [
    'name = $$a;b -- not a comment$$',
    'name = $tag$x;y$tag$',
    "name = E'it\\'s;-- ok'",
    "name = E'a\\\\b;c'",
    '1 = 1 /* outer /* inner; */ still outer */',
    "data ? 'key'",
  ]) {
    assert.equal(validateTableFragments('postgres', { where }).where, where, where)
  }
  for (const where of ["name = 'O''Brien'", 'name = "a;b"', '1 = 1 # trailing hash', '1 = 1 /* block; comment */', "name = _utf8mb4'abc'"]) {
    assert.equal(validateTableFragments('mysql', { where }).where, where, where)
  }
  for (const where of ["name = 'O''Brien'", '[weird;col] = 1', '`weird;col` = 1', "name = 'C:\\path;x'", 'name = "double;quoted"']) {
    assert.equal(validateTableFragments('sqlite', { where }).where, where, where)
  }
  assert.equal(validateTableFragments('mysql', { orderBy: 'id # trailing hash' }).orderBy, 'id # trailing hash')
  assert.equal(validateTableFragments('postgres', { orderBy: 'name COLLATE "C" DESC NULLS LAST' }).orderBy, 'name COLLATE "C" DESC NULLS LAST')
  assert.equal(validateTableFragments('sqlite', { orderBy: 'name COLLATE NOCASE DESC' }).orderBy, 'name COLLATE NOCASE DESC')
  assert.equal(validateTableFragments('postgres', { orderBy: '$$a;b$$, id' }).orderBy, '$$a;b$$, id')

  const invalidWhere = [
    '1 = 1; DROP TABLE t',
    '1 = 1; -- trailing second statement',
    '1 = 1) OR (1 = 1',
    '(1 = 1',
    '1 = 1 /* unclosed',
    "name = 'unterminated",
    '1 = 1, 2 = 2',
    '1 = 1 ORDER BY 1',
    '1 = 1 LIMIT 1',
    "1 = 1 INTO OUTFILE '/tmp/x'",
    '1 = 1 UNION SELECT * FROM secret',
    '/* only comment */',
    '-- only comment',
    '1 = 1 FROM users',
    'FROM users',
    '1 = 1 WHERE 2 = 2',
  ]
  const invalidOrder = [
    'id; DROP TABLE t',
    'id, ',
    ', id',
    'id,,name',
    'id /* unclosed',
    "id, name = 'x",
    'id)',
    '(id',
    'id LIMIT 1',
    'id INTO @x',
    "id INTO OUTFILE '/tmp/x'",
    'PROCEDURE ANALYSE()',
    'id PROCEDURE ANALYSE()',
    'id UNION SELECT 1',
    'id FOR UPDATE',
    '/* only comment */',
    'id, -- trailing item is empty',
    'id, -- empty item\n',
  ]
  for (const dialect of ['sqlite', 'mysql', 'postgres']) {
    for (const where of invalidWhere) {
      assert.throws(() => validateTableFragments(dialect, { where }), validation, `${dialect}: ${where}`)
    }
    for (const orderBy of invalidOrder) {
      assert.throws(() => validateTableFragments(dialect, { orderBy }), validation, `${dialect}: ${orderBy}`)
    }
    assert.deepEqual(validateTableFragments(dialect, { where: ' \n\t', orderBy: ' ' }), { where: undefined, orderBy: undefined })
  }

  for (const orderBy of ["id, 'a\\'b'", "id, 'a\\\\b'", 'id)']) {
    assert.throws(() => validateTableFragments('mysql', { orderBy }), validation, `mysql: ${orderBy}`)
  }
  for (const where of [
    '1 = 1 /*!50000 OR 1 = 1 */',
    '1 = 1 /*M!100000 OR 1 = 1 */',
    "name = 'O\\'Brien'",
    "name LIKE 'a\\\\b'",
    'name = "a\\"b"',
    'id = ?',
    'name = ?',
  ]) {
    assert.throws(() => validateTableFragments('mysql', { where }), validation, `mysql: ${where}`)
  }
  for (const where of [
    'id = $1',
    'name = $$unterminated',
    "name = E'unterminated",
    '1 = 1 /* outer /* inner */ still unclosed',
    'name = $tag$a;b$other$',
  ]) {
    assert.throws(() => validateTableFragments('postgres', { where }), validation, `postgres: ${where}`)
  }
  for (const where of ['id = ?', 'id = $1', 'id = $named']) {
    // $named is not positional; only ?/$digits are reserved placeholders.
    if (where === 'id = $named') continue
    assert.throws(() => validateTableFragments('sqlite', { where }), validation, `sqlite: ${where}`)
  }
})

test('trailing comments cannot comment out generated closing paren, ORDER BY, LIMIT or OFFSET', () => {
  for (const dialect of ['sqlite', 'mysql', 'postgres']) {
    const built = buildTableQuery(dialect, {
      schema: 's',
      table: 't',
      limit: 2,
      offset: 4,
      where: '1 = 1 -- where tail',
      orderBy: 'id DESC -- order tail',
    })
    assert.ok(built.sql.includes('1 = 1 -- where tail\n)'), dialect)
    assert.ok(built.sql.includes('ORDER BY\nid DESC -- order tail\nLIMIT'), dialect)
    assert.ok(built.sql.endsWith(dialect === 'postgres' ? 'LIMIT $1 OFFSET $2' : 'LIMIT ? OFFSET ?'), dialect)
    assert.equal(built.sql.split('\n').filter((line) => line.includes('--')).length, 2)
    // A trailing line comment that already ends with a newline is equally safe.
    const builtNewline = buildTableQuery(dialect, {
      schema: 's',
      table: 't',
      limit: 2,
      offset: 0,
      where: '1 = 1 -- where tail\n',
      orderBy: 'id -- order tail\n',
    })
    assert.ok(builtNewline.sql.endsWith(dialect === 'postgres' ? 'LIMIT $1 OFFSET $2' : 'LIMIT ? OFFSET ?'))
    assert.ok(builtNewline.sql.includes('-- where tail\n\n)'))
    assert.ok(builtNewline.sql.includes('-- order tail\n\nLIMIT'))
    // Closed block comments cannot run into the suffix; unclosed ones were rejected.
    const builtBlock = buildTableQuery(dialect, { schema: 's', table: 't', limit: 1, offset: 0, where: '1 = 1 /* block */', orderBy: 'id /* block */' })
    assert.ok(builtBlock.sql.includes('WHERE (\n1 = 1 /* block */\n)'))
    assert.ok(builtBlock.sql.includes('ORDER BY\nid /* block */\nLIMIT'))
    assert.throws(
      () => buildTableQuery(dialect, { schema: 's', table: 't', limit: 1, offset: 0, where: '1 = 1 /* unclosed -- LIMIT' }),
      validation,
    )
  }
  // MySQL # line comments are terminated by the builder's newline too.
  const mysqlHash = buildTableQuery('mysql', { schema: 's', table: 't', limit: 1, offset: 0, where: '1 = 1 # tail', orderBy: 'id # tail' })
  assert.ok(mysqlHash.sql.includes('1 = 1 # tail\n)'))
  assert.ok(mysqlHash.sql.includes('ORDER BY\nid # tail\nLIMIT ? OFFSET ?'))
  // Normal string/comment content is untouched.
  const stringContent = buildTableQuery('sqlite', { schema: 's', table: 't', limit: 1, offset: 0, where: "name = '--' AND note = '/*'", orderBy: "'--' DESC" })
  assert.ok(stringContent.sql.includes("WHERE (\nname = '--' AND note = '/*'\n)"))
})

test('tableData API validation is strict for where/orderBy/columns and dispatches optional fields', async () => {
  const base = { action: 'tableData', workspaceId: 'ws', connectionId: 'conn', schema: 'main', table: 'items' }
  const baseParsed = { action: 'tableData', workspaceId: 'ws', connectionId: 'conn', schema: 'main', table: 'items' }
  assert.deepEqual(validateRequest(base), baseParsed)
  assert.deepEqual(
    validateRequest({ ...base, where: 'active = 1', orderBy: 'id DESC', columns: ['name', 'id', 'name'] }),
    { ...baseParsed, where: 'active = 1', orderBy: 'id DESC', columns: ['name', 'id'] },
  )
  assert.deepEqual(validateRequest({ ...base, where: '   ', orderBy: '\n\t', columns: undefined }), baseParsed)
  assert.deepEqual(validateRequest({ ...base, limit: 5, offset: 10, columns: Array.from({ length: MAX_TABLE_COLUMNS }, (_, i) => 'c' + i) }).columns.length, MAX_TABLE_COLUMNS)
  assert.equal(validateRequest({ ...base, where: '1'.repeat(MAX_TABLE_FRAGMENT_CHARS) }).where.length, MAX_TABLE_FRAGMENT_CHARS)
  assert.equal(validateRequest({ ...base, orderBy: '1'.repeat(MAX_TABLE_FRAGMENT_CHARS) }).orderBy.length, MAX_TABLE_FRAGMENT_CHARS)
  assert.throws(() => validateRequest({ ...base, where: '1'.repeat(MAX_TABLE_FRAGMENT_CHARS + 1) }), /where is too long/)
  assert.throws(() => validateRequest({ ...base, orderBy: '1'.repeat(MAX_TABLE_FRAGMENT_CHARS + 1) }), /orderBy is too long/)
  for (const bad of [null, 5, true, [], {}, 'bad\0value']) {
    assert.throws(() => validateRequest({ ...base, where: bad }), /where is invalid/, JSON.stringify(bad))
    assert.throws(() => validateRequest({ ...base, orderBy: bad }), /orderBy is invalid/, JSON.stringify(bad))
  }
  for (const bad of [null, 5, 'id', {}, true]) {
    assert.throws(() => validateRequest({ ...base, columns: bad }), /columns must be an array/, JSON.stringify(bad))
  }
  assert.throws(() => validateRequest({ ...base, columns: [] }), /columns must contain between 1 and 512/)
  assert.throws(() => validateRequest({ ...base, columns: Array.from({ length: MAX_TABLE_COLUMNS + 1 }, (_, i) => 'c' + i) }), /columns must contain between 1 and 512/)
  for (const bad of ['', 5, null, 'x'.repeat(513), 'bad\0name']) {
    assert.throws(() => validateRequest({ ...base, columns: ['id', bad] }), /columns\[1\] is invalid/, JSON.stringify(bad))
  }
  assert.throws(() => validateRequest({ ...base, extra: true }), /Unexpected field "extra"/)
  assert.deepEqual(normalizeTableColumns(['b', 'a', 'b']), ['b', 'a'])
  assert.throws(() => normalizeTableColumns(new Set(['id'])), validation)

  const calls = []
  const service = {
    tableData: async (...args) => {
      calls.push(args)
      return { action: 'tableData' }
    },
  }
  const request = (body) => handleApiRequest(new Request('http://127.0.0.1/api/dbWorkbench', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), service)
  let response = await request({ ...base, where: 'active = 1 -- tail', orderBy: 'id DESC', columns: ['name', 'id'] })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, data: { action: 'tableData' } })
  let call = calls.at(-1)
  assert.deepEqual(call.slice(0, 2), ['ws', 'conn'])
  assert.deepEqual(call[2], { schema: 'main', table: 'items', where: 'active = 1 -- tail', orderBy: 'id DESC', columns: ['name', 'id'] })
  assert.equal(call[3].signal instanceof AbortSignal, true)

  response = await request(base)
  assert.equal(response.status, 200)
  call = calls.at(-1)
  assert.deepEqual(call[2], { schema: 'main', table: 'items' })
  assert.equal(Object.hasOwn(call[2], 'where'), false)
  assert.equal(Object.hasOwn(call[2], 'orderBy'), false)
  assert.equal(Object.hasOwn(call[2], 'columns'), false)

  response = await request({ ...base, where: 'active = 1', orderBy: 'id', columns: [] })
  assert.equal(response.status, 400)
  assert.equal((await response.json()).error.code, 'VALIDATION')
  assert.equal(calls.length, 2)
})

test('service tableData forwards validated optional fragments, dedupes columns and rejects bad options before spawn', async (t) => {
  const root = await makeTemp(t)
  const wsA = await makeWorkspace(t, root, 'workspace-a')
  const wsB = await makeWorkspace(t, root, 'workspace-b')
  const operations = []
  const service = createWorkbenchService({
    workspaceRegistry: registryFor([wsA, wsB]),
    dataDirectory: join(root, 'plugin-data'),
    runOperation: async (operation) => {
      operations.push(JSON.parse(JSON.stringify(operation)))
      return { stub: true, kind: operation.kind }
    },
  })
  t.after(async () => { await service.dispose() })
  const mysqlShop = await service.save(wsA.id, null, { ...MYSQL_DRAFT, name: 'MySQL shop', database: 'shop' }, { password: 'secret-shop' })
  const pgGuide = await service.save(wsA.id, null, { ...PG_DRAFT, name: 'PG guide', database: 'maintenance' }, { password: 'secret-guide' })
  await mkdir(join(wsA.path, 'data'), { recursive: true })
  createSqliteFixture(join(wsA.path, 'data', 'v4.db'))
  const sqlite = await service.save(wsA.id, null, { kind: 'sqlite', name: 'SQLite', sqlitePath: 'data/v4.db' })

  await service.tableData(wsA.id, mysqlShop.id, {
    schema: 'shop', table: 'orders', limit: 2, offset: 3,
    where: "status = 'paid' AND total > 10", orderBy: 'created_at DESC, id ASC', columns: ['status', 'id', 'status'],
  })
  let op = operations.at(-1)
  assert.equal(op.kind, 'table-data')
  assert.equal(op.driver, 'mysql')
  assert.equal(op.target.database, 'shop')
  assert.equal(op.secrets.password, 'secret-shop')
  assert.deepEqual(optionsWithoutTimeout(op), {
    schema: 'shop', table: 'orders', limit: 2, offset: 3,
    where: "status = 'paid' AND total > 10", orderBy: 'created_at DESC, id ASC', columns: ['status', 'id'],
  })
  assert.equal(Object.hasOwn(op.target, 'password'), false)

  await service.tableData(wsA.id, pgGuide.id, {
    schema: 'public', table: 'orders', limit: 10, offset: 0,
    where: 'name IS NOT DISTINCT FROM NULL', orderBy: '"created at" DESC NULLS LAST -- trailing', columns: ['Order ID', 'name'],
  })
  op = operations.at(-1)
  assert.equal(op.driver, 'postgres')
  assert.equal(op.target.database, 'maintenance')
  assert.deepEqual(optionsWithoutTimeout(op), {
    schema: 'public', table: 'orders', limit: 10, offset: 0,
    where: 'name IS NOT DISTINCT FROM NULL', orderBy: '"created at" DESC NULLS LAST -- trailing', columns: ['Order ID', 'name'],
  })

  await service.tableData(wsA.id, sqlite.id, {
    schema: 'main', table: 'items', limit: 5, offset: 1,
    where: "name = 'alpha' /* block */", orderBy: 'id -- tail', columns: ['name', 'id'],
  })
  op = operations.at(-1)
  assert.equal(op.driver, 'sqlite')
  assert.deepEqual(Object.keys(op.target), ['file'])
  assert.deepEqual(optionsWithoutTimeout(op), {
    schema: 'main', table: 'items', limit: 5, offset: 1,
    where: "name = 'alpha' /* block */", orderBy: 'id -- tail', columns: ['name', 'id'],
  })

  // Old calls and blank optional fragments keep the exact previous shape.
  await service.tableData(wsA.id, mysqlShop.id, { schema: 'shop', table: 'orders', where: '  ', orderBy: '\t', columns: undefined })
  op = operations.at(-1)
  assert.deepEqual(optionsWithoutTimeout(op), { schema: 'shop', table: 'orders', limit: 50, offset: 0 })
  assert.equal(Object.hasOwn(op.options, 'where'), false)
  assert.equal(Object.hasOwn(op.options, 'orderBy'), false)
  assert.equal(Object.hasOwn(op.options, 'columns'), false)

  const rejectsWithoutRun = async (operation, check = validation) => {
    const count = operations.length
    await assert.rejects(operation, check)
    assert.equal(operations.length, count, 'invalid table query options must not spawn a worker')
  }
  for (const [id, base] of [
    [mysqlShop.id, { schema: 'shop', table: 'orders' }],
    [pgGuide.id, { schema: 'public', table: 'orders' }],
    [sqlite.id, { schema: 'main', table: 'items' }],
  ]) {
    await rejectsWithoutRun(() => service.tableData(wsA.id, id, { ...base, where: '1 = 1; DROP TABLE orders' }))
    await rejectsWithoutRun(() => service.tableData(wsA.id, id, { ...base, where: '1 = 1) OR (1 = 1' }))
    await rejectsWithoutRun(() => service.tableData(wsA.id, id, { ...base, where: '1 = 1 /* unclosed' }))
    await rejectsWithoutRun(() => service.tableData(wsA.id, id, { ...base, orderBy: 'id; DROP TABLE orders' }))
    await rejectsWithoutRun(() => service.tableData(wsA.id, id, { ...base, orderBy: 'id, ' }))
    await rejectsWithoutRun(() => service.tableData(wsA.id, id, { ...base, where: '1 = 1 INTO OUTFILE \'/tmp/x\'' }))
    await rejectsWithoutRun(() => service.tableData(wsA.id, id, { ...base, where: '1'.repeat(MAX_TABLE_FRAGMENT_CHARS + 1) }))
    await rejectsWithoutRun(() => service.tableData(wsA.id, id, { ...base, orderBy: '1'.repeat(MAX_TABLE_FRAGMENT_CHARS + 1) }))
    await rejectsWithoutRun(() => service.tableData(wsA.id, id, { ...base, where: 5 }))
    await rejectsWithoutRun(() => service.tableData(wsA.id, id, { ...base, orderBy: null }))
    await rejectsWithoutRun(() => service.tableData(wsA.id, id, { ...base, columns: [] }))
    await rejectsWithoutRun(() => service.tableData(wsA.id, id, { ...base, columns: 'id' }))
    await rejectsWithoutRun(() => service.tableData(wsA.id, id, { ...base, columns: ['id', 5] }))
    await rejectsWithoutRun(() => service.tableData(wsA.id, id, { ...base, columns: Array.from({ length: MAX_TABLE_COLUMNS + 1 }, (_, i) => 'c' + i) }))
  }
  await rejectsWithoutRun(() => service.tableData(wsA.id, mysqlShop.id, { schema: 'shop', table: 'orders', where: "name = 'O\\'Brien'" }))
  await rejectsWithoutRun(() => service.tableData(wsA.id, mysqlShop.id, { schema: 'shop', table: 'orders', where: '1 = 1 /*!50000 OR 1 = 1 */' }))
  await rejectsWithoutRun(() => service.tableData(wsA.id, mysqlShop.id, { schema: 'shop', table: 'orders', where: 'id = ?' }))
  await rejectsWithoutRun(() => service.tableData(wsA.id, pgGuide.id, { schema: 'public', table: 'orders', where: 'id = $1' }))
  await rejectsWithoutRun(() => service.tableData(wsA.id, sqlite.id, { schema: 'main', table: 'items', where: 'id = ?' }))
  await rejectsWithoutRun(
    () => service.tableData(wsB.id, mysqlShop.id, { schema: 'shop', table: 'orders', where: 'id = 1', columns: ['id'] }),
    (error) => error.code === 'CONNECTION_NOT_FOUND' && error.status === 404,
  )
  // PostgreSQL E-string backslashes and SQLite string backslashes are safe and allowed.
  await service.tableData(wsA.id, pgGuide.id, { schema: 'public', table: 'orders', where: "name = E'O\\'Brien'" })
  op = operations.at(-1)
  assert.equal(op.options.where, "name = E'O\\'Brien'")
  await service.tableData(wsA.id, sqlite.id, { schema: 'main', table: 'items', where: "name = 'C:\\path'" })
  op = operations.at(-1)
  assert.equal(op.options.where, "name = 'C:\\path'")
})

function installFakeMysql(state) {
  const original = mysql.createConnection
  mysql.createConnection = (config) => {
    state.connections++
    const connection = new EventEmitter()
    connection.connect = (callback) => process.nextTick(() => callback(null))
    connection.destroy = () => { state.destroyed++ }
    connection.query = (first, values, callback) => {
      if (typeof first === 'object' && first !== null) {
        const stream = new EventEmitter()
        state.streams.push({ sql: first.sql, values, rowsAsArray: first.rowsAsArray, config })
        process.nextTick(() => {
          stream.emit('fields', state.fields)
          for (const row of state.rows) stream.emit('result', row)
          stream.emit('end')
        })
        return stream
      }
      if (typeof values === 'function') {
        callback = values
        values = undefined
      }
      if (first.includes('information_schema.columns')) {
        state.metadata.push({ sql: first, values })
        process.nextTick(() => callback(null, state.columns, []))
      } else {
        state.setup.push({ sql: first, values })
        process.nextTick(() => callback(null, [], []))
      }
    }
    return connection
  }
  return { restore: () => { mysql.createConnection = original } }
}

test('MySQL table-data uses controlled SQL, look-ahead params, catalog whitelist and generated metadata', async (t) => {
  const state = {
    connections: 0, destroyed: 0, setup: [], metadata: [], streams: [],
    columns: [{ name: 'id' }, { name: 'name' }],
    fields: [{ name: 'name' }, { name: 'id' }],
    rows: [['one', 1], ['two', 2]],
  }
  const fake = installFakeMysql(state)
  t.after(() => fake.restore())
  const options = {
    timeoutMs: 9000, schema: 'shop', table: 'orders', limit: 1, offset: 2,
    where: "status = 'paid' -- trailing", orderBy: '`id` DESC, `name` ASC -- tail', columns: ['name', 'id', 'name'],
  }
  const result = await runMysql({ kind: 'table-data', target: MYSQL_TARGET, secrets: { password: 'pw' }, options })
  const expectedSql = [
    'SELECT `name`, `id`',
    'FROM `shop`.`orders`',
    'WHERE (',
    "status = 'paid' -- trailing",
    ')',
    'ORDER BY',
    '`id` DESC, `name` ASC -- tail',
    'LIMIT ? OFFSET ?',
  ].join('\n')
  assert.deepEqual(state.setup.map((entry) => entry.sql), sessionSetupStatements(9000))
  // One exact-column whitelist lookup plus one joined edit-metadata read.
  assert.equal(state.metadata.length, 2)
  assert.deepEqual(state.metadata[0].values, ['shop', 'orders'])
  assert.match(state.metadata[0].sql, /information_schema\.columns/)
  assert.deepEqual(state.metadata[1].values, ['shop', 'orders'])
  assert.match(state.metadata[1].sql, /information_schema\.key_column_usage/)
  assert.equal(state.streams.length, 1)
  assert.equal(state.streams[0].sql, expectedSql)
  assert.equal(state.streams[0].rowsAsArray, true)
  assert.deepEqual(state.streams[0].values, [2, 2])
  assert.equal(state.streams[0].config.multipleStatements, false)
  assert.equal(result.executedSql, expectedSql)
  assert.equal(result.source, 'table')
  assert.equal(result.offset, 2)
  assert.equal(result.limit, 1)
  assert.equal(result.rowCount, 1)
  assert.equal(result.hasMore, true)
  assert.equal(result.truncated, true)
  assert.deepEqual(result.columns, [{ name: 'name' }, { name: 'id' }])
  assert.deepEqual(result.rows, [['one', 1]])
  assert.deepEqual(result.cellMeta, [['s', 'n']])
  assert.equal(Object.hasOwn(result, 'readOnly'), false)
  assert.equal(state.destroyed, 1)

  // No projection: old SELECT * shape, no column whitelist call, same look-ahead values.
  state.setup.length = 0; state.metadata.length = 0; state.streams.length = 0
  state.fields = [{ name: 'id' }, { name: 'name' }]
  state.rows = [[1, 'a'], [2, 'b'], [3, 'c']]
  const plain = await runMysql({
    kind: 'table-data', target: MYSQL_TARGET, secrets: { password: 'pw' },
    options: { timeoutMs: 9000, schema: 'shop', table: 'orders', limit: 2, offset: 0 },
  })
  assert.equal(state.metadata.length, 1)
  assert.match(state.metadata[0].sql, /information_schema\.key_column_usage/)
  assert.equal(state.streams[0].sql, 'SELECT *\nFROM `shop`.`orders`\nLIMIT ? OFFSET ?')
  assert.deepEqual(state.streams[0].values, [3, 0])
  assert.deepEqual(plain.columns, [{ name: 'id' }, { name: 'name' }])
  assert.equal(plain.hasMore, true)
  assert.equal(plain.executedSql, 'SELECT *\nFROM `shop`.`orders`\nLIMIT ? OFFSET ?')

  // Exact real-column names are required; unknown names fail before any SELECT.
  state.metadata.length = 0; state.streams.length = 0
  state.columns = [{ name: 'id' }, { name: 'name' }]
  for (const columns of [['missing'], ['ID'], ['id', 'missing']]) {
    await assert.rejects(
      () => runMysql({ kind: 'table-data', target: MYSQL_TARGET, secrets: { password: 'pw' }, options: { timeoutMs: 9000, schema: 'shop', table: 'orders', limit: 5, offset: 0, columns } }),
      (error) => error.code === 'INVALID_IDENTIFIER' && error.status === 400 && /Unknown column/.test(error.message),
      String(columns),
    )
  }
  assert.equal(state.streams.length, 0)
  assert.equal(state.metadata.length, 3)

  // Missing table/view (zero catalog rows) is a not-found error, not an unknown column.
  state.columns = []
  state.metadata.length = 0; state.streams.length = 0
  await assert.rejects(
    () => runMysql({ kind: 'table-data', target: MYSQL_TARGET, secrets: { password: 'pw' }, options: { timeoutMs: 9000, schema: 'shop', table: 'gone', limit: 5, offset: 0, columns: ['id'] } }),
    (error) => error.code === 'DB_OBJECT_NOT_FOUND' && error.status === 404,
  )
  assert.equal(state.metadata.length, 1)
  assert.equal(state.streams.length, 0)

  // Malformed fragments are rejected before a connection is even created.
  const beforeConnections = state.connections
  state.metadata.length = 0; state.streams.length = 0
  for (const extra of [
    { where: '1 = 1; DROP TABLE orders' },
    { where: '1 = 1 /* unclosed' },
    { where: "name = 'O\\'Brien'" },
    { orderBy: 'id; DROP TABLE orders' },
    { columns: [] },
  ]) {
    await assert.rejects(
      () => runMysql({ kind: 'table-data', target: MYSQL_TARGET, secrets: { password: 'pw' }, options: { timeoutMs: 9000, schema: 'shop', table: 'orders', limit: 5, offset: 0, ...extra } }),
      validation,
    )
  }
  assert.equal(state.connections, beforeConnections)
  assert.equal(state.metadata.length, 0)
  assert.equal(state.streams.length, 0)

  // Existing columns action selects and maps generated-column metadata.
  state.metadata.length = 0; state.streams.length = 0
  state.columns = [
    { name: 'id', type: 'int', nullable: 'NO', columnKey: 'PRI', extra: '', generationExpression: '' },
    { name: 'doubled', type: 'int', nullable: 'YES', columnKey: '', extra: 'VIRTUAL GENERATED', generationExpression: '`base` * 2' },
  ]
  const columnsResult = await runMysql({
    kind: 'columns', target: { ...MYSQL_TARGET, database: 'shop' }, secrets: { password: 'pw' },
    options: { timeoutMs: 9000, table: 'orders' },
  })
  assert.match(state.metadata[0].sql, /EXTRA AS extra, GENERATION_EXPRESSION AS generationExpression/)
  assert.deepEqual(columnsResult.columns, [
    { name: 'id', type: 'int', nullable: false, primaryKey: true, generated: false },
    { name: 'doubled', type: 'int', nullable: true, primaryKey: false, generated: true },
  ])
})

function installFakePg(state) {
  const proto = pg.Client.prototype
  const originals = { connect: proto.connect, end: proto.end, query: proto.query }
  proto.connect = async function connect() { state.connects++ }
  proto.end = async function end() { state.ends++ }
  proto.query = function query(config, values) {
    if (config && typeof config === 'object' && typeof config.submit === 'function') {
      const entry = { kind: 'stream', sql: config.text, values: config.values, rowMode: config._rowMode ?? config.rowMode, config }
      state.queries.push(entry)
      process.nextTick(() => {
        for (const row of state.rows) config.emit('row', row)
        config.emit('end', { fields: state.fields, command: 'SELECT', rowCount: state.rows.length })
      })
      return config
    }
    const entry = { kind: 'simple', sql: config, values }
    state.queries.push(entry)
    let result = { rows: [] }
    if (typeof config === 'string' && config.includes('SELECT 1 AS present')) {
      result = { rows: state.tableExists ? [{ present: 1 }] : [] }
    } else if (typeof config === 'string' && config.includes('pg_catalog.pg_attribute')) {
      if (config.includes('a.attgenerated')) result = { rows: state.columnMetadata ?? [] }
      else result = { rows: state.columns.map((name) => ({ name })) }
    }
    return Promise.resolve(result)
  }
  return {
    restore: () => {
      proto.connect = originals.connect
      proto.end = originals.end
      proto.query = originals.query
    },
  }
}

test('PostgreSQL table-data uses controlled SQL, look-ahead params, catalog whitelist and generated metadata', async (t) => {
  const state = {
    connects: 0, ends: 0, queries: [], tableExists: true,
    columns: ['id', 'status', 'total'],
    fields: [{ name: 'status' }, { name: 'id' }],
    rows: [['paid', 1], ['pending', 2], ['paid', 3]],
  }
  const fake = installFakePg(state)
  t.after(() => fake.restore())
  const options = {
    timeoutMs: 9000, schema: 'public', table: 'orders', limit: 2, offset: 1,
    where: "status = 'paid' -- trailing", orderBy: '"created at" DESC -- order tail', columns: ['status', 'id', 'status'],
  }
  const result = await runPostgres({ kind: 'table-data', target: PG_TARGET, secrets: { password: 'pw' }, options })
  const expectedSql = [
    'SELECT "status", "id"',
    'FROM "public"."orders"',
    'WHERE (',
    "status = 'paid' -- trailing",
    ')',
    'ORDER BY',
    '"created at" DESC -- order tail',
    'LIMIT $1 OFFSET $2',
  ].join('\n')
  assert.equal(state.connects, 1)
  assert.equal(state.ends, 1)
  assert.equal(state.queries.length, 5)
  assert.equal(state.queries[0].kind, 'simple')
  assert.equal(state.queries[0].sql, 'SET statement_timeout = 9000')
  assert.equal(state.queries[1].kind, 'simple')
  assert.equal(state.queries[1].sql, 'SET lock_timeout = 2000')
  assert.equal(state.queries[2].kind, 'simple')
  assert.deepEqual(state.queries[2].values, ['public', 'orders'])
  assert.match(state.queries[2].sql, /pg_catalog\.pg_attribute/)
  const stream = state.queries[3]
  assert.equal(stream.kind, 'stream')
  assert.equal(stream.sql, expectedSql)
  assert.deepEqual(stream.values, [3, 1])
  assert.equal(stream.rowMode, 'array')
  assert.equal(result.executedSql, expectedSql)
  assert.equal(result.source, 'table')
  assert.equal(result.offset, 1)
  assert.equal(result.limit, 2)
  assert.equal(result.rowCount, 2)
  assert.equal(result.hasMore, true)
  assert.equal(result.truncated, true)
  assert.deepEqual(result.columns, [{ name: 'status' }, { name: 'id' }])
  assert.deepEqual(result.rows, [['paid', 1], ['pending', 2]])
  assert.deepEqual(result.cellMeta, [['s', 'n'], ['s', 'n']])
  assert.equal(Object.hasOwn(result, 'readOnly'), false)
  assert.ok(!state.queries.some((entry) => /BEGIN|COMMIT|ROLLBACK|READ ONLY|SET LOCAL/i.test(String(entry.sql))))

  // No projection: old SELECT * shape, no column whitelist lookup, same look-ahead values.
  state.queries.length = 0
  state.fields = [{ name: 'id' }, { name: 'status' }]
  state.rows = [[1, 'paid'], [2, 'pending'], [3, 'paid']]
  const plain = await runPostgres({
    kind: 'table-data', target: PG_TARGET, secrets: { password: 'pw' },
    options: { timeoutMs: 9000, schema: 'public', table: 'orders', limit: 2, offset: 0 },
  })
  assert.equal(state.queries.length, 4)
  assert.ok(state.queries.slice(0, 2).every((entry) => entry.kind === 'simple' && !String(entry.sql).includes('pg_attribute')))
  assert.equal(state.queries[2].kind, 'stream')
  assert.equal(state.queries[2].sql, 'SELECT *\nFROM "public"."orders"\nLIMIT $1 OFFSET $2')
  assert.deepEqual(state.queries[2].values, [3, 0])
  assert.equal(plain.executedSql, 'SELECT *\nFROM "public"."orders"\nLIMIT $1 OFFSET $2')
  assert.deepEqual(plain.columns, [{ name: 'id' }, { name: 'status' }])
  assert.equal(plain.hasMore, true)

  // Exact catalog whitelist.
  state.queries.length = 0
  state.columns = ['id', 'status']
  for (const columns of [['missing'], ['ID'], ['id', 'missing']]) {
    await assert.rejects(
      () => runPostgres({ kind: 'table-data', target: PG_TARGET, secrets: { password: 'pw' }, options: { timeoutMs: 9000, schema: 'public', table: 'orders', limit: 5, offset: 0, columns } }),
      (error) => error.code === 'INVALID_IDENTIFIER' && error.status === 400 && /Unknown column/.test(error.message),
      String(columns),
    )
  }
  assert.equal(state.queries.filter((entry) => entry.kind === 'stream').length, 0)
  assert.equal(state.queries.filter((entry) => entry.kind === 'simple' && String(entry.sql).includes('pg_catalog.pg_attribute')).length, 3)

  // Missing relation vs existing zero-column relation.
  state.queries.length = 0
  state.columns = []
  state.tableExists = false
  await assert.rejects(
    () => runPostgres({ kind: 'table-data', target: PG_TARGET, secrets: { password: 'pw' }, options: { timeoutMs: 9000, schema: 'public', table: 'gone', limit: 5, offset: 0, columns: ['id'] } }),
    (error) => error.code === 'DB_OBJECT_NOT_FOUND' && error.status === 404,
  )
  assert.ok(state.queries.some((entry) => entry.kind === 'simple' && String(entry.sql).includes('SELECT 1 AS present')))
  assert.equal(state.queries.filter((entry) => entry.kind === 'stream').length, 0)
  state.queries.length = 0
  state.tableExists = true
  await assert.rejects(
    () => runPostgres({ kind: 'table-data', target: PG_TARGET, secrets: { password: 'pw' }, options: { timeoutMs: 9000, schema: 'public', table: 'empty', limit: 5, offset: 0, columns: ['id'] } }),
    (error) => error.code === 'INVALID_IDENTIFIER' && error.status === 400,
  )
  assert.equal(state.queries.filter((entry) => entry.kind === 'stream').length, 0)

  // Malformed fragments are rejected before any client connects.
  const beforeConnects = state.connects
  state.queries.length = 0
  for (const extra of [
    { where: '1 = 1; DROP TABLE orders' },
    { where: '1 = 1 /* unclosed' },
    { where: 'id = $1' },
    { orderBy: 'id; DROP TABLE orders' },
    { columns: [] },
  ]) {
    await assert.rejects(
      () => runPostgres({ kind: 'table-data', target: PG_TARGET, secrets: { password: 'pw' }, options: { timeoutMs: 9000, schema: 'public', table: 'orders', limit: 5, offset: 0, ...extra } }),
      validation,
    )
  }
  assert.equal(state.connects, beforeConnects)
  assert.equal(state.queries.length, 0)

  // Existing columns action selects and maps pg_attribute.attgenerated.
  state.queries.length = 0
  state.columnMetadata = [
    { name: 'id', type: 'integer', nullable: false, generated: false },
    { name: 'doubled', type: 'integer', nullable: true, generated: true },
  ]
  const columnsResult = await runPostgres({
    kind: 'columns', target: PG_TARGET, secrets: { password: 'pw' },
    options: { timeoutMs: 9000, schema: 'public', table: 'orders' },
  })
  const columnsQuery = state.queries.find((entry) => entry.kind === 'simple' && String(entry.sql).includes('a.attgenerated'))
  assert.ok(columnsQuery)
  assert.match(columnsQuery.sql, /\(a\.attgenerated <> ''\) AS generated/)
  assert.deepEqual(columnsResult.columns, [
    { name: 'id', type: 'integer', nullable: false, primaryKey: false, generated: false },
    { name: 'doubled', type: 'integer', nullable: true, primaryKey: false, generated: true },
  ])
})

test('column metadata helpers mark generated columns without changing primaryKey/nullable/type', () => {
  assert.deepEqual(mysqlColumnMetadata([
    { name: 'id', type: 'int unsigned', nullable: 'NO', columnKey: 'PRI' },
    { name: 'note', type: 'varchar(20)', nullable: 'YES', columnKey: '' },
    { name: 'virt', type: 'int', nullable: 'YES', columnKey: '', extra: 'VIRTUAL GENERATED', generationExpression: '`a` + 1' },
    { name: 'stored', type: 'int', nullable: 'YES', columnKey: '', extra: 'STORED GENERATED', generationExpression: '`a` * 2' },
    { name: 'exprOnly', type: 'int', nullable: 'YES', columnKey: '', extra: '', generationExpression: '`a` + 3' },
    { name: 'defaultOnly', type: 'int', nullable: 'YES', columnKey: '', extra: 'DEFAULT_GENERATED', generationExpression: '' },
  ]).columns, [
    { name: 'id', type: 'int unsigned', nullable: false, primaryKey: true, generated: false },
    { name: 'note', type: 'varchar(20)', nullable: true, primaryKey: false, generated: false },
    { name: 'virt', type: 'int', nullable: true, primaryKey: false, generated: true },
    { name: 'stored', type: 'int', nullable: true, primaryKey: false, generated: true },
    { name: 'exprOnly', type: 'int', nullable: true, primaryKey: false, generated: true },
    { name: 'defaultOnly', type: 'int', nullable: true, primaryKey: false, generated: false },
  ])
  assert.deepEqual(pgColumnMetadata([
    { name: 'id', type: 'integer', nullable: false },
    { name: 'note', type: 'character varying(20)', nullable: true },
    { name: 'plain', type: 'integer', nullable: false, generated: false },
    { name: 'stored', type: 'integer', nullable: true, generated: true },
    { name: 'raw', type: 'integer', nullable: true, attgenerated: 's' },
    { name: 'empty', type: 'integer', nullable: true, generated: '' },
  ]).columns, [
    { name: 'id', type: 'integer', nullable: false, primaryKey: false, generated: false },
    { name: 'note', type: 'character varying(20)', nullable: true, primaryKey: false, generated: false },
    { name: 'plain', type: 'integer', nullable: false, primaryKey: false, generated: false },
    { name: 'stored', type: 'integer', nullable: true, primaryKey: false, generated: true },
    { name: 'raw', type: 'integer', nullable: true, primaryKey: false, generated: true },
    { name: 'empty', type: 'integer', nullable: true, primaryKey: false, generated: false },
  ])
})
