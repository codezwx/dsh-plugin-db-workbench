import assert from 'node:assert/strict'
import test from 'node:test'
import { createSqlCompletionSource, parseCompletionToken, completionMatchScore } from '../src/editor.js'

test('SQL completion uses the whole statement, precise replacement ranges, active namespace metadata and stale-response guards', async () => {

function fakeContext(sql, marker = '|') {
  const pos = sql.indexOf(marker)
  if (pos < 0) throw new Error('missing marker')
  const clean = sql.slice(0, pos) + sql.slice(pos + 1)
  const lineStart = clean.lastIndexOf('\n', pos - 1) + 1
  const lineEnd = clean.indexOf('\n', pos)
  const doc = {
    lineAt(p) { return { from: lineStart, text: clean.slice(lineStart, lineEnd < 0 ? clean.length : lineEnd) } },
    toString() { return clean },
  }
  return { explicit: false, pos, state: { doc } }
}

const mysqlProvider = {
  model: { signature: 'mysql-sig', workspaceId: 'w', connectionId: 'c', kind: 'mysql', database: 'inventory', schema: 'inventory' },
  getContext() { return this.model },
  async listDatabases() { return ['inventory', 'analytics', 'Empty Db'] },
  async listSchemas() { return [] },
  async listObjects(db, schema) {
    if (db === 'inventory') return [{ name: 'items', type: 'table' }, { name: 'orders', type: 'table' }, { name: 'item_names', type: 'view' }]
    if (db === 'analytics') return [{ name: 'items', type: 'table' }]
    return []
  },
  async listColumns(db, schema, table) {
    if (db === 'inventory' && table === 'items') return [{ name: 'product_id', type: 'INT' }, { name: 'qty', type: 'INT' }, { name: 'warehouse_id', type: 'INT' }]
    if (db === 'inventory' && table === 'orders') return [{ name: 'order_id', type: 'INT' }, { name: 'qty', type: 'INT' }]
    if (db === 'analytics' && table === 'items') return [{ name: 'wrong_analytics_col', type: 'TEXT' }]
    return []
  },
}
const mysql = createSqlCompletionSource(mysqlProvider)

for (const [sql, test] of [
  ['SELECT i.| FROM inventory.items AS i', (r) => r.from === 9 && r.options.some((o) => o.label === 'product_id') && !r.options.some((o) => o.label === 'wrong_analytics_col')],
  ['SELECT i.pro| FROM inventory.items AS i', (r) => r.from === 9 && r.options.length === 1 && r.options[0].label === 'product_id'],
  ['SELECT items.| FROM inventory.items', (r) => r.from === 13 && r.options.some((o) => o.label === 'qty')],
  ['SELECT items.|', (r) => r.from === 13 && r.options.some((o) => o.label === 'product_id')],
  ['SELECT i.| FROM inventory.items AS i WHERE i.qty > 0', (r) => r.from === 9 && r.options.some((o) => o.label === 'product_id')],
  ['SELECT analytics.|', (r) => r.from === 17 && r.options.some((o) => o.label === 'items') && !r.options.some((o) => o.label === 'product_id')],
  ['SELECT analytics.items.|', (r) => r.from === 23 && r.options.some((o) => o.label === 'wrong_analytics_col') && !r.options.some((o) => o.label === 'product_id')],
  ['SELECT * FROM it|', (r) => r.options[0].label === 'items' && r.options.filter((o) => o.label.toLowerCase() === 'it').length === 0],
  ['SELECT * FROM analytics.items AS ai WHERE ai.|', (r) => r.from === 45 && r.options.some((o) => o.label === 'wrong_analytics_col') && !r.options.some((o) => o.label === 'product_id')],
  ['SELECT /* FROM inventory.items */ i.| FROM inventory.orders AS i', (r) => r.options.some((o) => o.label === 'order_id') && !r.options.some((o) => o.label === 'product_id')],
]) {
  const result = await mysql(fakeContext(sql))
  console.log(sql, result && { from: result.from, labels: result.options.map((o) => o.label).slice(0, 12) })
  if (!result || !test(result)) throw new Error('FAILED mysql: ' + sql)
}
// COMMENTS and strings in FROM scanner must not create fake aliases/tables.
const stringsResult = await mysql(fakeContext("SELECT 'FROM inventory.items AS i' AS txt, i.| FROM inventory.orders AS i"))
if (!stringsResult?.options.some((o) => o.label === 'order_id')) throw new Error('string literal confused alias scanner')
// Unqualified expression position should offer columns from statement tables, including alias after cursor.
const unqualified = await mysql(fakeContext('SELECT prod| FROM inventory.items'))
console.log('unqualified', unqualified?.options.map((o) => o.label).slice(0, 8))
if (unqualified?.options[0]?.label !== 'product_id') throw new Error('unqualified column completion missing')

const pgProvider = {
  model: { signature: 'pg-sig', workspaceId: 'w', connectionId: 'p', kind: 'postgres', database: 'app', schema: 'public' },
  getContext() { return this.model },
  async listDatabases() { return ['app', 'other'] },
  async listSchemas(db) { return db === 'app' ? [{ name: 'public' }, { name: 'Design' }, { name: 'fixture-early' }] : [] },
  async listObjects(db, schema) {
    if (schema === 'public') return [{ name: 'inventory', type: 'table' }, { name: 'orders', type: 'table' }]
    if (schema === 'Design') return [{ name: 'Order Items', type: 'table' }]
    return []
  },
  async listColumns(db, schema, table) {
    if (schema === 'public' && table === 'inventory') return [{ name: 'product_id', type: 'integer' }, { name: 'qty', type: 'integer' }]
    if (schema === 'Design' && table === 'Order Items') return [{ name: 'Total Due', type: 'numeric' }, { name: 'order_id', type: 'integer' }]
    return []
  },
}
const pg = createSqlCompletionSource(pgProvider)
for (const [sql, test] of [
  ['SELECT i.pr| FROM public.inventory i', (r) => r.options.length === 1 && r.options[0].label === 'product_id' && r.options[0].apply === 'product_id'],
  ['SELECT public.|', (r) => r.options.some((o) => o.label === 'orders')],
  ['SELECT public.orders.| FROM public.orders', (r) => r.options.length === 0 || r.options.every((o) => o.type === 'keyword')],
  ['SELECT "Design".|', (r) => r.options.some((o) => o.label === 'Order Items') && r.options.find((o) => o.label === 'Order Items').apply === '"Order Items"'],
  ['SELECT "Design"."Order Items".|', (r) => r.options.some((o) => o.label === 'Total Due' && o.apply === '"Total Due"') && r.options.some((o) => o.label === 'order_id' && o.apply === 'order_id')],
  ['SELECT inventory.|', (r) => r.options.some((o) => o.label === 'product_id')],
  ['SELECT * FROM "Design"."Order Items" oi WHERE oi.Total|', (r) => r.options.length === 1 && r.options[0].label === 'Total Due'],
  ['SELECT other.|', (r) => r === null],
  ['SELECT app.public.| FROM public.inventory', (r) => r === null],
]) {
  const result = await pg(fakeContext(sql))
  console.log(sql, result && { from: result.from, labels: result.options.map((o) => [o.label, o.apply]).slice(0, 10) })
  if (sql === 'SELECT public.orders.| FROM public.orders') {
    if (result !== null) throw new Error('unknown table should not offer columns: ' + JSON.stringify(result))
  } else if (sql === 'SELECT other.|' || sql === 'SELECT app.public.| FROM public.inventory') {
    if (result !== null) throw new Error('unrelated database qualifier should not complete: ' + sql)
  } else if (!result || !test(result)) throw new Error('FAILED pg: ' + sql)
}
const sqliteProvider = {
  model: { signature: 'lite-sig', workspaceId: 'w', connectionId: 's', kind: 'sqlite', database: 'main', schema: 'main' },
  getContext() { return this.model },
  async listSchemas() { return [{ name: 'main' }] },
  async listObjects() { return [{ name: 'items', type: 'table' }, { name: 'item_names', type: 'view' }] },
  async listColumns(db, schema, table) { return table === 'items' ? [{ name: 'id', type: 'INTEGER' }, { name: 'name', type: 'TEXT' }] : [] },
}
const sqlite = createSqlCompletionSource(sqliteProvider)
for (const [sql, expected] of [
  ['SELECT main.|', ['items', 'item_names']],
  ['SELECT i.na| FROM items AS i', ['name']],
  ['SELECT items.|', ['id', 'name']],
  ['SELECT main.items.|', ['id', 'name']],
  ['SELECT * FROM it|', ['items']],
]) {
  const result = await sqlite(fakeContext(sql))
  console.log(sql, result && result.options.map((o) => o.label).slice(0, 8))
  if (!result || result.options[0].label !== expected[0]) throw new Error('FAILED sqlite: ' + sql)
}
// Replacement ranges: empty prefix starts at the cursor immediately after the
// dot (never at the beginning of the qualifier), partial prefixes start at the
// typed fragment, and quoted/underscore identifiers parse correctly.
for (const [line, expected] of [
  ['SELECT inventory.', { parts: ['inventory'], prefix: '', from: 17 }],
  ['SELECT items.', { parts: ['items'], prefix: '', from: 13 }],
  ['SELECT i.', { parts: ['i'], prefix: '', from: 9 }],
  ['SELECT i.pro', { parts: ['i'], prefix: 'pro', from: 9 }],
  ['SELECT _items.', { parts: ['_items'], prefix: '', from: 14 }],
  ['SELECT main.items.', { parts: ['main', 'items'], prefix: '', from: 18 }],
  ['SELECT `weird-db`.`my table`.', { parts: ['weird-db', 'my table'], prefix: '', from: 29 }],
]) {
  const parsed = parseCompletionToken(line)
  assert.deepEqual(parsed.parts.map((part) => part.value), expected.parts, line)
  assert.equal(parsed.prefix, expected.prefix, line)
  assert.equal(parsed.start, expected.from, line)
}

// Late errors after a scope change or CodeMirror abort must not reach the new
// database's editor hint.
{
  let rejectObjects
  let reports = 0
  let current = {
    signature: 'scope-a', workspaceId: 'w', connectionId: 'c', kind: 'mysql', database: 'inventory', schema: 'inventory',
  }
  const delayed = {
    getContext() { return current },
    async listDatabases() { return ['inventory'] },
    listObjects() { return new Promise((_, reject) => { rejectObjects = reject }) },
    async listColumns() { return [] },
    reportError() { reports++ },
    clearError() {},
  }
  const source = createSqlCompletionSource(delayed)
  const pending = source(fakeContext('SELECT inventory.|'))
  await Promise.resolve()
  current = { ...current, signature: 'scope-b', database: 'other', schema: 'other' }
  rejectObjects(new Error('permission denied for old scope'))
  assert.equal(await pending, null)
  assert.equal(reports, 0)

  let rejectAborted
  const abortedProvider = {
    getContext() { return current },
    async listDatabases() { return ['inventory'] },
    listObjects() { return new Promise((_, reject) => { rejectAborted = reject }) },
    reportError() { reports++ },
  }
  const abortedContext = fakeContext('SELECT inventory.|')
  const pendingAbort = createSqlCompletionSource(abortedProvider)(abortedContext)
  await Promise.resolve()
  abortedContext.aborted = true
  rejectAborted(new Error('cancelled'))
  assert.equal(await pendingAbort, null)
  assert.equal(reports, 0)

  // A current-scope error is reported visibly and falls back to keywords.
  reports = 0
  const failing = {
    ...abortedProvider,
    listObjects() { return Promise.reject(new Error('no permission')) },
  }
  const fallback = await createSqlCompletionSource(failing)(fakeContext('SELECT * FROM it|'))
  assert.equal(reports, 1)
  assert.ok(fallback && fallback.options.some((option) => option.label === 'ITERATE'))
}
})

test('ranked fuzzy completion matches sysu to sys_user across long lists and lazy contexts', async () => {
  function fakeContext(sql, marker = '|') {
    const pos = sql.indexOf(marker)
    if (pos < 0) throw new Error('missing marker')
    const clean = sql.slice(0, pos) + sql.slice(pos + 1)
    const lineStart = clean.lastIndexOf('\n', pos - 1) + 1
    const lineEnd = clean.indexOf('\n', pos)
    return { explicit: false, pos, state: { doc: { lineAt() { return { from: lineStart, text: clean.slice(lineStart, lineEnd < 0 ? clean.length : lineEnd) } }, toString() { return clean } } } }
  }
  assert.notEqual(completionMatchScore('sys_user', 'sysu'), null)
  assert.equal(completionMatchScore('sys_user', 'SYSU'), completionMatchScore('sys_user', 'sysu'))
  assert.equal(completionMatchScore('sys_user', 'xuz'), null)
  assert.ok(completionMatchScore('sys_user', 'sys_user') > completionMatchScore('sys_user', 'sysu'))
  assert.ok(completionMatchScore('sys_user', 'sysu') > completionMatchScore('sync_user', 'sysu'))
  assert.notEqual(completionMatchScore('sysUser', 'SU'), null)
  assert.notEqual(completionMatchScore('sys_user', 'su'), null)

  const longColumns = Array.from({ length: 573 }, (_, index) => ({ name: `zz_col_${index}`, type: 'TEXT' }))
  longColumns.push({ name: 'sys_user_state', type: 'VARCHAR(16)' })
  const longTables = Array.from({ length: 600 }, (_, index) => ({ name: `zz_table_${index}`, type: 'table' }))
  longTables.push({ name: 'sys_user', type: 'table' }, { name: 'sys_user_role', type: 'table' }, { name: 'sync_user', type: 'table' })
  let objectCalls = 0
  let columnCalls = 0
  const provider = {
    model: { signature: 'fresh', workspaceId: 'w', connectionId: 'c', kind: 'mysql', database: 'app', schema: 'app' },
    getContext() { return this.model },
    async listDatabases() { return ['app'] },
    async listSchemas() { return [] },
    async listObjects() { objectCalls++; return longTables },
    async listColumns() { columnCalls++; return longColumns },
  }
  const source = createSqlCompletionSource(provider)
  const fromResult = await source(fakeContext('SELECT * FROM sysu|'))
  assert.equal(fromResult.options[0].label, 'sys_user')
  assert.equal(fromResult.options[0].apply, 'sys_user')
  assert.ok(fromResult.options.some((option) => option.label === 'sys_user_role'))
  assert.equal(objectCalls, 1)

  const qualified = await source(fakeContext('SELECT * FROM app.sysu|'))
  assert.equal(qualified.options[0].label, 'sys_user')
  const upper = await source(fakeContext('SELECT * FROM app.SYSU|'))
  assert.equal(upper.options[0].label, 'sys_user')

  // A fresh provider (as after reload/new empty console) fetches the active
  // schema metadata on demand. Dot completion after sys_user likewise loads
  // the full column list before ranking; later zz columns must not hide it.
  const columns = await source(fakeContext('SELECT sys_user_state| FROM app.sys_user'))
  assert.equal(columns.options[0].label, 'sys_user_state')
  const qualifiedColumns = await source(fakeContext('SELECT * FROM app.sys_user AS u WHERE u.sysu|'))
  assert.equal(qualifiedColumns.options[0].label, 'sys_user_state')
  const shortInitials = await source(fakeContext('SELECT * FROM app.sys_user AS u WHERE u.sus|'))
  assert.equal(shortInitials.options[0].label, 'sys_user_state')
  assert.equal(columnCalls, 3)
  assert.equal(objectCalls, 3)
})
