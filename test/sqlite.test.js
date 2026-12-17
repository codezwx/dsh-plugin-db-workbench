import assert from 'node:assert/strict'
import { access, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { handleApiRequest } from '../lib/api.js'
import { runWorkerOperation } from '../lib/runner.js'
import { createWorkbenchService } from '../lib/service.js'
import { createSqliteFixture, hashFile, makeTemp, makeWorkspace, registryFor } from './helpers.js'

async function fixture(t) {
  const root = await makeTemp(t)
  const wsA = await makeWorkspace(t, root, 'workspace-a')
  const wsB = await makeWorkspace(t, root, 'workspace-b')
  const fileA = join(wsA.path, 'data', 'synthetic.db')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(join(wsA.path, 'data'))
  createSqliteFixture(fileA)
  const secretB = join(wsB.path, 'secret.db')
  createSqliteFixture(secretB)
  const registry = registryFor([wsA, wsB])
  const dataDirectory = join(root, 'plugin-data')
  const service = createWorkbenchService({ workspaceRegistry: registry, dataDirectory })
  t.after(async () => { await service.dispose() })
  return { root, wsA, wsB, fileA, secretB, registry, dataDirectory, service }
}

const sqliteDraft = { kind: 'sqlite', name: 'Synthetic SQLite', sqlitePath: 'data/synthetic.db' }

test('real SQLite: test/save/list, catalog tables/views/columns, paginated table data, duplicates/NULL/big integers, SELECT leaves file unchanged', async (t) => {
  const { wsA, wsB, fileA, service, dataDirectory } = await fixture(t)
  const beforeHash = await hashFile(fileA)
  const tested = await service.test(wsA.id, null, sqliteDraft)
  assert.equal(Object.hasOwn(tested, 'readOnly'), false)
  assert.match(tested.serverVersion, /^SQLite 3\./)
  const saved = await service.save(wsA.id, null, sqliteDraft)
  assert.equal(saved.kind, 'sqlite')
  assert.equal(saved.hasPassword, undefined)
  assert.equal(saved.workspaceId, undefined)
  const listed = await service.list(wsA.id)
  assert.equal(listed.connections.length, 1)
  assert.equal(listed.connections[0].id, saved.id)
  assert.deepEqual((await service.list(wsB.id)).connections, [])

  const catalog = await service.catalog(wsA.id, saved.id)
  assert.equal(catalog.kind, 'sqlite')
  assert.equal(catalog.schemas.length, 1)
  assert.equal(catalog.schemas[0].name, 'main')
  assert.deepEqual(catalog.schemas[0].routines, [])
  const names = catalog.schemas[0].tables.map((entry) => [entry.name, entry.type])
  assert.deepEqual(names, [['empty_table', 'table'], ['item_names', 'view'], ['items', 'table']])
  const items = catalog.schemas[0].tables.find((entry) => entry.name === 'items')
  assert.deepEqual(items.columns.map((column) => column.name), ['id', 'name', 'note', 'big', 'ratio', 'payload', 'active'])
  assert.equal(items.columns.find((column) => column.name === 'name').nullable, false)
  assert.equal(items.columns.find((column) => column.name === 'id').primaryKey, true)
  assert.equal(items.columns.find((column) => column.name === 'big').type, 'INTEGER')
  const view = catalog.schemas[0].tables.find((entry) => entry.name === 'item_names')
  assert.equal(view.type, 'view')
  assert.deepEqual(view.columns.map((column) => column.name), ['id', 'name'])

  const first = await service.tableData(wsA.id, saved.id, { schema: 'main', table: 'items', limit: 2, offset: 0 })
  assert.equal(first.source, 'table')
  assert.equal(first.rowCount, 2)
  assert.equal(first.hasMore, true)
  assert.equal(first.truncated, true) // one look-ahead row was fetched to prove hasMore
  assert.deepEqual(first.columns.map((column) => column.name), ['id', 'name', 'note', 'big', 'ratio', 'payload', 'active'])
  assert.deepEqual(first.rows[0], [1, 'alpha', null, 42, 1.5, '0x00ff10 [BLOB 3 bytes]', 1])
  assert.equal(first.rows[1][2], 'first line\nsecond line')
  assert.equal(first.rows[1][3], '9007199254740993')
  const second = await service.tableData(wsA.id, saved.id, { schema: 'main', table: 'items', limit: 2, offset: 2 })
  assert.equal(second.rowCount, 2)
  assert.equal(second.hasMore, false)
  assert.equal(second.rows[1][4], 2)
  const third = await service.tableData(wsA.id, saved.id, { schema: 'main', table: 'items', limit: 2, offset: 4 })
  assert.equal(third.rowCount, 0)
  assert.equal(third.hasMore, false)
  const empty = await service.tableData(wsA.id, saved.id, { schema: 'main', table: 'empty_table', limit: 5, offset: 0 })
  assert.equal(empty.rowCount, 0)
  assert.deepEqual(empty.columns.map((column) => column.name), ['id', 'label'])
  const viewRows = await service.tableData(wsA.id, saved.id, { schema: 'main', table: 'item_names', limit: 10, offset: 0 })
  assert.deepEqual(viewRows.rows, [[1, 'alpha'], [2, 'beta'], [3, 'gamma, quoted'], [4, 'delta']])

  const duplicates = await service.query(wsA.id, saved.id, {
    sql: 'SELECT id AS dup, name AS dup, note, big, ratio, payload, active FROM items ORDER BY id',
  })
  assert.deepEqual(duplicates.columns.map((column) => column.name), ['dup', 'dup', 'note', 'big', 'ratio', 'payload', 'active'])
  assert.equal(duplicates.rowCount, 4)
  assert.equal(duplicates.rows[0][2], null)
  assert.equal(duplicates.rows[1][3], '9007199254740993')
  assert.equal(duplicates.rows[3][3], 9007199254740991)
  assert.equal(duplicates.rows[1][4], 0.25)
  assert.equal(duplicates.rows[3][6], null)
  assert.equal(duplicates.rows[3][5], '0x [BLOB 0 bytes]')
  assert.ok(duplicates.durationMs >= 0)
  const allowedFeatures = await service.query(wsA.id, saved.id, {
    sql: `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3)
          SELECT x, row_number() OVER (ORDER BY x) AS rn, lower('ABC') AS low, printf('%02d', x) AS padded,
                 json_extract('{"a":7}', '$.a') AS j, sqlite_version() AS v FROM c ORDER BY x`,
  })
  assert.deepEqual(allowedFeatures.rows.map((row) => [row[0], row[1], row[2], row[3], row[4]]), [
    [1, 1, 'abc', '01', 7], [2, 2, 'abc', '02', 7], [3, 3, 'abc', '03', 7],
  ])
  assert.equal(await hashFile(fileA), beforeHash)
  assert.equal((await readdir(dataDirectory)).filter((name) => name.endsWith('.tmp')).length, 0)
})

test('real SQLite controlled table data: WHERE/ORDER BY/projection/comments/pagination, generated column metadata and API route', async (t) => {
  const { wsA, service } = await fixture(t)
  const saved = await service.save(wsA.id, null, sqliteDraft)

  // Filtered, ordered, projected page: look-ahead proves hasMore without
  // exposing any unselected column in SQL, result columns or rows.
  const first = await service.tableData(wsA.id, saved.id, {
    schema: 'main', table: 'items', limit: 1, offset: 0,
    where: "name IN ('alpha', 'beta', 'delta')",
    orderBy: 'id DESC',
    columns: ['name', 'id'],
  })
  assert.equal(first.executedSql, [
    'SELECT "name", "id"',
    'FROM "main"."items"',
    'WHERE (',
    "name IN ('alpha', 'beta', 'delta')",
    ')',
    'ORDER BY',
    'id DESC',
    'LIMIT ? OFFSET ?',
  ].join('\n'))
  assert.equal(first.source, 'table')
  assert.equal(first.offset, 0)
  assert.equal(first.limit, 1)
  assert.equal(first.rowCount, 1)
  assert.equal(first.hasMore, true)
  assert.equal(first.truncated, true)
  assert.deepEqual(first.columns, [{ name: 'name' }, { name: 'id' }])
  assert.deepEqual(first.rows, [['delta', 4]])
  assert.deepEqual(first.cellMeta, [['s', 'n']])
  assert.ok(!/"note"|"big"|"ratio"|"payload"|"active"|SELECT \*/.test(first.executedSql))
  // The dev.4 edit capability metadata intentionally lists full catalog columns;
  // projected data, columns, cellMeta and executed SQL never expose unselected columns.
  assert.ok(!JSON.stringify({ columns: first.columns, rows: first.rows, cellMeta: first.cellMeta }).includes('note'))
  assert.ok(first.edit.columns.some((column) => column.name === 'note'))
  assert.ok(!first.executedSql.includes('*'))

  // Offset is global within the filtered ordering, not a per-query reset.
  const second = await service.tableData(wsA.id, saved.id, {
    schema: 'main', table: 'items', limit: 1, offset: 1,
    where: "name IN ('alpha', 'beta', 'delta')", orderBy: 'id DESC', columns: ['name', 'id'],
  })
  assert.deepEqual(second.rows, [['beta', 2]])
  assert.equal(second.offset, 1)
  assert.equal(second.hasMore, true)
  assert.equal(second.truncated, true)
  const third = await service.tableData(wsA.id, saved.id, {
    schema: 'main', table: 'items', limit: 1, offset: 2,
    where: "name IN ('alpha', 'beta', 'delta')", orderBy: 'id DESC', columns: ['name', 'id'],
  })
  assert.deepEqual(third.rows, [['alpha', 1]])
  assert.equal(third.offset, 2)
  assert.equal(third.hasMore, false)
  assert.equal(third.truncated, false)
  const fourth = await service.tableData(wsA.id, saved.id, {
    schema: 'main', table: 'items', limit: 1, offset: 3,
    where: "name IN ('alpha', 'beta', 'delta')", orderBy: 'id DESC', columns: ['name', 'id'],
  })
  assert.deepEqual(fourth.rows, [])
  assert.equal(fourth.hasMore, false)
  assert.deepEqual(fourth.columns, [{ name: 'name' }, { name: 'id' }])
  assert.deepEqual(fourth.cellMeta, [])

  // Duplicate requested names dedupe in first-seen order; SQL sees them once.
  const deduped = await service.tableData(wsA.id, saved.id, {
    schema: 'main', table: 'items', limit: 2, offset: 0,
    where: "name IN ('alpha', 'beta', 'delta')", orderBy: 'id DESC', columns: ['name', 'id', 'name'],
  })
  assert.deepEqual(deduped.columns, [{ name: 'name' }, { name: 'id' }])
  assert.deepEqual(deduped.rows, [['delta', 4], ['beta', 2]])
  assert.equal(deduped.hasMore, true)
  assert.ok(deduped.executedSql.startsWith('SELECT "name", "id"\nFROM "main"."items"'))
  assert.ok(!deduped.executedSql.includes('"name", "id", "name"'))

  // SQL-standard IS DISTINCT FROM is a legal fragment.
  const distinct = await service.tableData(wsA.id, saved.id, {
    schema: 'main', table: 'items', orderBy: 'id ASC', columns: ['id'], where: 'big IS DISTINCT FROM 42',
  })
  assert.deepEqual(distinct.columns, [{ name: 'id' }])
  assert.deepEqual(distinct.rows, [[2], [3], [4]])
  assert.equal(distinct.hasMore, false)
  assert.ok(distinct.executedSql.includes('WHERE (\nbig IS DISTINCT FROM 42\n)'))

  // Trailing line comments cannot comment out the generated closing paren or
  // LIMIT/OFFSET; the page limit and offset still apply to the real query.
  const commented = await service.tableData(wsA.id, saved.id, {
    schema: 'main', table: 'items', limit: 2, offset: 1,
    where: '1 = 1 -- trailing where', orderBy: 'id -- trailing order', columns: ['id'],
  })
  assert.equal(commented.executedSql, [
    'SELECT "id"',
    'FROM "main"."items"',
    'WHERE (',
    '1 = 1 -- trailing where',
    ')',
    'ORDER BY',
    'id -- trailing order',
    'LIMIT ? OFFSET ?',
  ].join('\n'))
  assert.deepEqual(commented.rows, [[2], [3]])
  assert.equal(commented.hasMore, true)
  assert.equal(commented.offset, 1)
  // Closed block comments and leading comments are also harmless.
  const blockCommented = await service.tableData(wsA.id, saved.id, {
    schema: 'main', table: 'items', limit: 1, offset: 0,
    where: '/* lead */ id >= 1 /* tail */', orderBy: 'id ASC /* order tail */', columns: ['id'],
  })
  assert.deepEqual(blockCommented.rows, [[1]])
  // Empty filtered results still carry projected column metadata.
  const empty = await service.tableData(wsA.id, saved.id, {
    schema: 'main', table: 'items', where: 'id < 0', columns: ['name', 'id'],
  })
  assert.deepEqual(empty.columns, [{ name: 'name' }, { name: 'id' }])
  assert.deepEqual(empty.rows, [])
  // Views obey the same projection/filter/order rules.
  const viewPage = await service.tableData(wsA.id, saved.id, {
    schema: 'main', table: 'item_names', where: "name = 'beta'", columns: ['name'],
  })
  assert.deepEqual(viewPage.rows, [['beta']])
  assert.ok(viewPage.executedSql.includes('FROM "main"."item_names"'))

  // Projection whitelist is exact against real catalog columns; unknown/wrong
  // case names and missing relations fail cleanly before any SELECT result.
  for (const columns of [['missing'], ['ID'], ['name', 'missing'], ['name', 'NAME']]) {
    await assert.rejects(
      () => service.tableData(wsA.id, saved.id, { schema: 'main', table: 'items', columns }),
      (error) => error.code === 'INVALID_IDENTIFIER' && error.status === 400 && /Unknown column/.test(error.message),
      String(columns),
    )
  }
  await assert.rejects(
    () => service.tableData(wsA.id, saved.id, { schema: 'main', table: 'missing_table', columns: ['id'] }),
    (error) => error.code === 'DB_OBJECT_NOT_FOUND' && error.status === 404,
  )

  // Malicious/invalid fragments are refused before execution and change nothing.
  for (const bad of [
    { where: "id = 1; DELETE FROM items" },
    { where: 'id = 1) OR (1 = 1' },
    { where: 'id = 1 /* unclosed' },
    { where: 'id = 1, 2' },
    { where: 'id = 1 LIMIT 1' },
    { where: "id = 1 INTO OUTFILE '/tmp/x'" },
    { where: 'id = ?' },
    { where: 'id = $1' },
    { where: '1'.repeat(8_001) },
    { orderBy: 'id; DELETE FROM items' },
    { orderBy: 'id, ' },
    { orderBy: 'id LIMIT 1' },
    { orderBy: 'id INTO OUTFILE \'/tmp/x\'' },
    { orderBy: '1'.repeat(8_001) },
    { columns: [] },
    { columns: 'id' },
    { columns: ['id', ''] },
  ]) {
    await assert.rejects(
      () => service.tableData(wsA.id, saved.id, { schema: 'main', table: 'items', ...bad }),
      (error) => error.code === 'VALIDATION' && error.status === 400,
      JSON.stringify(bad).slice(0, 120),
    )
  }
  assert.deepEqual((await service.query(wsA.id, saved.id, { sql: 'SELECT count(*) AS n FROM items' })).rows, [[4]])

  // cellMeta tags for real SQLite values: NULL, empty string, clipped/large
  // integer, safe integer, REAL, BLOB preview and boolean-like integer.
  const allCells = await service.tableData(wsA.id, saved.id, {
    schema: 'main', table: 'items', orderBy: 'id ASC', columns: ['id', 'name', 'note', 'big', 'ratio', 'payload', 'active'],
  })
  assert.deepEqual(allCells.columns.map((column) => column.name), ['id', 'name', 'note', 'big', 'ratio', 'payload', 'active'])
  assert.deepEqual(allCells.rows, [
    [1, 'alpha', null, 42, 1.5, '0x00ff10 [BLOB 3 bytes]', 1],
    [2, 'beta', 'first line\nsecond line', '9007199254740993', 0.25, null, 0],
    [3, 'gamma, quoted', 'comma "and" quote', -7, null, '0x616263 [BLOB 3 bytes]', 1],
    [4, 'delta', '', 9007199254740991, 2, '0x [BLOB 0 bytes]', null],
  ])
  assert.deepEqual(allCells.cellMeta, [
    ['n', 's', null, 'n', 'n', 'a', 'n'],
    ['n', 's', 's', 'b', 'n', null, 'n'],
    ['n', 's', 's', 'n', null, 'a', 'n'],
    ['n', 's', 's', 'n', 'n', 'a', null],
  ])
  assert.equal(allCells.truncated, false)

  // SQLite catalog columns expose generated virtual/stored flags from
  // pragma_table_xinfo hidden 2/3; ordinary columns remain generated:false.
  await service.query(wsA.id, saved.id, {
    sql: 'CREATE TABLE generated_items(id INTEGER PRIMARY KEY, base INTEGER NOT NULL, doubled INTEGER GENERATED ALWAYS AS (base * 2) VIRTUAL, stored_value INTEGER GENERATED ALWAYS AS (base + 1) STORED)',
  })
  await service.query(wsA.id, saved.id, { sql: 'INSERT INTO generated_items(id, base) VALUES (1, 5), (2, 10)' })
  const catalog = await service.catalog(wsA.id, saved.id)
  const generatedTable = catalog.schemas[0].tables.find((table) => table.name === 'generated_items')
  assert.ok(generatedTable)
  assert.deepEqual(generatedTable.columns.map((column) => [column.name, column.generated]), [
    ['id', false], ['base', false], ['doubled', true], ['stored_value', true],
  ])
  assert.equal(generatedTable.columns.find((column) => column.name === 'base').nullable, false)
  assert.equal(generatedTable.columns.find((column) => column.name === 'base').primaryKey, false)
  assert.equal(generatedTable.columns.find((column) => column.name === 'id').primaryKey, true)
  assert.equal(generatedTable.columns.find((column) => column.name === 'doubled').type, 'INTEGER')
  const itemsTable = catalog.schemas[0].tables.find((table) => table.name === 'items')
  assert.ok(itemsTable.columns.every((column) => column.generated === false))
  const viewTable = catalog.schemas[0].tables.find((table) => table.name === 'item_names')
  assert.ok(viewTable.columns.every((column) => column.generated === false))
  const generatedPage = await service.tableData(wsA.id, saved.id, {
    schema: 'main', table: 'generated_items', orderBy: 'id ASC', columns: ['id', 'base', 'doubled', 'stored_value'],
  })
  assert.deepEqual(generatedPage.rows, [[1, 5, 10, 6], [2, 10, 20, 11]])

  // HTTP route forwards where/orderBy/columns to the real service.
  const request = (body) => handleApiRequest(new Request('http://127.0.0.1/api/dbWorkbench', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), service)
  let response = await request({
    action: 'tableData', workspaceId: wsA.id, connectionId: saved.id,
    schema: 'main', table: 'items', limit: 5, offset: 0,
    where: 'active = 1', orderBy: 'id DESC', columns: ['id', 'name'],
  })
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.ok, true)
  assert.deepEqual(payload.data.rows, [[3, 'gamma, quoted'], [1, 'alpha']])
  assert.deepEqual(payload.data.columns, [{ name: 'id' }, { name: 'name' }])
  assert.deepEqual(payload.data.cellMeta, [['n', 's'], ['n', 's']])
  assert.equal(payload.data.hasMore, false)
  assert.ok(payload.data.executedSql.includes('WHERE (\nactive = 1\n)'))
  response = await request({
    action: 'tableData', workspaceId: wsA.id, connectionId: saved.id,
    schema: 'main', table: 'items', where: '1 = 1; DROP TABLE items', columns: ['id'],
  })
  assert.equal(response.status, 400)
  assert.equal((await response.json()).error.code, 'VALIDATION')
  assert.deepEqual((await service.query(wsA.id, saved.id, { sql: 'SELECT count(*) AS n FROM items' })).rows, [[4]])
})

test('real SQLite write execution: DML/DDL/PRAGMA/triggers work; constraints, FK violations, transactions, multi-statements, ATTACH/DETACH/VACUUM INTO and extensions are refused', async (t) => {
  const { wsA, service } = await fixture(t)
  const saved = await service.save(wsA.id, null, sqliteDraft)

  // SELECT shape gains command metadata without read-only flags.
  const selected = await service.query(wsA.id, saved.id, { sql: 'SELECT count(*) AS n FROM items' })
  assert.deepEqual(selected.rows, [[4]])
  assert.equal(selected.hasResultSet, true)
  assert.equal(selected.command, 'SELECT')
  assert.equal(selected.resultSetCount, 1)
  assert.equal(selected.rowCount, 1)
  assert.equal(Object.hasOwn(selected, 'readOnly'), false)
  assert.equal(Object.hasOwn(selected, 'affectedRows'), false)

  // INSERT/UPDATE/DELETE execute and autocommit immediately.
  let write = await service.query(wsA.id, saved.id, { sql: "INSERT INTO items(name, active) VALUES ('written', 1)" })
  assert.equal(write.hasResultSet, false)
  assert.equal(write.command, 'INSERT')
  assert.equal(write.affectedRows, 1)
  assert.equal(typeof write.insertId, 'number')
  assert.deepEqual(write.rows, [])
  assert.deepEqual(write.columns, [])
  assert.equal(write.rowCount, 0)
  assert.deepEqual((await service.query(wsA.id, saved.id, { sql: "SELECT count(*) AS n FROM items WHERE name = 'written'" })).rows, [[1]])

  write = await service.query(wsA.id, saved.id, { sql: "UPDATE items SET note = 'changed' WHERE name = 'written'" })
  assert.equal(write.command, 'UPDATE')
  assert.equal(write.affectedRows, 1)
  assert.equal(Object.hasOwn(write, 'insertId'), false)
  assert.equal(write.hasResultSet, false)
  write = await service.query(wsA.id, saved.id, { sql: "DELETE FROM items WHERE name = 'written'" })
  assert.equal(write.command, 'DELETE')
  assert.equal(write.affectedRows, 1)
  assert.deepEqual((await service.query(wsA.id, saved.id, { sql: 'SELECT count(*) AS n FROM items' })).rows, [[4]])

  // DDL and PRAGMA statements are allowed.
  write = await service.query(wsA.id, saved.id, { sql: 'CREATE TABLE scratch(id INTEGER PRIMARY KEY, label TEXT NOT NULL)' })
  assert.equal(write.command, 'CREATE')
  assert.equal(write.hasResultSet, false)
  await service.query(wsA.id, saved.id, { sql: 'ALTER TABLE scratch ADD COLUMN extra TEXT' })
  const pragma = await service.query(wsA.id, saved.id, { sql: 'PRAGMA table_info(scratch)' })
  assert.equal(pragma.command, 'PRAGMA')
  assert.equal(pragma.hasResultSet, true)
  assert.deepEqual(pragma.rows.map((row) => row[1]), ['id', 'label', 'extra'])
  const xinfo = await service.query(wsA.id, saved.id, { sql: "SELECT * FROM pragma_table_xinfo('items')" })
  assert.equal(xinfo.hasResultSet, true)
  assert.ok(xinfo.rows.length >= 7)
  assert.deepEqual((await service.query(wsA.id, saved.id, { sql: 'SELECT * FROM pragma_database_list' })).rows.map((row) => row[1]), ['main'])

  // SQLite trigger ... BEGIN ...; ...; END executes as one statement and its body writes.
  await service.query(wsA.id, saved.id, { sql: 'CREATE TABLE audit(message TEXT)' })
  write = await service.query(wsA.id, saved.id, {
    sql: "CREATE TRIGGER items_audit AFTER INSERT ON items BEGIN INSERT INTO audit(message) VALUES (CASE WHEN new.active = 1 THEN 'active' ELSE 'inactive' END); UPDATE scratch SET extra = 'touched'; END",
  })
  assert.equal(write.command, 'CREATE')
  await service.query(wsA.id, saved.id, { sql: "INSERT INTO items(name, active) VALUES ('triggered', 1)" })
  assert.deepEqual((await service.query(wsA.id, saved.id, { sql: 'SELECT message FROM audit' })).rows, [['active']])

  // Constraint failures are real errors (never reported as success) and leave no row behind.
  await assert.rejects(
    () => service.query(wsA.id, saved.id, { sql: "INSERT INTO items(name, active) VALUES (NULL, 1)" }),
    (error) => error.code === 'DB_CONSTRAINT_VIOLATION' && error.status === 409,
  )
  await service.query(wsA.id, saved.id, { sql: 'CREATE TABLE unique_values(v TEXT UNIQUE)' })
  await service.query(wsA.id, saved.id, { sql: "INSERT INTO unique_values(v) VALUES ('dup')" })
  await assert.rejects(
    () => service.query(wsA.id, saved.id, { sql: "INSERT INTO unique_values(v) VALUES ('dup')" }),
    (error) => error.code === 'DB_CONSTRAINT_VIOLATION',
  )
  // Foreign keys are enforced on this write-capable connection.
  await service.query(wsA.id, saved.id, { sql: 'CREATE TABLE parent(id INTEGER PRIMARY KEY)' })
  await service.query(wsA.id, saved.id, { sql: 'CREATE TABLE child(id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL REFERENCES parent(id))' })
  await assert.rejects(
    () => service.query(wsA.id, saved.id, { sql: 'INSERT INTO child(parent_id) VALUES (999)' }),
    (error) => error.code === 'DB_CONSTRAINT_VIOLATION',
  )
  assert.deepEqual((await service.query(wsA.id, saved.id, { sql: 'SELECT count(*) AS n FROM child' })).rows, [[0]])
  await service.query(wsA.id, saved.id, { sql: 'INSERT INTO parent(id) VALUES (1)' })
  write = await service.query(wsA.id, saved.id, { sql: 'INSERT INTO child(parent_id) VALUES (1)' })
  assert.equal(write.affectedRows, 1)
  await assert.rejects(
    () => service.query(wsA.id, saved.id, { sql: 'DELETE FROM parent WHERE id = 1' }),
    (error) => error.code === 'DB_CONSTRAINT_VIOLATION',
  )
  assert.deepEqual((await service.query(wsA.id, saved.id, { sql: 'SELECT count(*) AS n FROM parent' })).rows, [[1]])

  // DML ... RETURNING drains past the display limit, returns bounded rows and real affectedRows,
  // and every later row's write is committed (the iterator is never closed early).
  await service.query(wsA.id, saved.id, { sql: 'CREATE TABLE returning_rows(id INTEGER PRIMARY KEY, value INTEGER)' })
  await service.query(wsA.id, saved.id, { sql: 'INSERT INTO returning_rows(value) VALUES (1),(2),(3),(4),(5)' })
  const returning = await service.query(wsA.id, saved.id, {
    sql: 'UPDATE returning_rows SET value = value + 10 RETURNING id, value',
    maxRows: 2,
  })
  assert.equal(returning.hasResultSet, true)
  assert.equal(returning.command, 'UPDATE')
  assert.equal(returning.rowCount, 2)
  assert.equal(returning.rows.length, 2)
  assert.equal(returning.truncated, true)
  assert.equal(returning.affectedRows, 5)
  assert.deepEqual(returning.rows, [[1, 11], [2, 12]])
  assert.deepEqual(
    (await service.query(wsA.id, saved.id, { sql: 'SELECT value FROM returning_rows ORDER BY id' })).rows,
    [[11], [12], [13], [14], [15]],
  )
  const insertReturning = await service.query(wsA.id, saved.id, {
    sql: 'INSERT INTO returning_rows(value) VALUES (20),(21),(22) RETURNING id, value',
    maxRows: 1,
  })
  assert.equal(insertReturning.command, 'INSERT')
  assert.equal(insertReturning.hasResultSet, true)
  assert.equal(insertReturning.rowCount, 1)
  assert.equal(insertReturning.truncated, true)
  assert.equal(insertReturning.affectedRows, 3)
  assert.equal(typeof insertReturning.insertId, 'number')
  assert.deepEqual((await service.query(wsA.id, saved.id, { sql: 'SELECT count(*) AS n FROM returning_rows' })).rows, [[8]])

  // Explicit transaction control, multi-statements and SQLite file-boundary statements are refused.
  for (const [sql, code] of [
    ['BEGIN', 'SQL_TRANSACTION_UNSUPPORTED'],
    ['COMMIT', 'SQL_TRANSACTION_UNSUPPORTED'],
    ['ROLLBACK', 'SQL_TRANSACTION_UNSUPPORTED'],
    ['SAVEPOINT a', 'SQL_TRANSACTION_UNSUPPORTED'],
    ['RELEASE SAVEPOINT a', 'SQL_TRANSACTION_UNSUPPORTED'],
    ['INSERT INTO items(name) VALUES (\'partial\'); DELETE FROM items', 'SQL_MULTIPLE_STATEMENTS'],
    ['SELECT 1; SELECT 2', 'SQL_MULTIPLE_STATEMENTS'],
    ['ATTACH DATABASE \'other.db\' AS other', 'SQL_FORBIDDEN_STATEMENT'],
    ['DETACH DATABASE main', 'SQL_FORBIDDEN_STATEMENT'],
    ['VACUUM INTO \'copy.db\'', 'SQL_FORBIDDEN_STATEMENT'],
  ]) {
    await assert.rejects(() => service.query(wsA.id, saved.id, { sql }), (error) => error.code === code, sql)
  }
  assert.deepEqual((await service.query(wsA.id, saved.id, { sql: "SELECT count(*) AS n FROM items WHERE name = 'partial'" })).rows, [[0]])
  await assert.rejects(() => access(join(wsA.path, 'data', 'other.db')))
  await assert.rejects(() => access(join(wsA.path, 'data', 'copy.db')))
  await assert.rejects(() => access(join(wsA.path, 'data', 'pwned.db')))
  // load_extension and file helper functions are not usable; extension loading stays disabled.
  await assert.rejects(
    () => service.query(wsA.id, saved.id, { sql: "SELECT load_extension('evil')" }),
    (error) => ['DB_ERROR', 'DB_PERMISSION_DENIED'].includes(error.code),
  )
  for (const sql of ["SELECT readfile('data/synthetic.db')", "SELECT writefile('data/pwned.db', 'x')", "SELECT edit('items', 1, 'name', 'x')"]) {
    await assert.rejects(() => service.query(wsA.id, saved.id, { sql }), (error) => ['DB_ERROR', 'DB_PERMISSION_DENIED'].includes(error.code), sql)
  }
  await assert.rejects(() => access(join(wsA.path, 'data', 'pwned.db')))

  // EXPLAIN, VACUUM, REINDEX and ANALYZE are ordinary allowed statements; EXPLAIN writes nothing.
  const explained = await service.query(wsA.id, saved.id, { sql: 'EXPLAIN DELETE FROM items' })
  assert.equal(explained.hasResultSet, true)
  assert.deepEqual((await service.query(wsA.id, saved.id, { sql: 'SELECT count(*) AS n FROM items' })).rows, [[5]])
  await service.query(wsA.id, saved.id, { sql: 'VACUUM' })
  await service.query(wsA.id, saved.id, { sql: 'REINDEX' })
  await service.query(wsA.id, saved.id, { sql: 'ANALYZE' })
  assert.deepEqual((await service.query(wsA.id, saved.id, { sql: 'SELECT count(*) AS n FROM items' })).rows, [[5]])
})

test('real SQLite path/work-space isolation, API route, corrupt-store refusal and persistence without secrets', async (t) => {
  const { root, wsA, wsB, fileA, service, registry, dataDirectory } = await fixture(t)
  const saved = await service.save(wsA.id, null, sqliteDraft)
  await assert.rejects(() => service.save(wsA.id, null, { ...sqliteDraft, sqlitePath: '../workspace-b/secret.db' }), (error) => error.code === 'VALIDATION')
  await assert.rejects(() => service.save(wsA.id, null, { ...sqliteDraft, sqlitePath: fileA }), (error) => error.code === 'VALIDATION')
  await assert.rejects(() => service.save(wsA.id, null, { ...sqliteDraft, name: 'Missing', sqlitePath: 'data/missing.db' }), (error) => error.code === 'SQLITE_FILE_NOT_FOUND')
  await assert.rejects(() => service.catalog(wsB.id, saved.id), (error) => error.code === 'CONNECTION_NOT_FOUND')
  await assert.rejects(() => service.catalog(wsA.id, '00000000-0000-0000-0000-000000000000'), (error) => error.code === 'CONNECTION_NOT_FOUND')
  await assert.rejects(() => service.catalog(wsA.id, 'not-a-uuid'), (error) => error.code === 'VALIDATION')
  assert.deepEqual((await service.list(wsB.id)).connections, [])
  await assert.rejects(() => service.tableData(wsA.id, saved.id, { schema: 'temp', table: 'items', limit: 5, offset: 0 }), (error) => error.code === 'INVALID_IDENTIFIER')
  await assert.rejects(() => service.query(wsA.id, saved.id, { sql: 'SELECT 1', maxRows: 5000 }), (error) => error.code === 'VALIDATION')
  await assert.rejects(() => service.query(wsA.id, saved.id, { sql: 'SELECT ' + 'x'.repeat(100_001) }), (error) => error.code === 'SQL_INVALID' || error.code === 'VALIDATION')
  await assert.rejects(() => service.save(wsB.id, saved.id, sqliteDraft), (error) => error.code === 'CONNECTION_NOT_FOUND')

  // Symlink escape: only if the OS permits creating a file symlink for the test.
  const outside = join(root, 'outside.db')
  createSqliteFixture(outside)
  let symlinkCreated = false
  try {
    await symlink(outside, join(wsA.path, 'escape.db'), 'file')
    symlinkCreated = true
  } catch {}
  if (symlinkCreated) {
    await assert.rejects(() => service.save(wsA.id, null, { ...sqliteDraft, name: 'Escape', sqlitePath: 'escape.db' }), (error) => error.code === 'WORKSPACE_PATH_ESCAPE')
  } else {
    t.diagnostic('OS did not permit creating a test symlink; symlink escape covered by realpath containment code and lexical tests')
  }

  // Exercise the real route handler with the real Host service.
  const request = (body) => handleApiRequest(new Request('http://127.0.0.1/api/dbWorkbench', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), service)
  const listResponse = await request({ action: 'list', workspaceId: wsA.id })
  assert.equal(listResponse.status, 200)
  assert.equal(listResponse.headers.get('access-control-allow-origin'), null)
  const listText = await listResponse.text()
  assert.ok(!listText.includes('password'))
  const cross = await request({ action: 'catalog', workspaceId: wsB.id, connectionId: saved.id })
  assert.equal(cross.status, 404)
  assert.equal((await cross.json()).error.code, 'CONNECTION_NOT_FOUND')
  assert.equal((await request({ action: 'query', workspaceId: wsA.id, connectionId: saved.id, sql: 'SELECT 1', path: 'x' })).status, 400)
  assert.equal((await request({ action: 'list', workspaceId: 'unknown' })).status, 404)
  const queryResponse = await request({ action: 'query', workspaceId: wsA.id, connectionId: saved.id, sql: 'SELECT name FROM items WHERE id = 1' })
  assert.equal(queryResponse.status, 200)
  assert.deepEqual((await queryResponse.json()).data.rows, [['alpha']])
  const writeResponse = await request({ action: 'query', workspaceId: wsA.id, connectionId: saved.id, sql: 'DELETE FROM items WHERE id = 4' })
  assert.equal(writeResponse.status, 200)
  const writeData = (await writeResponse.json()).data
  assert.equal(writeData.command, 'DELETE')
  assert.equal(writeData.hasResultSet, false)
  assert.equal(writeData.affectedRows, 1)
  assert.equal(Object.hasOwn(writeData, 'readOnly'), false)

  await service.dispose()
  const savedFile = join(dataDirectory, 'connections.json')
  const storeText = await readFile(savedFile, 'utf8')
  assert.ok(!storeText.toLowerCase().includes('password'))
  assert.equal(JSON.parse(storeText).connections[0].sqlitePath, 'data/synthetic.db')
  const reopened = createWorkbenchService({ workspaceRegistry: registry, dataDirectory })
  t.after(async () => { await reopened.dispose() })
  const persisted = await reopened.list(wsA.id)
  assert.equal(persisted.connections.length, 1)
  assert.equal(persisted.connections[0].id, saved.id)
  const afterRestart = await reopened.query(wsA.id, saved.id, { sql: 'SELECT count(*) FROM items' })
  assert.deepEqual(afterRestart.rows, [[3]])

  const badDir = join(root, 'corrupt-data')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(badDir, { recursive: true })
  await writeFile(join(badDir, 'connections.json'), '{not json', 'utf8')
  const corrupt = createWorkbenchService({ workspaceRegistry: registry, dataDirectory: badDir })
  t.after(async () => { await corrupt.dispose() })
  await assert.rejects(() => corrupt.list(wsA.id), (error) => error.code === 'STORAGE_ERROR')
  await writeFile(join(badDir, 'connections.json'), JSON.stringify({ version: 1, connections: [{ id: 'bad', password: 'should-not-load' }] }), 'utf8')
  const invalid = createWorkbenchService({ workspaceRegistry: registry, dataDirectory: badDir })
  t.after(async () => { await invalid.dispose() })
  await assert.rejects(() => invalid.list(wsA.id), (error) => error.code === 'STORAGE_INVALID')
})

test('hard timeout terminates a wedged SQLite worker process and a fresh query succeeds afterwards', async (t) => {
  const { root, wsA, fileA, service } = await fixture(t)
  const saved = await service.save(wsA.id, null, sqliteDraft)
  const heavy = {
    driver: 'sqlite', kind: 'query', target: { file: fileA },
    options: { sql: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c', maxRows: 10 },
  }
  const started = Date.now()
  await assert.rejects(() => runWorkerOperation(heavy, { timeoutMs: 350 }), (error) => error.code === 'QUERY_TIMEOUT' && error.status === 504)
  const elapsed = Date.now() - started
  assert.ok(elapsed >= 300, `timeout fired too early (${elapsed}ms)`)
  assert.ok(elapsed < 2500, `hard-killed worker did not settle promptly (${elapsed}ms)`)
  const after = await service.query(wsA.id, saved.id, { sql: 'SELECT 41 + 1 AS answer' })
  assert.deepEqual(after.rows, [[42]])
  assert.equal((await readFile(join(root, 'plugin-data', 'connections.json'), 'utf8')).includes('password'), false)
})
