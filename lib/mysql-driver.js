import mysql from 'mysql2'
import { checkSql } from './sql-policy.js'
import { resultFromArrays } from './result.js'

const MAX_SCHEMAS = 50
const MAX_TABLES = 500
const MAX_COLUMNS = 5_000
const MAX_COLUMNS_PER_TABLE = 256
const SYSTEM_SCHEMAS = ['information_schema', 'mysql', 'performance_schema', 'sys']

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

function configFor(target, secrets) {
  return {
    host: target.host,
    port: target.port,
    database: target.database,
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

  if (kind === 'catalog') {
    return withReadOnlySession(target, secrets, timeoutMs, async (connection) => {
      const version = await query(connection, 'SELECT VERSION() AS version')
      const systemList = SYSTEM_SCHEMAS.map((name) => `'${name}'`).join(', ')
      const schemaResult = await query(
        connection,
        `SELECT SCHEMA_NAME AS name FROM information_schema.schemata
          WHERE SCHEMA_NAME NOT IN (${systemList})
          ORDER BY BINARY SCHEMA_NAME LIMIT 51`,
      )
      let truncated = schemaResult.rows.length > MAX_SCHEMAS
      const schemas = new Map(schemaResult.rows.slice(0, MAX_SCHEMAS).map((row) => [row.name, { name: row.name, tables: [] }]))

      const tableResult = await query(
        connection,
        `SELECT TABLE_SCHEMA AS db, TABLE_NAME AS name, TABLE_TYPE AS tableType
           FROM information_schema.tables
          WHERE TABLE_SCHEMA NOT IN (${systemList})
          ORDER BY BINARY TABLE_SCHEMA, BINARY TABLE_NAME LIMIT 501`,
      )
      if (tableResult.rows.length > MAX_TABLES) truncated = true
      const tableMap = new Map()
      for (const row of tableResult.rows.slice(0, MAX_TABLES)) {
        const schema = schemas.get(row.db)
        if (!schema) continue
        const table = { name: row.name, type: row.tableType === 'VIEW' ? 'view' : 'table', columns: [] }
        schema.tables.push(table)
        tableMap.set(`${row.db}\0${row.name}`, table)
      }

      const columnResult = await query(
        connection,
        `SELECT TABLE_SCHEMA AS db, TABLE_NAME AS tableName, COLUMN_NAME AS name,
                COLUMN_TYPE AS dataType, IS_NULLABLE AS nullable, COLUMN_KEY AS columnKey
           FROM information_schema.columns
          WHERE TABLE_SCHEMA NOT IN (${systemList})
          ORDER BY BINARY TABLE_SCHEMA, BINARY TABLE_NAME, ORDINAL_POSITION LIMIT 5001`,
      )
      if (columnResult.rows.length > MAX_COLUMNS) truncated = true
      for (const row of columnResult.rows.slice(0, MAX_COLUMNS)) {
        const table = tableMap.get(`${row.db}\0${row.tableName}`)
        if (!table) continue
        if (table.columns.length >= MAX_COLUMNS_PER_TABLE) { truncated = true; continue }
        table.columns.push({
          name: row.name,
          type: row.dataType || '',
          nullable: row.nullable === 'YES',
          primaryKey: row.columnKey === 'PRI',
        })
      }

      return {
        kind: 'mysql',
        serverVersion: `MySQL ${version.rows[0]?.version || ''}`.trim().slice(0, 300),
        database: target.database,
        schemas: [...schemas.values()],
        truncated,
        durationMs: elapsed(),
      }
    })
  }
  throw Object.assign(new Error('Unsupported MySQL operation.'), { code: 'INVALID_OPERATION' })
}
