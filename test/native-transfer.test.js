import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import {
  createTransferJob,
  exportDatabase,
  importDatabase,
  resolveNativeTools,
  runSqlFile,
} from '../lib/native-transfer.js'

const TOOL_EXT = process.platform === 'win32' ? '.exe' : ''

async function makeWorkspace(t) {
  await mkdir(join(process.cwd(), '.tmp'), { recursive: true })
  const dir = await mkdtemp(join(process.cwd(), '.tmp', 'transfer-test-unit-'))
  t.after(async () => { await rm(dir, { recursive: true, force: true }) })
  await mkdir(join(dir, 'out'))
  return dir
}

async function expectError(promise, code, check = () => {}) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code)
    check(error)
    return true
  })
}

function createSource(file, writer) {
  writer.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA wal_autocheckpoint=0;
    CREATE TABLE implicit(id TEXT, note TEXT);
    INSERT INTO implicit(rowid, id, note) VALUES (5, 'five', 'a''b; -- not a comment'), (99, 'ninety-nine', NULL);
    CREATE TABLE plain(id INTEGER PRIMARY KEY, value TEXT NOT NULL, payload BLOB);
    CREATE TABLE audit(msg TEXT);
    CREATE VIEW labels AS SELECT id, note FROM implicit;
    CREATE TRIGGER plain_ai AFTER INSERT ON plain BEGIN
      INSERT INTO audit(msg) VALUES (CASE WHEN NEW.value = 'boom' THEN 'x' ELSE 'new:' || NEW.value END);
    END;
  `)
  writer.exec(`INSERT INTO implicit(rowid, id, note) VALUES (700, 'wal-row', 'only in the WAL'); INSERT INTO plain(value, payload) VALUES ('alpha', X'00FF10'), ('βeta', NULL);`)
}

test('resolveNativeTools validates explicit file names and directories', async (t) => {
  assert.deepEqual(resolveNativeTools('sqlite'), { sqlite: 'node:sqlite', errors: {} })
  const dir = await makeWorkspace(t)
  const bin = join(dir, 'bin')
  await mkdir(bin)
  for (const name of ['mysqldump', 'mysql', 'pg_dump', 'pg_restore', 'psql', 'evil']) {
    await writeFile(join(bin, name + TOOL_EXT), 'fake')
  }
  const mysql = resolveNativeTools('mysql', { dir: bin })
  assert.equal(mysql.mysqldump, join(bin, 'mysqldump' + TOOL_EXT))
  assert.equal(mysql.mysql, join(bin, 'mysql' + TOOL_EXT))
  const pg = resolveNativeTools('postgresql', { pgDir: bin })
  assert.equal(pg.pg_dump, join(bin, 'pg_dump' + TOOL_EXT))
  assert.equal(pg.pg_restore, join(bin, 'pg_restore' + TOOL_EXT))
  assert.equal(pg.psql, join(bin, 'psql' + TOOL_EXT))
  // A configured path/directory cannot turn a tool name into an arbitrary program.
  await assert.rejects(
    async () => resolveNativeTools('mysql', { mysql: join(bin, 'evil' + TOOL_EXT) }),
    (error) => error.code === 'NATIVE_TOOL_OVERRIDE_INVALID',
  )
  await assert.rejects(
    async () => resolveNativeTools('mysql', { dir: join(dir, 'missing') }),
    (error) => error.code === 'NATIVE_TOOL_OVERRIDE_INVALID',
  )
  await assert.rejects(
    async () => resolveNativeTools('mysql', { dir: 'relative-bin' }),
    (error) => error.code === 'NATIVE_TOOL_OVERRIDE_INVALID',
  )
  const explicit = resolveNativeTools('mysql', { mysqldump: join(bin, 'mysqldump' + TOOL_EXT) })
  assert.equal(explicit.mysqldump, join(bin, 'mysqldump' + TOOL_EXT))
})

test('SQLite online backup preserves implicit ROWIDs, WAL contents and triggers without sidecars', async (t) => {
  const ws = await makeWorkspace(t)
  const writer = new DatabaseSync(join(ws, 'source.sqlite'))
  try {
    createSource(join(ws, 'source.sqlite'), writer)
    const result = await exportDatabase({
      kind: 'sqlite', operation: 'export', workspacePath: ws, sourcePath: 'source.sqlite', outputPath: 'out/backup.sqlite',
    })
    assert.equal(result.ok, true)
    assert.equal(result.status, 'success')
    assert.equal(result.tool, 'sqlite')
    assert.equal(result.outputPath, 'out/backup.sqlite')
    assert.equal(result.mayHavePartialEffect, false)
    assert.equal(result.preservesImplicitRowids, true)
    assert.equal(result.integrity, 'ok')
    assert.ok(result.bytes > 0)
  } finally {
    writer.close()
  }
  const backupFile = join(ws, 'out', 'backup.sqlite')
  const db = new DatabaseSync(backupFile, { readOnly: true })
  try {
    assert.deepEqual(db.prepare('SELECT rowid, id, note FROM implicit ORDER BY rowid').all().map((row) => ({ ...row })), [
      { rowid: 5, id: 'five', note: "a'b; -- not a comment" },
      { rowid: 99, id: 'ninety-nine', note: null },
      { rowid: 700, id: 'wal-row', note: 'only in the WAL' },
    ])
    assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map((row) => ({ ...row })), [{ integrity_check: 'ok' }])
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").get().name, 'plain_ai')
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'delete')
    const payload = db.prepare('SELECT payload FROM plain WHERE value = ?').get('alpha').payload
    assert.deepEqual([...payload], [0, 255, 16])
  } finally {
    db.close()
  }
  for (const suffix of ['-wal', '-shm', '-journal']) assert.equal(existsSync(backupFile + suffix), false)
  const leftovers = (await readdir(join(ws, 'out'))).filter((name) => name.startsWith('.dsh-native-transfer-'))
  assert.deepEqual(leftovers, [])
})

test('SQLite import creates only a new intact database and refuses replacement or non-database input', async (t) => {
  const ws = await makeWorkspace(t)
  const writer = new DatabaseSync(join(ws, 'source.sqlite'))
  try {
    createSource(join(ws, 'source.sqlite'), writer)
    await exportDatabase({ kind: 'sqlite', workspacePath: ws, sourcePath: 'source.sqlite', outputPath: 'out/backup.sqlite' })
  } finally {
    writer.close()
  }
  const imported = await importDatabase({ kind: 'sqlite', workspacePath: ws, inputPath: 'out/backup.sqlite', outputPath: 'out/restored.sqlite' })
  assert.equal(imported.ok, true)
  assert.equal(imported.newTarget, true)
  assert.equal(imported.integrity, 'ok')
  const restored = new DatabaseSync(join(ws, 'out', 'restored.sqlite'), { readOnly: true })
  try {
    assert.equal(restored.prepare('SELECT count(*) AS n FROM implicit').get().n, 3)
    assert.equal(restored.prepare('SELECT rowid FROM implicit WHERE id = ?').get('wal-row').rowid, 700)
  } finally {
    restored.close()
  }
  await expectError(
    importDatabase({ kind: 'sqlite', workspacePath: ws, inputPath: 'out/backup.sqlite', outputPath: 'out/restored.sqlite', overwrite: true }),
    'NATIVE_TARGET_EXISTS',
  )
  await writeFile(join(ws, 'text.sql'), 'CREATE TABLE t(a);')
  await expectError(
    importDatabase({ kind: 'sqlite', workspacePath: ws, inputPath: 'text.sql', outputPath: 'out/not-a-database.sqlite' }),
    'NATIVE_INPUT_INVALID',
  )
  assert.equal(existsSync(join(ws, 'out', 'not-a-database.sqlite')), false)
  await expectError(
    exportDatabase({ kind: 'sqlite', workspacePath: ws, sourcePath: 'source.sqlite', outputPath: 'source.sqlite', overwrite: true }),
    'NATIVE_OUTPUT_CONFLICTS_SOURCE',
  )
})

test('SQLite path policy rejects absolute, parent, escaping and existing targets', async (t) => {
  const ws = await makeWorkspace(t)
  const writer = new DatabaseSync(join(ws, 'source.sqlite'))
  try { createSource(join(ws, 'source.sqlite'), writer) } finally { writer.close() }
  for (const outputPath of ['../escape.sqlite', 'out/../../escape.sqlite', '/absolute.sqlite', 'C:\\escape.sqlite', 'out\\..\\escape.sqlite', '.']) {
    const notRelative = outputPath.startsWith('/') || /^[A-Za-z]:/.test(outputPath)
    await expectError(
      exportDatabase({ kind: 'sqlite', workspacePath: ws, sourcePath: 'source.sqlite', outputPath }),
      notRelative ? 'NATIVE_PATH_NOT_RELATIVE' : 'NATIVE_PATH_INVALID',
    )
  }
  await writeFile(join(ws, 'out', 'existing.sqlite'), 'keep-me')
  await expectError(
    exportDatabase({ kind: 'sqlite', workspacePath: ws, sourcePath: 'source.sqlite', outputPath: 'out/existing.sqlite' }),
    'NATIVE_TARGET_EXISTS',
  )
  assert.equal(await readFile(join(ws, 'out', 'existing.sqlite'), 'utf8'), 'keep-me')
  const replaced = await exportDatabase({ kind: 'sqlite', workspacePath: ws, sourcePath: 'source.sqlite', outputPath: 'out/existing.sqlite', overwrite: true })
  assert.equal(replaced.ok, true)
  assert.equal((await readdir(join(ws, 'out'))).filter((name) => name.startsWith('.dsh-native-transfer-')).length, 0)
  await expectError(
    exportDatabase({ kind: 'sqlite', workspacePath: ws, sourcePath: 'missing.sqlite', outputPath: 'out/x.sqlite' }),
    'NATIVE_INPUT_NOT_FOUND',
  )
})

test('SQLite runSql handles comments, quotes, trigger CASE/END and reports counts in a worker', async (t) => {
  const ws = await makeWorkspace(t)
  const writer = new DatabaseSync(join(ws, 'source.sqlite'))
  try { createSource(join(ws, 'source.sqlite'), writer) } finally { writer.close() }
  await writeFile(join(ws, 'script.sql'), [
    '-- leading comment; not a statement',
    "INSERT INTO plain(value) VALUES ('a; b'), ('it''s -- fine');",
    'CREATE TABLE extra(id INTEGER PRIMARY KEY, v TEXT);',
    'CREATE TRIGGER extra_ai AFTER INSERT ON extra BEGIN INSERT INTO extra(v) VALUES (CASE WHEN NEW.v = \'case\' THEN \'x\' ELSE \'y\' END); END;',
    "INSERT INTO extra(v) VALUES ('case');",
    '/* block ; comment */ SELECT count(*) AS n FROM plain;',
    '',
  ].join('\n'))
  const result = await runSqlFile({ kind: 'sqlite', operation: 'runSql', workspacePath: ws, sourcePath: 'source.sqlite', inputPath: 'script.sql' })
  assert.equal(result.ok, true)
  assert.equal(result.tool, 'sqlite')
  assert.equal(result.statements, 5)
  assert.equal(result.executed, 5)
  assert.equal(result.mayHavePartialEffect, false)
  assert.ok(result.rowCount >= 1)
  const db = new DatabaseSync(join(ws, 'source.sqlite'), { readOnly: true })
  try {
    assert.deepEqual(db.prepare('SELECT value AS v FROM plain ORDER BY id').all().map((row) => row.v), ['alpha', 'βeta', 'a; b', "it's -- fine"])
    assert.deepEqual(db.prepare('SELECT v FROM extra ORDER BY id').all().map((row) => row.v), ['case', 'x'])
  } finally { db.close() }
})

test('SQLite script failures roll back implicit transactions and report partial effect truthfully', async (t) => {
  const ws = await makeWorkspace(t)
  const writer = new DatabaseSync(join(ws, 'source.sqlite'))
  try { createSource(join(ws, 'source.sqlite'), writer) } finally { writer.close() }
  await writeFile(join(ws, 'bad.sql'), "INSERT INTO audit(msg) VALUES ('rolled-back');\nINSERT INTO missing_table VALUES (1);\n")
  await expectError(
    runSqlFile({ kind: 'sqlite', workspacePath: ws, sourcePath: 'source.sqlite', inputPath: 'bad.sql' }),
    'NATIVE_SQLITE_FAILED',
    (error) => {
      assert.equal(error.details.executed, 1)
      assert.equal(error.details.failedStatement, 2)
      assert.equal(error.details.mayHavePartialEffect, false)
    },
  )
  let check = new DatabaseSync(join(ws, 'source.sqlite'), { readOnly: true })
  assert.equal(check.prepare("SELECT count(*) AS n FROM audit WHERE msg = 'rolled-back'").get().n, 0)
  check.close()

  await writeFile(join(ws, 'committed.sql'), "BEGIN;\nINSERT INTO audit(msg) VALUES ('kept');\nCOMMIT;\nINSERT INTO missing_table VALUES (1);\n")
  await expectError(
    runSqlFile({ kind: 'sqlite', workspacePath: ws, sourcePath: 'source.sqlite', inputPath: 'committed.sql' }),
    'NATIVE_SQLITE_FAILED',
    (error) => {
      assert.equal(error.details.executed, 3)
      assert.equal(error.details.mayHavePartialEffect, true)
    },
  )
  check = new DatabaseSync(join(ws, 'source.sqlite'), { readOnly: true })
  assert.equal(check.prepare("SELECT count(*) AS n FROM audit WHERE msg = 'kept'").get().n, 1)
  check.close()

  await writeFile(join(ws, 'open.sql'), 'BEGIN; INSERT INTO audit(msg) VALUES (\'uncommitted\');')
  await expectError(
    runSqlFile({ kind: 'sqlite', workspacePath: ws, sourcePath: 'source.sqlite', inputPath: 'open.sql' }),
    'NATIVE_SQLITE_UNCLOSED_TRANSACTION',
    (error) => assert.equal(error.details.mayHavePartialEffect, false),
  )
  check = new DatabaseSync(join(ws, 'source.sqlite'), { readOnly: true })
  assert.equal(check.prepare("SELECT count(*) AS n FROM audit WHERE msg = 'uncommitted'").get().n, 0)
  check.close()
})

test('SQLite scripts cannot attach external files, VACUUM INTO, load extensions or call file functions', async (t) => {
  const ws = await makeWorkspace(t)
  const writer = new DatabaseSync(join(ws, 'source.sqlite'))
  try { createSource(join(ws, 'source.sqlite'), writer) } finally { writer.close() }
  const scripts = {
    'attach.sql': "ATTACH DATABASE 'evil.sqlite' AS x;",
    'vacuum.sql': "VACUUM INTO 'evil-vacuum.sqlite';",
    'extension.sql': "SELECT load_extension('evil.dll');",
    'writefile.sql': "SELECT writefile('evil.txt', 'x');",
  }
  for (const [name, text] of Object.entries(scripts)) {
    await writeFile(join(ws, name), text)
    await expectError(
      runSqlFile({ kind: 'sqlite', workspacePath: ws, sourcePath: 'source.sqlite', inputPath: name }),
      'NATIVE_SQLITE_FAILED',
    )
  }
  for (const name of ['evil.sqlite', 'evil-vacuum.sqlite', 'evil.txt']) assert.equal(existsSync(join(ws, name)), false)
})

test('cancellation, job state and timeout terminate SQLite work cleanly', async (t) => {
  const ws = await makeWorkspace(t)
  const writer = new DatabaseSync(join(ws, 'source.sqlite'))
  try { createSource(join(ws, 'source.sqlite'), writer) } finally { writer.close() }
  await expectError(
    exportDatabase({ kind: 'sqlite', workspacePath: ws, sourcePath: 'source.sqlite', outputPath: 'out/cancelled.sqlite', signal: AbortSignal.abort() }),
    'NATIVE_TRANSFER_ABORTED',
  )
  assert.equal(existsSync(join(ws, 'out', 'cancelled.sqlite')), false)
  const job = createTransferJob({ kind: 'sqlite', operation: 'export', workspacePath: ws, sourcePath: 'source.sqlite', outputPath: 'out/from-job.sqlite' })
  const result = await job
  assert.equal(result.id, job.id)
  assert.equal(job.getState().status, 'success')
  assert.equal(job.getState().result.outputPath, 'out/from-job.sqlite')

  // Keep the worker busy long enough that the main-thread timer terminates it.
  await writeFile(join(ws, 'slow.sql'), 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 200000000) SELECT count(*) FROM c;\n')
  const started = Date.now()
  await expectError(
    runSqlFile({ kind: 'sqlite', workspacePath: ws, sourcePath: 'source.sqlite', inputPath: 'slow.sql', timeoutMs: 150 }),
    'NATIVE_TRANSFER_TIMEOUT',
    (error) => assert.equal(error.details.mayHavePartialEffect, true),
  )
  assert.ok(Date.now() - started < 10_000, 'the synchronous SQLite statement must not keep the caller waiting after timeout')
})

test('schema selection is explicitly rejected for whole-database native transfers', async (t) => {
  const ws = await makeWorkspace(t)
  const writer = new DatabaseSync(join(ws, 'source.sqlite'))
  try { createSource(join(ws, 'source.sqlite'), writer) } finally { writer.close() }
  await expectError(
    runSqlFile({ kind: 'sqlite', workspacePath: ws, sourcePath: 'source.sqlite', inputPath: 'missing.sql', schema: 'main' }),
    'NATIVE_SCHEMA_UNSUPPORTED',
  )
})
