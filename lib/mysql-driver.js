import mysql from 'mysql2'
import { checkSql } from './sql-policy.js'
import { resultFromArrays } from './result.js'

const MAX_DATABASES = 5_000
const MAX_OBJECTS = 2_000
const MAX_COLUMNS = 512
const SYSTEM_SCHEMAS = new Set(['information_schema', 'mysql', 'performance_schema', 'sys'])

function quoteIdentifier(value) {
  return '`' + value.replaceAll('`', '``') + '`'
}

function sslConfig(mode) {
  if (mode === 'disable') return undefined
  return {
    minVersion: 'TLSv1.2',
    rejectUnauthorized: true,
    verifyIdentity: true,
  }
}

export function configFor(target, secrets) {
  const config = {
    host: target.host,
    port: target.port,
    user: target.username,
    // Explicit even when empty: never read MYSQL_PWD or another ambient profile.
    password: typeof secrets?.password === 'string' ? secrets.password : '',
    ssl: sslConfig(target.sslMode),
    multipleStatements: false,
    connectTimeout: 5_000,
    charset: 'utf8mb4',
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    decimalNumbers: false,
    // Every operation uses its own short-lived connection; keepalive is off.
    // Keep mysql2's secure default of not requesting untrusted SHA2 server keys.
    enableKeepAlive: false,
  }
  // A default database is optional. Omit the key entirely when none was
  // selected so MySQL connects without a default schema instead of inventing
  // one or passing `undefined` into the driver config.
  if (target.database !== undefined && target.database !== null) config.database = target.database
  return config
}

function compareBinary(left, right) {
  return Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'))
}

/** Pure mapping for `SHOW DATABASES` rows (used by runMysql and unit tests). */
export function databaseNamesFromShow(rows) {
  const names = (Array.isArray(rows) ? rows : [])
    .map((row) => row?.Database ?? row?.database ?? (typeof row === 'string' ? row : undefined))
    .filter((name) => typeof name === 'string' && name.length > 0 && !SYSTEM_SCHEMAS.has(name.toLowerCase()))
    .sort(compareBinary)
  return { databases: names.slice(0, MAX_DATABASES), truncated: names.length > MAX_DATABASES }
}

/** Pure mapping for the selected-database information_schema.tables query. */
export function objectListingFromRows(rows) {
  const list = Array.isArray(rows) ? rows : []
  return {
    tables: list.slice(0, MAX_OBJECTS).map((row) => ({
      name: String(row.name),
      type: String(row.tableType ?? '').toUpperCase().includes('VIEW') ? 'view' : 'table',
    })),
    truncated: list.length > MAX_OBJECTS,
  }
}

/** Pure mapping for the selected-database/table information_schema.columns query. */
export function columnMetadataFromRows(rows) {
  const list = Array.isArray(rows) ? rows : []
  return {
    columns: list.slice(0, MAX_COLUMNS).map((row) => ({
      name: String(row.name),
      type: row.type === null || row.type === undefined ? '' : String(row.type),
      nullable: row.nullable === 'YES',
      primaryKey: row.columnKey === 'PRI',
    })),
    truncated: list.length > MAX_COLUMNS,
  }
}

function requireSelectedDatabase(target) {
  if (typeof target.database !== 'string' || target.database.length === 0) {
    throw Object.assign(new Error('This operation requires a selected database.'), { code: 'INVALID_IDENTIFIER' })
  }
  return target.database
}

function connect(config) {
  return new Promise((resolve, reject) => {
    let connection
    try {
      connection = mysql.createConnection(config)
    } catch (error) {
      reject(error)
      return
    }
    connection.on('error', () => {})
    connection.connect((error) => {
      if (error) {
        try { connection.destroy() } catch {}
        reject(error)
      } else {
        resolve(connection)
      }
    })
  })
}

function query(connection, sql, values = undefined) {
  return new Promise((resolve, reject) => {
    connection.query(sql, values, (error, rows, fields) => {
      if (error) reject(error)
      else resolve({ rows, fields })
    })
  })
}

/**
 * Read at most `limit` rows. Once one additional row proves the result is
 * larger, intentionally destroy the dedicated connection so the server stops
 * streaming instead of materializing an unbounded result in this process.
 */
function readLimitedRows(connection, sql, values, limit) {
  return new Promise((resolve, reject) => {
    let settled = false
    let columns = []
    const rows = []
    let stream
    const finish = (error) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve({ columns, rows })
    }
    try {
      stream = connection.query({ sql, rowsAsArray: true }, values)
    } catch (error) {
      finish(error)
      return
    }
    stream.on('fields', (fields) => {
      columns = (fields || []).map((field) => field.name)
    })
    stream.on('result', (row) => {
      if (settled) return
      if (rows.length < limit) {
        rows.push(row)
        return
      }
      // One extra row has arrived. Abort this connection's remaining transfer.
      try { connection.destroy() } catch {}
      finish()
    })
    stream.on('error', (error) => {
      finish(error)
    })
    stream.on('end', () => finish())
  })
}

async function withReadOnlySession(target, secrets, timeoutMs, callback) {
  const connection = await connect(configFor(target, secrets))
  let tx = false
  try {
    const serverBudget = Math.max(250, Math.min(60_000, Number(timeoutMs) || 9_000))
    await query(connection, `SET SESSION max_execution_time = ${Math.floor(serverBudget)}`)
    // MySQL 8 keeps @@transaction_read_only at 0 after only START TRANSACTION
    // READ ONLY; set the session default first, then start the read-only tx.
    await query(connection, 'SET SESSION TRANSACTION READ ONLY')
    await query(connection, 'START TRANSACTION READ ONLY')
    tx = true
    const state = await query(connection, 'SELECT @@transaction_read_only AS ro')
    if (Number(state.rows?.[0]?.ro) !== 1) {
      throw Object.assign(new Error('MySQL did not enter a read-only transaction.'), { code: 'READ_ONLY_REQUIRED' })
    }
    return await callback(connection)
  } finally {
    if (tx) {
      try { await query(connection, 'ROLLBACK') } catch {}
    }
    try { connection.destroy() } catch {}
  }
}

export async function runMysql(operation) {
  const started = performance.now()
  const { kind, target, secrets, options = {} } = operation
  const elapsed = () => Math.round(performance.now() - started)
  const timeoutMs = options.timeoutMs

  if (kind === 'test') {
    return withReadOnlySession(target, secrets, timeoutMs, async (connection) => {
      const version = await query(connection, 'SELECT VERSION() AS version')
      return {
        ok: true,
        serverVersion: `MySQL ${version.rows[0]?.version || ''}`.trim().slice(0, 300),
        readOnly: true,
        durationMs: elapsed(),
      }
    })
  }

  if (kind === 'query') {
    checkSql('mysql', options.sql)
    return withReadOnlySession(target, secrets, timeoutMs, async (connection) => {
      const { columns, rows } = await readLimitedRows(connection, options.sql, undefined, options.maxRows + 1)
      return resultFromArrays(columns, rows, {
        maxRows: options.maxRows,
        durationMs: elapsed(),
        extra: { source: 'query', maxRows: options.maxRows },
      })
    })
  }

  if (kind === 'table-data') {
    return withReadOnlySession(target, secrets, timeoutMs, async (connection) => {
      const sql = `SELECT * FROM ${quoteIdentifier(options.schema)}.${quoteIdentifier(options.table)} LIMIT ? OFFSET ?`
      const { columns, rows } = await readLimitedRows(connection, sql, [options.limit + 1, options.offset], options.limit + 1)
      const result = resultFromArrays(columns, rows, {
        maxRows: options.limit,
        durationMs: elapsed(),
        extra: { offset: options.offset, limit: options.limit, source: 'table' },
      })
      result.hasMore = rows.length > options.limit || Boolean(result.byteTruncated)
      return result
    })
  }

  if (kind === 'databases') {
    return withReadOnlySession(target, secrets, timeoutMs, async (connection) => {
      const version = await query(connection, 'SELECT VERSION() AS version')
      const listing = await query(connection, 'SHOW DATABASES')
      const { databases, truncated } = databaseNamesFromShow(listing.rows)
      return {
        kind: 'mysql',
        serverVersion: `MySQL ${version.rows[0]?.version || ''}`.trim().slice(0, 300),
        ...(target.database === undefined ? {} : { database: target.database }),
        databases,
        truncated,
        durationMs: elapsed(),
      }
    })
  }

  if (kind === 'objects') {
    const database = requireSelectedDatabase(target)
    return withReadOnlySession(target, secrets, timeoutMs, async (connection) => {
      const listing = await query(
        connection,
        'SELECT TABLE_NAME AS name, TABLE_TYPE AS tableType FROM information_schema.tables WHERE TABLE_SCHEMA = ? ORDER BY BINARY TABLE_NAME LIMIT 2001',
        [database],
      )
      const { tables, truncated } = objectListingFromRows(listing.rows)
      return { schema: database, tables, truncated, durationMs: elapsed() }
    })
  }

  if (kind === 'columns') {
    const database = requireSelectedDatabase(target)
    const table = options.table
    if (typeof table !== 'string' || table.length === 0) {
      throw Object.assign(new Error('table is invalid.'), { code: 'INVALID_IDENTIFIER' })
    }
    return withReadOnlySession(target, secrets, timeoutMs, async (connection) => {
      const listing = await query(
        connection,
        'SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_KEY AS columnKey FROM information_schema.columns WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION LIMIT 513',
        [database, table],
      )
      const { columns, truncated } = columnMetadataFromRows(listing.rows)
      return { columns, truncated, durationMs: elapsed() }
    })
  }
  throw Object.assign(new Error('Unsupported MySQL operation.'), { code: 'INVALID_OPERATION' })
}
