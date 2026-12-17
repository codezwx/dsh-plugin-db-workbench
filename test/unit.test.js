import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { handleApiRequest, validateRequest } from '../lib/api.js'
import { normalizeConnectionInput, normalizeSqlitePath } from '../lib/connections.js'
import { WorkbenchError } from '../lib/errors.js'
import { MAX_RESULT_BYTES, resultFromArrays } from '../lib/result.js'
import { createWorkbenchService } from '../lib/service.js'
import { checkSql } from '../lib/sql-policy.js'
import { ConnectionStore, MAX_STORED_CONNECTIONS } from '../lib/store.js'
import { resolvePluginDataDirectory } from '../host.js'
import { makeTemp, registryFor } from './helpers.js'

test('public metadata, locales, bundle patch, icon and data-directory resolution', async () => {
  const pkg = JSON.parse(await readFile('package.json', 'utf8'))
  assert.equal(pkg.name, 'dsh-plugin-db-workbench')
  assert.equal(pkg.version, '0.2.0-dev.3')
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.repository.url, 'git+https://github.com/codez-yydd/dsh-plugin-db-workbench.git')
  assert.equal(pkg.engines.dsh, '^0.3.0-rc.3')
  assert.equal(pkg.engines.node, '>=24.10.0')
  assert.equal(pkg.dsh.bundle.patch, './db-workbench.yml')
  assert.deepEqual(pkg.dsh.client.inject, [
    '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-ui-layout',
    '@deepseek-ai/dsh-client-ui-sidebar-right',
  ])
  assert.equal(pkg.dependencies.pg, '8.23.1')
  assert.equal(pkg.dependencies['pg-cursor'], '2.22.1')
  assert.equal(pkg.dependencies.mysql2, '3.27.0')
  assert.ok(!Object.keys(pkg.dependencies).some((name) => /sqlite|playwright|pglite/.test(name)))
  const patch = await readFile('db-workbench.yml', 'utf8')
  assert.match(patch, /- id: db-workbench\n\s+name: dsh-plugin-db-workbench\n\s+config: \{\}/)
  const zh = JSON.parse(await readFile('locale/zh.json', 'utf8'))
  const en = JSON.parse(await readFile('locale/en.json', 'utf8'))
  assert.equal(zh.meta.title, '数据库工作台')
  assert.equal(en.meta.title, 'Database Workbench')
  assert.ok(zh.meta.description.length > 20 && en.meta.description.length > 20)
  assert.equal(zh.meta.detail, undefined)
  assert.equal(en.meta.detail, undefined)
  const icon = await readFile('icon.svg', 'utf8')
  assert.match(icon, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="36" height="36" viewBox="0 0 36 36">/)
  assert.ok(!/<(?:script|image|foreignObject|style)\b|\son\w+=|href=/i.test(icon))
  assert.ok(Buffer.byteLength(icon) < 256 * 1024)
  assert.ok((await readFile('LICENSE', 'utf8')).startsWith('MIT License'))

  assert.equal(resolvePluginDataDirectory({ DSH_PROFILE_DIR: 'C:\\isolated\\profiles\\web', DSH_HOME: 'C:\\ignored' }), 'C:\\isolated\\profiles\\web\\plugin-data\\dsh-plugin-db-workbench')
  assert.equal(resolvePluginDataDirectory({ DSH_HOME: 'C:\\isolated', DSH_PROFILE: 'web' }), 'C:\\isolated\\profiles\\web\\plugin-data\\dsh-plugin-db-workbench')
  assert.equal(resolvePluginDataDirectory({ DSH_HOME: 'C:\\isolated' }), 'C:\\isolated\\profiles\\web\\plugin-data\\dsh-plugin-db-workbench')
  assert.equal(resolvePluginDataDirectory({}, 'C:\\Users\\tester'), 'C:\\Users\\tester\\.dsh\\plugin-data\\dsh-plugin-db-workbench')
})

test('strict API request shapes, status codes and no permissive CORS headers', async () => {
  assert.deepEqual(validateRequest({ action: 'list', workspaceId: 'ws-1' }), { action: 'list', workspaceId: 'ws-1' })
  assert.throws(() => validateRequest(null), /JSON object/)
  assert.throws(() => validateRequest({ action: 'list', workspaceId: 'ws-1', path: 'outside.db' }), /Unexpected field "path"/)
  assert.throws(() => validateRequest({ action: 'query', workspaceId: 'ws', connectionId: 'id', sql: 'SELECT 1', extra: true }), /Unexpected field "extra"/)
  assert.throws(() => validateRequest({ action: 'list' }), /workspaceId is required/)
  assert.throws(() => validateRequest({ action: 'query', workspaceId: 'ws', connectionId: 'id', sql: 1 }), /sql is invalid/)
  assert.throws(() => validateRequest({ action: 'tableData', workspaceId: 'ws', connectionId: 'id', schema: 'main', table: 't', limit: '2' }), /limit must be an integer/)
  assert.throws(() => validateRequest({ action: 'delete', workspaceId: 'ws' }), /id is required/)

  const service = { list: async (ws) => ({ connections: [], ws }) }
  const request = (method, body, headers = { 'content-type': 'application/json' }) =>
    new Request('http://127.0.0.1/api/dbWorkbench', { method, headers, body })
  const ok = await handleApiRequest(request('POST', JSON.stringify({ action: 'list', workspaceId: 'ws' })), service)
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('cache-control'), 'no-store')
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(ok.headers.get('access-control-allow-origin'), null)
  assert.deepEqual(await ok.json(), { ok: true, data: { connections: [], ws: 'ws' } })
  assert.equal((await handleApiRequest(request('GET', null, {}), service)).status, 405)
  assert.equal((await handleApiRequest(request('POST', '{}', { 'content-type': 'text/plain' }), service)).status, 415)
  assert.equal((await handleApiRequest(request('POST', '{bad'), service)).status, 400)
  assert.equal((await handleApiRequest(request('POST', 'x'.repeat(256 * 1024 + 1)), service)).status, 413)
  const generic = await handleApiRequest(request('POST', JSON.stringify({ action: 'list', workspaceId: 'ws' })), {
    list: async () => { throw new Error('must not leak internal detail') },
  })
  assert.equal(generic.status, 500)
  assert.deepEqual(await generic.json(), { ok: false, error: { code: 'INTERNAL', message: 'Unexpected Database Workbench error.' } })
})

test('connection normalization rejects path escapes, bad hosts and invalid TLS modes', () => {
  assert.equal(normalizeSqlitePath('data\\nested/fixture.db'), 'data/nested/fixture.db')
  for (const value of ['../outside.db', 'data/../../outside.db', '/abs.db', '\\abs.db', 'C:\\abs.db', 'C:relative.db', 'data//x.db', 'data/./x.db', '', 'a\0b.db']) {
    assert.throws(() => normalizeSqlitePath(value), /sqlitePath|invalid|relative/i, value)
  }
  assert.deepEqual(normalizeConnectionInput({ kind: 'postgres', name: 'Local PG', host: '::1', database: 'app', username: 'reader' }), {
    kind: 'postgres', name: 'Local PG', host: '::1', port: 5432, database: 'app', username: 'reader', sslMode: 'verify-full',
  })
  assert.equal(normalizeConnectionInput({ kind: 'mysql', name: 'M', host: 'localhost', database: 'd', username: 'u', sslMode: 'disable' }).port, 3306)
  for (const host of ['postgres://user:pass@host/db', 'host/path', 'user@host', 'host:5432', 'ho st', '[::1]', 'fe80::1%eth0']) {
    assert.throws(() => normalizeConnectionInput({ kind: 'postgres', name: 'N', host, database: 'd', username: 'u' }), /host must be/, host)
  }
  assert.throws(() => normalizeConnectionInput({ kind: 'mysql', name: 'N', host: 'localhost', database: 'd', username: 'u', sslMode: 'require' }), /sslMode/)
  assert.throws(() => normalizeConnectionInput({ kind: 'sqlite', name: 'N', sqlitePath: 'a.db', host: 'localhost' }), /not valid for a SQLite/)
  assert.throws(() => normalizeConnectionInput({ kind: 'postgres', name: 'N', host: 'localhost', database: 'd', username: 'u', port: 70000 }), /port/)
})

test('SQL shape gate allows writes and single-statement routine bodies; rejects transaction control, multi-statements and unsafe executable comments', () => {
  for (const dialect of ['sqlite', 'postgres', 'mysql']) {
    for (const sql of ['DELETE FROM t', 'UPDATE t SET a=1', 'INSERT INTO t VALUES (1)', 'CREATE TABLE x(a)', 'DROP TABLE t', 'PRAGMA table_info(t)', 'VACUUM', 'REINDEX', 'ANALYZE']) {
      assert.equal(checkSql(dialect, sql), sql.split(' ')[0], `${dialect}: ${sql}`)
    }
    for (const sql of [
      'BEGIN', 'BEGIN TRANSACTION', 'COMMIT', 'ROLLBACK', 'SAVEPOINT a', 'RELEASE SAVEPOINT a',
      'START TRANSACTION', 'END', 'ABORT', 'XA START \'x\'', 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE',
    ]) {
      assert.throws(() => checkSql(dialect, sql), (error) => error instanceof WorkbenchError && error.code === 'SQL_TRANSACTION_UNSUPPORTED', `${dialect}: ${sql}`)
    }
    assert.equal(checkSql(dialect, 'SET autocommit = 1'), 'SET')
    assert.throws(() => checkSql(dialect, 'SELECT 1; SELECT 2'), (error) => error.code === 'SQL_MULTIPLE_STATEMENTS')
    assert.throws(() => checkSql(dialect, 'SELECT 1;\n-- hidden\nDELETE FROM t'), (error) => error.code === 'SQL_MULTIPLE_STATEMENTS')
    assert.equal(checkSql(dialect, 'SELECT \'a;b\' AS s; -- trailing'), 'SELECT')
    assert.equal(checkSql(dialect, '/* lead */ WITH x AS (SELECT 1) SELECT * FROM x'), 'WITH')
    assert.throws(() => checkSql(dialect, ''), (error) => error.code === 'SQL_EMPTY')
    assert.throws(() => checkSql(dialect, 'SELECT \'unterminated'), (error) => error.code === 'SQL_INVALID')
    assert.throws(() => checkSql(dialect, 'SELECT 1\0'), (error) => error.code === 'SQL_INVALID')
  }
  assert.equal(checkSql('postgres', 'SELECT $$a;b$$ AS txt'), 'SELECT')
  assert.equal(checkSql('postgres', 'SELECT $tag$x;y$tag$ AS txt'), 'SELECT')
  assert.equal(checkSql('postgres', 'SELECT E\'a\\\'; SELECT 2\' AS x'), 'SELECT')
  assert.equal(checkSql('postgres', 'SELECT 1 /* outer /* inner ; */ still outer */'), 'SELECT')
  assert.equal(checkSql('postgres', 'SELECT "pg_catalog"."now"()'), 'SELECT')
  assert.equal(checkSql('postgres', 'CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RETURN 1; END; $$'), 'CREATE')
  assert.equal(checkSql('postgres', 'CREATE FUNCTION f() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT CASE WHEN true THEN 1 ELSE 2 END; SELECT 2; END'), 'CREATE')
  assert.throws(() => checkSql('postgres', 'PREPARE TRANSACTION \'x\''), (error) => error.code === 'SQL_TRANSACTION_UNSUPPORTED')
  // MySQL routine/event/trigger bodies with semicolons are one CREATE statement, including nested CASE/END IF.
  assert.equal(checkSql('mysql', 'CREATE PROCEDURE p(IN x INT) BEGIN DECLARE y INT DEFAULT 1; IF x > 0 THEN SET y = CASE WHEN x = 1 THEN 2 ELSE 3 END; END IF; INSERT INTO t VALUES (y); SELECT * FROM t; END'), 'CREATE')
  assert.equal(checkSql('mysql', 'CREATE FUNCTION f(x INT) RETURNS INT DETERMINISTIC BEGIN RETURN x + 1; END'), 'CREATE')
  assert.equal(checkSql('mysql', 'CREATE TRIGGER tr BEFORE INSERT ON t FOR EACH ROW BEGIN SET NEW.a = 1; END'), 'CREATE')
  assert.equal(checkSql('mysql', 'CREATE EVENT e ON SCHEDULE EVERY 1 DAY DO BEGIN DELETE FROM t; END'), 'CREATE')
  assert.throws(() => checkSql('mysql', 'CREATE PROCEDURE p() BEGIN SELECT 1;'), (error) => error.code === 'SQL_INVALID')
  // SQLite trigger bodies are one statement; CASE expressions inside them do not close BEGIN early.
  assert.equal(checkSql('sqlite', 'CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE t SET x = CASE WHEN new.x > 0 THEN 1 ELSE 0 END; INSERT INTO log VALUES (1); END'), 'CREATE')
  assert.throws(() => checkSql('sqlite', 'CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; SELECT 2; END; SELECT 3'), (error) => error.code === 'SQL_MULTIPLE_STATEMENTS')
  // SQLite file-boundary statements are refused by shape; ordinary PRAGMA/VACUUM/DDL are not.
  for (const sql of ['ATTACH DATABASE \'x.db\' AS x', 'DETACH DATABASE main', 'VACUUM INTO \'x.db\'', 'VACUUM main INTO \'x.db\'']) {
    assert.throws(() => checkSql('sqlite', sql), (error) => error.code === 'SQL_FORBIDDEN_STATEMENT', sql)
  }
  // Engine functions are no longer policy-blocked: DB privileges decide what executes.
  for (const sql of ['SELECT pg_catalog.pg_read_file(\'/etc/passwd\')', 'SELECT pg_catalog.pg_read_file(\'/etc/passwd\')', 'SELECT "dblink"(\'x\')', 'SELECT lo_import(\'/etc/passwd\')', 'SELECT set_config(\'x\', \'y\', false)', 'SELECT nextval(\'s\')']) {
    assert.equal(checkSql('postgres', sql), 'SELECT', sql)
  }
  for (const sql of ['SELECT LOAD_FILE(\'/etc/passwd\')', 'SELECT BENCHMARK(1000000, 1)', 'SELECT SLEEP(5)', 'SELECT * FROM t INTO OUTFILE \'/tmp/x\'']) {
    assert.equal(checkSql('mysql', sql), 'SELECT', sql)
  }
  assert.throws(() => checkSql('mysql', 'SELECT /*!50000 1 */'), (error) => error.code === 'SQL_FORBIDDEN_COMMENT')
  assert.throws(() => checkSql('mysql', 'SELECT /*M!100000 1 */'), (error) => error.code === 'SQL_FORBIDDEN_COMMENT')
  assert.equal(checkSql('mysql', 'SELECT /*+ MAX_EXECUTION_TIME(1000) */ 1'), 'SELECT')
  assert.throws(() => checkSql('mysql', 'SELECT 1--comment without space; SELECT 2'), (error) => error.code === 'SQL_MULTIPLE_STATEMENTS')
  assert.equal(checkSql('mysql', 'SELECT 1 -- real comment\n;'), 'SELECT')
  assert.equal(checkSql('mysql', 'SELECT \'a\\\'b;c\' AS s'), 'SELECT')
  assert.equal(checkSql('mysql', 'SELECT 1; -- only comment after'), 'SELECT')
})

test('result bounds preserve NULL, bigint safety, clipping, row limits and enforced byte/columns budgets', () => {
  const big = 9007199254740993n
  const result = resultFromArrays(['n', 'big', 'empty', 'blob'], [[42n, big, null, new Uint8Array([0, 255, 16])]], {
    maxRows: 10, durationMs: 1.7, extra: { truncated: false, rowCount: 999, source: 'query' },
  })
  assert.equal(result.rows[0][0], 42)
  assert.equal(result.rows[0][1], '9007199254740993')
  assert.equal(result.rows[0][2], null)
  assert.equal(result.rows[0][3], '0x00ff10 [BLOB 3 bytes]')
  assert.deepEqual(result.cellMeta, [['n', 'b', null, 'a']])
  assert.equal(result.truncated, false)
  assert.equal(result.rowCount, 1)
  assert.equal(result.durationMs, 2)
  assert.equal(result.source, 'query')

  const limited = resultFromArrays(['a'], [[1], [2], [3]], { maxRows: 2, durationMs: 0, extra: { truncated: false } })
  assert.deepEqual(limited.rows, [[1], [2]])
  assert.equal(limited.rowCount, 2)
  assert.equal(limited.truncated, true)
  assert.equal(limited.rowTruncated, true)
  assert.deepEqual(limited.cellMeta, [['n'], ['n']])

  const clipped = resultFromArrays(['a'], [['x'.repeat(40_000)], ['y'.repeat(100)]], { maxRows: 10, durationMs: 0 })
  assert.equal(clipped.rows[0][0].length, 32_769)
  assert.equal(clipped.rows[0][0].endsWith('…'), true)
  assert.equal(clipped.truncatedCells, 1)
  assert.equal(clipped.truncated, true)

  // Wide result: one row with 512 long cells must still fit the overall budget.
  const wideRow = Array.from({ length: 512 }, () => 'z'.repeat(50_000))
  const wide = resultFromArrays(Array.from({ length: 512 }, (_, i) => 'c' + i), [wideRow], { maxRows: 10, durationMs: 0 })
  assert.equal(wide.rowCount, 1)
  assert.ok(wide.estimatedBytes <= MAX_RESULT_BYTES)
  assert.ok(Buffer.byteLength(JSON.stringify(wide), 'utf8') <= MAX_RESULT_BYTES + 4096)
  assert.ok(wide.truncatedCells > 0)
  assert.throws(() => resultFromArrays(Array.from({ length: 513 }, (_, i) => 'c' + i), [[]], { maxRows: 1, durationMs: 0 }), (error) => error.code === 'RESULT_TOO_WIDE')

  // Many rows: stop when the aggregate byte budget is exhausted.
  const bigRows = Array.from({ length: 300 }, (_, i) => ['row' + i, 'q'.repeat(30_000)])
  const bounded = resultFromArrays(['id', 'text'], bigRows, { maxRows: 300, durationMs: 0, extra: { truncated: false, rowCount: 1 } })
  assert.ok(bounded.rowCount > 0 && bounded.rowCount < 300)
  assert.equal(bounded.rowTruncated, true)
  assert.equal(bounded.byteTruncated, true)
  assert.equal(bounded.truncated, true)
  assert.ok(bounded.estimatedBytes <= MAX_RESULT_BYTES)
  assert.ok(Buffer.byteLength(JSON.stringify(bounded), 'utf8') < 5 * 1024 * 1024)
})

test('resultFromArrays cellMeta distinguishes lossless, clipped, bigint, BLOB, date, JSON, boolean and unprintable cells', () => {
  const big = 9007199254740993n
  const bytes = new Uint8Array([0, 255])
  const longBytes = new Uint8Array(100).fill(7)
  const cyclic = {}
  cyclic.self = cyclic
  const result = resultFromArrays([
    'dup', 'dup', 'empty', 'text', 'clip', 'big', 'safeBig', 'num', 'bool', 'date',
    'obj', 'arr', 'bytes', 'longBytes', 'null', 'undef', 'cyclic', 'nan', 'objClip',
  ], [[
    'left', 'right', '', 'plain', 'x'.repeat(40_000), big, 42n, 1.5, true, new Date('2024-01-02T03:04:05.000Z'),
    { a: 1 }, [1, 2], bytes, longBytes, null, undefined, cyclic, NaN, { a: 'y'.repeat(5_000) },
  ]], { maxRows: 10, durationMs: 0 })
  assert.deepEqual(result.columns.map((column) => column.name), [
    'dup', 'dup', 'empty', 'text', 'clip', 'big', 'safeBig', 'num', 'bool', 'date',
    'obj', 'arr', 'bytes', 'longBytes', 'null', 'undef', 'cyclic', 'nan', 'objClip',
  ])
  assert.equal(result.rowCount, 1)
  assert.equal(result.cellMeta.length, result.rows.length)
  assert.equal(result.cellMeta[0].length, result.columns.length)
  assert.deepEqual(result.cellMeta[0], [
    's', 's', 's', 's', 't', 'b', 'n', 'n', 'o', 'd',
    'j', 'j', 'a', 'a', null, null, 'x', 'x', 'j',
  ])
  // Display values are unchanged by metadata: duplicate names, empty vs null,
  // exact bigint text, ISO date, JSON strings, BLOB previews and placeholders.
  assert.deepEqual(result.rows[0].slice(0, 4), ['left', 'right', '', 'plain'])
  assert.equal(result.rows[0][4].length, 32_769)
  assert.equal(result.rows[0][4].endsWith('…'), true)
  assert.equal(result.rows[0][5], '9007199254740993')
  assert.equal(result.rows[0][6], 42)
  assert.equal(result.rows[0][8], true)
  assert.equal(result.rows[0][9], '2024-01-02T03:04:05.000Z')
  assert.equal(result.rows[0][10], '{"a":1}')
  assert.equal(result.rows[0][11], '[1,2]')
  assert.equal(result.rows[0][12], '0x00ff [BLOB 2 bytes]')
  assert.match(result.rows[0][13], /^0x0707.*… \[BLOB 100 bytes\]$/)
  assert.equal(result.rows[0][14], null)
  assert.equal(result.rows[0][15], null)
  assert.equal(result.rows[0][16], '[unprintable value]')
  assert.equal(result.rows[0][17], 'NaN')
  assert.equal(typeof result.rows[0][18], 'string')
  assert.ok(result.rows[0][18].endsWith('…'))
  assert.ok(result.rows[0][18].length <= 4097)
  // The clipped string, clipped JSON and original invalid-date/objects are lossy;
  // BLOB previews carry tag 'a' even when the display cell itself is not clipped.
  assert.equal(result.truncatedCells, 2)
  assert.equal(result.truncated, true)
  assert.ok(result.estimatedBytes <= MAX_RESULT_BYTES)
  assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= MAX_RESULT_BYTES + 4096)
})

test('store write and read share the 500-record cap; an oversized write never replaces the existing file', async (t) => {
  const directory = await makeTemp(t)
  const store = new ConnectionStore(join(directory, 'private'))
  const record = (index) => ({ id: 'record-' + index, workspaceId: 'workspace-' + index, kind: 'postgres', name: 'N' + index })
  await store.write(Array.from({ length: MAX_STORED_CONNECTIONS }, (_, index) => record(index)))
  const before = await readFile(store.file, 'utf8')
  assert.equal((await store.read()).length, 500)
  await assert.rejects(
    () => store.write(Array.from({ length: MAX_STORED_CONNECTIONS + 1 }, (_, index) => record(index))),
    (error) => error instanceof WorkbenchError && error.code === 'CONNECTION_LIMIT' && error.status === 409,
  )
  assert.equal(await readFile(store.file, 'utf8'), before)
  assert.equal((await store.read()).length, 500)
})

test('credential scope, workspace isolation, no secret persistence/echo, runner lifecycle cleanup', async (t) => {
  const directory = await makeTemp(t)
  const wsA = { id: 'ws-a', title: 'A', path: directory }
  const workspaceRegistry = registryFor([wsA, { id: 'ws-b', title: 'B', path: directory }])
  const operations = []
  let mode = 'resolve'
  let release = null
  let aborted = 0
  const fakeRunner = (operation, { signal }) => {
    operations.push(JSON.parse(JSON.stringify(operation)))
    if (mode === 'pending') {
      return new Promise((resolve, reject) => {
        release = () => resolve({ ok: true, rows: [] })
        signal.addEventListener('abort', () => {
          aborted++
          reject(Object.assign(new Error('aborted'), { code: 'OPERATION_ABORTED' }))
        }, { once: true })
      })
    }
    return Promise.resolve({ rows: [], columns: [] })
  }
  const service = createWorkbenchService({ workspaceRegistry, dataDirectory: join(directory, 'plugin-data'), runOperation: fakeRunner })
  t.after(async () => { await service.dispose() })
  const base = { kind: 'postgres', name: 'Synthetic PG', host: 'one.example', port: 5432, database: 'app', username: 'reader', sslMode: 'verify-full' }
  const saved = await service.save('ws-a', null, base, { password: 's3cret-one' })
  assert.equal(saved.hasPassword, true)
  assert.equal(JSON.stringify(saved).includes('s3cret'), false)
  assert.equal(JSON.stringify(await service.list('ws-a')).includes('s3cret'), false)
  assert.equal(JSON.stringify(await service.list('ws-b')).includes(saved.id), false)
  const file = join(directory, 'plugin-data', 'connections.json')
  const text = await readFile(file, 'utf8')
  assert.ok(!text.includes('s3cret'))
  assert.ok(!text.toLowerCase().includes('password'))
  const stored = JSON.parse(text)
  assert.equal(stored.version, 1)
  assert.equal(stored.connections.length, 1)
  assert.deepEqual(Object.keys(stored.connections[0]).sort(), ['createdAt', 'database', 'host', 'id', 'kind', 'name', 'port', 'sslMode', 'updatedAt', 'username', 'workspaceId'].sort())

  await service.test('ws-a', saved.id, { ...base, host: 'ONE.EXAMPLE' }, undefined)
  let last = operations.at(-1)
  assert.equal(last.secrets.password, 's3cret-one')
  assert.equal(Object.hasOwn(last.target, 'password'), false)
  assert.equal(last.target.password, undefined)
  assert.equal(last.target.host, 'one.example')

  // Same connection id, changed target identity: never send the old password.
  await service.test('ws-a', saved.id, { ...base, host: 'other.example' }, undefined)
  assert.equal(operations.at(-1).secrets.password, '')
  assert.equal(operations.at(-1).target.host, 'other.example')
  await service.test('ws-a', saved.id, { ...base, sslMode: 'disable' }, undefined)
  assert.equal(operations.at(-1).secrets.password, '')
  // Explicit new password is sent to that tested draft only.
  await service.test('ws-a', saved.id, { ...base, port: 5433 }, { password: 's3cret-new' })
  assert.equal(operations.at(-1).secrets.password, 's3cret-new')
  await service.test('ws-a', saved.id, base, { clearPassword: true })
  assert.equal(operations.at(-1).secrets.password, '')

  // Saving a changed target without a new password clears the old in-memory secret.
  const rebound = await service.save('ws-a', saved.id, { ...base, port: 5433 }, undefined)
  assert.equal(rebound.hasPassword, false)
  await service.test('ws-a', saved.id, { ...base, port: 5433 }, undefined)
  assert.equal(operations.at(-1).secrets.password, '')
  const repassword = await service.save('ws-a', saved.id, { ...base, host: 'two.example', port: 5433 }, { password: 's3cret-two' })
  assert.equal(repassword.hasPassword, true)
  await service.test('ws-a', saved.id, { ...base, host: 'two.example', port: 5433 }, undefined)
  assert.equal(operations.at(-1).secrets.password, 's3cret-two')
  const cleared = await service.save('ws-a', saved.id, { ...base, host: 'two.example', port: 5433 }, { clearPassword: true })
  assert.equal(cleared.hasPassword, false)

  const beforeCross = operations.length
  await assert.rejects(() => service.test('ws-b', saved.id, base, { password: 'cross' }), (error) => error.code === 'CONNECTION_NOT_FOUND')
  await assert.rejects(() => service.catalog('ws-b', saved.id), (error) => error.code === 'CONNECTION_NOT_FOUND')
  await assert.rejects(() => service.query('ws-b', saved.id, { sql: 'SELECT 1' }), (error) => error.code === 'CONNECTION_NOT_FOUND')
  await assert.rejects(() => service.list('missing-workspace'), (error) => error.code === 'WORKSPACE_NOT_FOUND')
  assert.equal(operations.length, beforeCross)

  // Network connections no longer expose the old full-catalog scan.
  await assert.rejects(
    () => service.catalog('ws-a', saved.id),
    (error) => error.code === 'INVALID_OPERATION' && error.status === 400,
  )
  assert.equal(operations.length, beforeCross)

  // Every trackable operation is removed from activeRuns in finally.
  await service.query('ws-a', saved.id, { sql: 'SELECT 1', database: 'app' })
  assert.deepEqual(service.debugState().activeOperations, 0)
  mode = 'pending'
  const pending = service.query('ws-a', saved.id, { sql: 'SELECT 1' })
  for (let attempt = 0; attempt < 100 && operations.at(-1)?.kind !== 'query'; attempt++) await new Promise((resolve) => setTimeout(resolve, 5))
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(service.debugState().activeOperations, 1)
  release()
  await pending
  assert.equal(service.debugState().activeOperations, 0)
  mode = 'pending'
  const hanging = service.query('ws-a', saved.id, { sql: 'SELECT 1' })
  for (let attempt = 0; attempt < 100 && service.debugState().activeOperations !== 1; attempt++) await new Promise((resolve) => setTimeout(resolve, 5))
  const disposePromise = service.dispose()
  await assert.rejects(() => hanging, (error) => ['OPERATION_ABORTED', 'WORKBENCH_DISPOSED'].includes(error.code))
  await disposePromise
  assert.equal(aborted, 1)
  assert.equal(service.debugState().activeOperations, 0)
  assert.equal(service.debugState().secretCount, 0)
  await assert.rejects(() => service.query('ws-a', saved.id, { sql: 'SELECT 1' }), (error) => error.code === 'WORKBENCH_DISPOSED')
})
