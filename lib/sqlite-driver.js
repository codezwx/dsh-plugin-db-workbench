import { DatabaseSync, constants } from 'node:sqlite'
import { checkSql, SQLITE_ALLOWED_FUNCTIONS } from './sql-policy.js'
import { resultFromArrays } from './result.js'

const { SQLITE_OK, SQLITE_DENY, SQLITE_SELECT, SQLITE_READ, SQLITE_FUNCTION, SQLITE_RECURSIVE } = constants
const MAX_TABLES = 500
const MAX_COLUMNS_PER_TABLE = 256

function quoteIdentifier(value) {
  return '"' + value.replaceAll('"', '""') + '"'
}

/**
 * Open the database file with SQLite's read-only flag and install an authorizer
 * before any query is prepared. Only SELECT/READ on main/allowlisted functions
 * are permitted; writes, ATTACH/DETACH, transactions, PRAGMA and extensions are
 * denied by SQLite itself, independently of the lexical pre-check.
 */
function openProtected(file, { metadata = false } = {}) {
  const db = new DatabaseSync(file, {
    readOnly: true,
    allowExtension: false,
    enableForeignKeyConstraints: false,
  })
  // Connection-local safety settings only; neither writes the database file.
  db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF;')
  db.setAuthorizer((action, first, second, third) => {
    if (action === SQLITE_SELECT || action === SQLITE_RECURSIVE) return SQLITE_OK
    // Ordinary column reads report their schema in arg3 ("main"). COUNT(*) on
    // a table or query-local CTE performs a columnless read (second === '',
    // third === null); allow only that shape, never a concrete column from a
    // non-main database or a named column lacking a main schema.
    if (action === SQLITE_READ) {
      if (third === 'main') return SQLITE_OK
      if (second === '' && third === null) return SQLITE_OK
      return SQLITE_DENY
    }
    if (action === SQLITE_FUNCTION) {
      const name = typeof second === 'string' ? second.toLowerCase() : ''
      return SQLITE_ALLOWED_FUNCTIONS.has(name) || (metadata && name === 'pragma_table_xinfo')
        ? SQLITE_OK
        : SQLITE_DENY
    }
    // SQLite reports table-valued pragmas as SQLITE_PRAGMA during stepping.
    // Only the dedicated Host metadata connection may run the one read-only
    // introspection pragma; every user query/table-data connection denies it.
    if (
      metadata
      && typeof constants.SQLITE_PRAGMA === 'number'
      && action === constants.SQLITE_PRAGMA
      && first === 'table_xinfo'
      && (second === null || typeof second === 'string')
    ) return SQLITE_OK
    return SQLITE_DENY
  })
  return db
}

function readRows(db, sql, params, maxRows) {
  const stmt = db.prepare(sql)
  if (typeof stmt.setReturnArrays === 'function') stmt.setReturnArrays(true)
  else throw new Error('This Node runtime cannot return duplicate SQLite columns as arrays.')
  // Without this, node:sqlite throws ERR_OUT_OF_RANGE for integers such as
  // 9007199254740993. normalizeCell converts safe values back to numbers.
  stmt.setReadBigInts(true)
  const columns = stmt.columns().map((column) => column.name)
  const rows = []
  for (const row of stmt.iterate(...params)) {
    if (rows.length >= maxRows) break
    rows.push(Array.isArray(row) ? row : columns.map((name) => row[name]))
  }
  return { columns, rows }
}

function sqliteVersion(db) {
  const row = db.prepare('SELECT sqlite_version() AS version').get()
  return `SQLite ${row.version}`
}

export async function runSqlite(operation) {
  const started = performance.now()
  const { kind, target, options = {} } = operation
  const elapsed = () => Math.round(performance.now() - started)
  const db = openProtected(target.file, { metadata: kind === 'catalog' })
  try {
    if (kind === 'test') {
      db.prepare('SELECT 1').get()
      return { ok: true, serverVersion: sqliteVersion(db), readOnly: true, durationMs: elapsed() }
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
          })),
        })
      }
      return {
        kind: 'sqlite',
        serverVersion: sqliteVersion(db),
        database: 'main',
        schemas: [{ name: 'main', tables }],
        truncated,
        durationMs: elapsed(),
      }
    }
    if (kind === 'table-data') {
      if (options.schema !== 'main') throw Object.assign(new Error('Only the main schema is available for SQLite.'), { code: 'INVALID_IDENTIFIER' })
      const limit = options.limit
      const offset = options.offset
      const sql = `SELECT * FROM "main".${quoteIdentifier(options.table)} LIMIT ? OFFSET ?`
      const { columns, rows } = readRows(db, sql, [limit + 1, offset], limit + 1)
      const result = resultFromArrays(columns, rows, {
        maxRows: limit,
        durationMs: elapsed(),
        extra: { offset, limit, source: 'table' },
      })
      // Even when the raw fetch was shorter than limit, dropping a row to fit
      // the byte budget means there is more undelivered data for the next page.
      result.hasMore = rows.length > limit || Boolean(result.byteTruncated)
      return result
    }
    if (kind === 'query') {
      checkSql('sqlite', options.sql)
      const maxRows = options.maxRows
      const { columns, rows } = readRows(db, options.sql, [], maxRows + 1)
      return resultFromArrays(columns, rows, {
        maxRows,
        durationMs: elapsed(),
        extra: { source: 'query', maxRows },
      })
    }
    throw Object.assign(new Error('Unsupported SQLite operation.'), { code: 'INVALID_OPERATION' })
  } finally {
    db.close()
  }
}
