import { DatabaseSync, constants } from 'node:sqlite'
import { WorkbenchError } from './errors.js'
import { checkSql, commandFromSql } from './sql-policy.js'
import { resultFromArrays } from './result.js'
import { buildTableQuery } from './table-query.js'

const { SQLITE_OK, SQLITE_DENY, SQLITE_FUNCTION } = constants
const MAX_TABLES = 500
const MAX_COLUMNS_PER_TABLE = 256
const WRITE_COMMANDS = new Set(['INSERT', 'UPDATE', 'DELETE', 'REPLACE'])

function requireOptionString(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new WorkbenchError('INVALID_IDENTIFIER', `${label} is invalid.`, { status: 400 })
  }
  return value
}

function normalizeInteger(value) {
  if (typeof value === 'bigint') {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : value.toString()
  }
  return value
}

/**
 * Open the workspace SQLite file read-write with extension loading disabled
 * and an authorizer that keeps the database boundary local: ATTACH to a real
 * file, DETACH and explicit transaction/savepoint statements are denied,
 * extension loading is refused and all ordinary reads/writes/DDL/PRAGMA
 * statements (including trigger bodies) are allowed. The internal empty-name
 * ATTACH used by plain VACUUM for its temporary rebuild is permitted; user
 * ATTACH statements are also refused by the lexical shape check.
 */
function openProtected(file) {
  const db = new DatabaseSync(file, {
    readOnly: false,
    allowExtension: false,
    enableForeignKeyConstraints: true,
  })
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA trusted_schema = OFF;')
  db.setAuthorizer((action, first, second) => {
    if (action === constants.SQLITE_ATTACH) return first === '' ? SQLITE_OK : SQLITE_DENY
    if (action === constants.SQLITE_DETACH) return SQLITE_DENY
    // SQLite itself opens an internal transaction for plain VACUUM (and
    // similar rebuilds); explicit transaction control is refused by the
    // lexical shape check before any statement reaches this authorizer.
    if (action === constants.SQLITE_TRANSACTION) return SQLITE_OK
    if (action === constants.SQLITE_SAVEPOINT) return SQLITE_OK
    if (action === SQLITE_FUNCTION) {
      const name = typeof second === 'string' ? second.toLowerCase() : ''
      if (name === 'load_extension' || name === 'readfile' || name === 'writefile' || name === 'edit' || name === 'fts3_tokenizer') {
        return SQLITE_DENY
      }
      return SQLITE_OK
    }
    return SQLITE_OK
  })
  return db
}

function assertNoTrailingSql(input, consumed) {
  if (typeof consumed !== 'string' || consumed.length > input.length || !input.startsWith(consumed)) return
  const tail = input.slice(consumed.length)
  let i = 0
  while (i < tail.length) {
    const ch = tail[i]
    if (/\s/.test(ch)) { i++; continue }
    if (ch === '-' && tail[i + 1] === '-') {
      const end = tail.indexOf('\n', i + 2)
      i = end === -1 ? tail.length : end + 1
      continue
    }
    if (ch === '/' && tail[i + 1] === '*') {
      const end = tail.indexOf('*/', i + 2)
      if (end === -1) break
      i = end + 2
      continue
    }
    break
  }
  if (i < tail.length) {
    throw new WorkbenchError('SQL_MULTIPLE_STATEMENTS', 'Only one SQL statement is allowed.', { status: 400 })
  }
}

function readChangeStats(db) {
  const stmt = db.prepare('SELECT changes() AS changes, last_insert_rowid() AS lastInsertRowid')
  if (typeof stmt.setReadBigInts === 'function') stmt.setReadBigInts(true)
  const row = stmt.get()
  return {
    changes: normalizeInteger(row?.changes),
    lastInsertRowid: normalizeInteger(row?.lastInsertRowid),
  }
}

/**
 * Execute one prepared statement to completion. Rows are retained only up to
 * `retainLimit`, but the iterator is always drained: DML `RETURNING` executes
 * incrementally, so its final changes/last_insert_rowid values and later side
 * effects only exist once the iterator reports done. No write is retried.
 */
function executePrepared(db, sql, params, retainLimit, { collectChanges = false, userSql = undefined } = {}) {
  const stmt = db.prepare(sql)
  if (userSql !== undefined) assertNoTrailingSql(userSql, stmt.sourceSQL)
  if (typeof stmt.setReturnArrays !== 'function') throw new Error('This Node runtime cannot return duplicate SQLite columns as arrays.')
  stmt.setReturnArrays(true)
  if (typeof stmt.setReadBigInts === 'function') stmt.setReadBigInts(true)
  let columnInfo
  try { columnInfo = stmt.columns() } catch { columnInfo = [] }
  const columns = Array.isArray(columnInfo) ? columnInfo.map((column) => column.name) : []

  if (columns.length > 0) {
    const rows = []
    for (const row of stmt.iterate(...params)) {
      if (rows.length < retainLimit) rows.push(Array.isArray(row) ? row : columns.map((name) => row[name]))
    }
    const stats = collectChanges ? readChangeStats(db) : null
    return { columns, rows, hasResultSet: true, ...(stats ?? {}) }
  }

  const info = stmt.run(...params)
  return {
    columns: [],
    rows: [],
    hasResultSet: false,
    changes: normalizeInteger(info?.changes),
    lastInsertRowid: normalizeInteger(info?.lastInsertRowid),
  }
}

function sqliteVersion(db) {
  const row = db.prepare('SELECT sqlite_version() AS version').get()
  return `SQLite ${row.version}`
}

/**
 * Enforce the selected-column whitelist against the real columns of the
 * target table/view before any user-controlled projection reaches SQL.
 * SQLite table names are matched like SQLite itself (ASCII case-insensitive
 * schema lookup, exact stored column names in the projection).
 */
function assertSelectedColumns(db, table, selected) {
  if (selected === undefined) return
  const entry = db.prepare(
    "SELECT name FROM main.sqlite_schema WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE LIMIT 1",
  ).get(table)
  if (!entry) {
    throw new WorkbenchError('DB_OBJECT_NOT_FOUND', 'The requested table or view was not found.', { status: 404 })
  }
  const listing = db.prepare('SELECT name FROM pragma_table_xinfo(?) ORDER BY cid').all(entry.name)
  const available = new Set(listing.map((row) => String(row.name)))
  for (const name of selected) {
    if (!available.has(name)) {
      throw new WorkbenchError('INVALID_IDENTIFIER', `Unknown column "${name}" for table "${table}".`, { status: 400 })
    }
  }
}

export async function runSqlite(operation) {
  const started = performance.now()
  const { kind, target, options = {} } = operation
  const elapsed = () => Math.round(performance.now() - started)
  const db = openProtected(target.file)
  try {
    if (kind === 'test') {
      db.prepare('SELECT 1').get()
      return { ok: true, serverVersion: sqliteVersion(db), durationMs: elapsed() }
    }
    if (kind === 'catalog') {
      const tables = []
      let truncated = false
      const listing = db.prepare(
        "SELECT name, type FROM main.sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 501",
      ).all()
      if (listing.length > MAX_TABLES) truncated = true
      for (const entry of listing.slice(0, MAX_TABLES)) {
        const columns = db.prepare(
          'SELECT name, type, "notnull" AS "notNull", pk, hidden FROM pragma_table_xinfo(?) ORDER BY cid LIMIT 257',
        ).all(entry.name)
        if (columns.length > MAX_COLUMNS_PER_TABLE) truncated = true
        tables.push({
          name: entry.name,
          type: entry.type === 'view' ? 'view' : 'table',
          columns: columns.slice(0, MAX_COLUMNS_PER_TABLE).map((column) => ({
            name: column.name,
            type: column.type || '',
            nullable: Number(column.notNull) === 0,
            primaryKey: Number(column.pk) > 0,
            generated: Number(column.hidden) === 2 || Number(column.hidden) === 3,
          })),
        })
      }
      return {
        kind: 'sqlite',
        serverVersion: sqliteVersion(db),
        database: 'main',
        schemas: [{ name: 'main', tables, routines: [] }],
        truncated,
        durationMs: elapsed(),
      }
    }
    if (kind === 'table-data') {
      if (options.schema !== 'main') throw new WorkbenchError('INVALID_IDENTIFIER', 'Only the main schema is available for SQLite.', { status: 400 })
      const limit = options.limit
      const offset = options.offset
      const built = buildTableQuery('sqlite', {
        schema: 'main',
        table: options.table,
        limit,
        offset,
        where: options.where,
        orderBy: options.orderBy,
        columns: options.columns,
      })
      assertSelectedColumns(db, options.table, built.columns)
      const outcome = executePrepared(db, built.sql, built.params, limit + 1)
      const result = resultFromArrays(outcome.columns, outcome.rows, {
        maxRows: limit,
        durationMs: elapsed(),
        extra: { offset, limit, source: 'table', executedSql: built.sql },
      })
      // Even when the raw fetch was shorter than limit, dropping a row to fit
      // the byte budget means there is more undelivered data for the next page.
      result.hasMore = outcome.rows.length > limit || Boolean(result.byteTruncated)
      return result
    }
    if (kind === 'query') {
      checkSql('sqlite', options.sql)
      const command = commandFromSql(options.sql)
      const isWrite = WRITE_COMMANDS.has(command)
      const outcome = executePrepared(db, options.sql, [], options.maxRows + 1, {
        collectChanges: isWrite,
        userSql: options.sql,
      })
      const result = resultFromArrays(outcome.columns, outcome.rows, {
        maxRows: options.maxRows,
        durationMs: elapsed(),
        extra: {
          source: 'query',
          maxRows: options.maxRows,
          hasResultSet: outcome.hasResultSet,
          command,
          resultSetCount: 1,
        },
      })
      if (outcome.hasResultSet) {
        if (isWrite) result.affectedRows = outcome.changes
      } else if (outcome.changes !== undefined) {
        result.affectedRows = outcome.changes
      }
      if ((command === 'INSERT' || command === 'REPLACE') && outcome.lastInsertRowid !== undefined) {
        result.insertId = outcome.lastInsertRowid
      }
      return result
    }
    if (kind === 'definition') {
      const objectType = options.objectType
      if (!['table', 'view', 'trigger', 'index'].includes(objectType)) {
        throw new WorkbenchError('INVALID_OPERATION', `Definition for ${objectType} is not supported for SQLite connections.`, { status: 400 })
      }
      const name = requireOptionString(options.name, 'name')
      const row = db.prepare(
        'SELECT sql FROM main.sqlite_master WHERE type = ? AND name = ? COLLATE NOCASE AND sql IS NOT NULL LIMIT 1',
      ).get(objectType, name)
      if (!row || typeof row.sql !== 'string') {
        throw new WorkbenchError('DB_OBJECT_NOT_FOUND', 'The requested database object was not found.', { status: 404 })
      }
      return {
        kind: 'sqlite',
        database: 'main',
        schema: 'main',
        sql: row.sql,
        objectType,
        name,
        durationMs: elapsed(),
      }
    }
    throw new WorkbenchError('INVALID_OPERATION', 'Unsupported SQLite operation.', { status: 400 })
  } finally {
    db.close()
  }
}
