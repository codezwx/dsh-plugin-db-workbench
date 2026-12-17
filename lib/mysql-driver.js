import mysql from 'mysql2'
import { WorkbenchError } from './errors.js'
import { checkSql, commandFromSql } from './sql-policy.js'
import { resultFromArrays } from './result.js'
import {
  applyPreparedOperations,
  buildDeleteStatement,
  buildInsertStatement,
  buildMysqlEdit,
  buildSelectForUpdateStatement,
  buildUpdateStatement,
  normalizeMutateOperations,
  prepareMutationOperations,
  settleMutationFailure,
  unsupportedEdit,
} from './table-mutation.js'
import { buildTableQuery } from './table-query.js'

const MAX_DATABASES = 5_000
const MAX_OBJECTS = 2_000
const MAX_ROUTINES = 1_000
const MAX_COLUMNS = 512
const SYSTEM_SCHEMAS = new Set(['information_schema', 'mysql', 'performance_schema', 'sys'])
const SHOW_CREATE_KEYS = Object.freeze({
  table: 'create table',
  view: 'create view',
  function: 'create function',
  procedure: 'create procedure',
})

/**
 * Interpret a SHOW CREATE TABLE/VIEW/FUNCTION/PROCEDURE result. MySQL reports
 * an existing routine as a row with a NULL DDL column when the account lacks
 * permission to see its body (not the DEFINER and no SHOW_ROUTINE); that is a
 * permission error, not a missing object.
 */
export function mysqlShowCreateOutcome(row, objectType) {
  if (!row || typeof row !== 'object') return { status: 'missing' }
  const expectedKey = SHOW_CREATE_KEYS[objectType]
  if (!expectedKey) return { status: 'unsupported' }
  const key = Object.keys(row).find((entry) => entry.toLowerCase() === expectedKey)
  const definition = key === undefined ? undefined : row[key]
  if (typeof definition !== 'string' || definition.length === 0) return { status: 'forbidden' }
  return { status: 'ok', sql: definition }
}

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

/** Pure mapping for the selected-database information_schema.routines query. */
export function routineListingFromRows(rows) {
  const list = Array.isArray(rows) ? rows : []
  return {
    routines: list.slice(0, MAX_ROUTINES).map((row) => {
      const name = String(row.name)
      const type = String(row.routineType ?? '').toUpperCase() === 'PROCEDURE' ? 'procedure' : 'function'
      const returnType = row.returnType === null || row.returnType === undefined ? undefined : String(row.returnType)
      return {
        name,
        type,
        signature: name,
        identity: name,
        ...(type === 'function' && returnType ? { returnType } : {}),
      }
    }),
    routinesTruncated: list.length > MAX_ROUTINES,
  }
}

/** Pure mapping for the selected-database/table information_schema.columns query. */
export function columnMetadataFromRows(rows) {
  const list = Array.isArray(rows) ? rows : []
  return {
    columns: list.slice(0, MAX_COLUMNS).map((row) => {
      const extra = String(row.extra ?? row.EXTRA ?? '').toUpperCase()
      const expression = row.generationExpression ?? row.GENERATION_EXPRESSION
      // MySQL 8 / MariaDB mark generated columns with VIRTUAL/STORED/
      // PERSISTENT in EXTRA and expose their generation expression. A
      // non-empty expression alone also identifies a generated column.
      // DEFAULT_GENERATED is only a default expression, not a generated column.
      const generated = /\b(VIRTUAL|STORED|PERSISTENT)\b/.test(extra)
        || (typeof expression === 'string' && expression.length > 0)
      return {
        name: String(row.name),
        type: row.type === null || row.type === undefined ? '' : String(row.type),
        nullable: row.nullable === 'YES',
        primaryKey: row.columnKey === 'PRI',
        generated,
      }
    }),
    truncated: list.length > MAX_COLUMNS,
  }
}

function requireOptionString(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new WorkbenchError('INVALID_IDENTIFIER', `${label} is invalid.`, { status: 400 })
  }
  return value
}

function requireSelectedDatabase(target) {
  if (typeof target.database !== 'string' || target.database.length === 0) {
    throw new WorkbenchError('INVALID_IDENTIFIER', 'This operation requires a selected database.', { status: 400 })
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

const MYSQL_EDIT_COLUMNS_SQL = `SELECT c.TABLE_SCHEMA AS tableSchema,
       c.TABLE_NAME AS tableName,
       t.TABLE_TYPE AS tableType,
       t.ENGINE AS engine,
       c.COLUMN_NAME AS name,
       c.COLUMN_TYPE AS type,
       c.IS_NULLABLE AS nullable,
       c.COLUMN_KEY AS columnKey,
       c.EXTRA AS extra,
       c.GENERATION_EXPRESSION AS generationExpression,
       c.COLUMN_DEFAULT AS columnDefault,
       k.ORDINAL_POSITION AS pkOrd
  FROM information_schema.columns c
  LEFT JOIN information_schema.tables t
    ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
  LEFT JOIN information_schema.key_column_usage k
    ON k.TABLE_SCHEMA = c.TABLE_SCHEMA
   AND k.TABLE_NAME = c.TABLE_NAME
   AND k.COLUMN_NAME = c.COLUMN_NAME
   AND k.CONSTRAINT_NAME = 'PRIMARY'
 WHERE c.TABLE_SCHEMA = ? AND c.TABLE_NAME = ?
 ORDER BY c.ORDINAL_POSITION
 LIMIT 513`

async function fetchMysqlEditRows(connection, database, table) {
  const listing = await query(connection, MYSQL_EDIT_COLUMNS_SQL, [database, table])
  return Array.isArray(listing.rows) ? listing.rows : []
}

/** Prepared-statement execution; values are always bound, never interpolated. */
function executePrepared(connection, sql, values) {
  return new Promise((resolve, reject) => {
    try {
      connection.execute({ sql, rowsAsArray: true }, values, (error, rows) => {
        if (error) {
          reject(error)
          return
        }
        if (rows && !Array.isArray(rows) && typeof rows === 'object') {
          // A non-strict MySQL/MariaDB sql_mode can turn truncation, invalid
          // data or other data problems into warnings and still report a
          // successful DML header. Never commit a mutation whose DML produced
          // warnings: reject here so the caller rolls the whole transaction
          // back and reports EDIT_CONSTRAINT rather than a false success.
          const warnings = Number(rows.warningStatus ?? rows.warningCount ?? 0)
          if (Number.isFinite(warnings) && warnings > 0) {
            const warningError = new Error('The database reported warnings for a mutation statement.')
            warningError.code = 'MYSQL_WARNING_STATUS'
            warningError.warningStatus = warnings
            reject(warningError)
            return
          }
        }
        resolve(rows)
      })
    } catch (error) {
      reject(error)
    }
  })
}

async function executeMysqlMutation(connection, database, table, operations, elapsed) {
  const progress = { index: -1, op: null }
  let began = false
  let commitAttempted = false
  try {
    await query(connection, 'BEGIN')
    began = true
    const rows = await fetchMysqlEditRows(connection, database, table)
    if (rows.length === 0 || rows[0]?.tableName !== table || rows[0]?.tableSchema !== database) {
      throw new WorkbenchError('DB_OBJECT_NOT_FOUND', 'The requested table was not found.', { status: 404 })
    }
    const edit = buildMysqlEdit(rows)
    const prepared = prepareMutationOperations(edit, operations, 'mysql')
    const adapter = {
      async selectForUpdate(selectColumns, keyEntries) {
        const built = buildSelectForUpdateStatement('mysql', database, table, selectColumns, keyEntries)
        const selected = await executePrepared(connection, built.sql, built.params)
        if (!Array.isArray(selected)) throw new Error('Unexpected SELECT result shape.')
        return selected
      },
      async insert(op) {
        const built = buildInsertStatement('mysql', database, table, op.entries)
        const header = await executePrepared(connection, built.sql, built.params)
        return Number(header?.affectedRows)
      },
      async update(op) {
        const built = buildUpdateStatement('mysql', database, table, op.changes, op.keyEntries)
        const header = await executePrepared(connection, built.sql, built.params)
        return Number(header?.affectedRows)
      },
      async delete(op) {
        const built = buildDeleteStatement('mysql', database, table, op.keyEntries)
        const header = await executePrepared(connection, built.sql, built.params)
        return Number(header?.affectedRows)
      },
    }
    const applied = await applyPreparedOperations('mysql', prepared, adapter, progress)
    commitAttempted = true
    await query(connection, 'COMMIT')
    return { committed: true, applied, operationCount: prepared.length, durationMs: elapsed() }
  } catch (error) {
    if (!began) throw error
    return await settleMutationFailure(error, {
      rollback: () => query(connection, 'ROLLBACK'),
      commitAttempted,
      progress,
    })
  }
}

/** Statements that establish an explicit autocommit, bounded session. */
export function sessionSetupStatements(timeoutMs) {
  const serverBudget = Math.max(250, Math.min(60_000, Number(timeoutMs) || 9_000))
  return [
    // The server's global autocommit may be 0; force this session to commit
    // each single statement before the short-lived connection is destroyed.
    'SET SESSION autocommit = 1',
    `SET SESSION max_execution_time = ${Math.floor(serverBudget)}`,
  ]
}

/**
 * Short-lived callback connection with explicit autocommit. No read-only
 * session or transaction is opened: one statement runs per operation and
 * commits on its own. The worker's hard timeout remains the cancellation
 * boundary.
 */
async function withSession(target, secrets, timeoutMs, callback) {
  const connection = await connect(configFor(target, secrets))
  try {
    for (const statement of sessionSetupStatements(timeoutMs)) await query(connection, statement)
    return await callback(connection)
  } finally {
    try { connection.destroy() } catch {}
  }
}

/**
 * Execute one statement and drain the complete server response. Only the first
 * row-returning result set is retained (bounded to `retainLimit` rows); later
 * result sets are discarded but drained so CALL side effects and the final
 * ResultSetHeader are always reached. ResultSetHeader packets are collected as
 * metadata and never enter the row arrays. The connection is not destroyed
 * early because the statement can have pending side effects.
 */
function executeStatement(connection, sql, values, retainLimit) {
  return new Promise((resolve, reject) => {
    let settled = false
    let resultSetCount = 0
    let captureIndex = -1
    let columns = []
    const rows = []
    const headers = []

    const finish = (error) => {
      if (settled) return
      settled = true
      if (error) {
        reject(error)
        return
      }
      let affectedRows
      let warningCount
      let firstInsertId
      let nonzeroInsertId
      for (const header of headers) {
        if (header.affectedRows !== undefined && header.affectedRows !== null) {
          const count = typeof header.affectedRows === 'bigint' ? Number(header.affectedRows) : header.affectedRows
          if (typeof count === 'number' && Number.isFinite(count)) affectedRows = (affectedRows ?? 0) + count
        }
        const warnings = header.warningStatus ?? header.warningCount
        if (typeof warnings === 'number' && Number.isFinite(warnings)) warningCount = (warningCount ?? 0) + warnings
        if (header.insertId !== undefined && header.insertId !== null) {
          if (firstInsertId === undefined) firstInsertId = header.insertId
          if (nonzeroInsertId === undefined && String(header.insertId) !== '0') nonzeroInsertId = header.insertId
        }
      }
      resolve({
        columns,
        rows,
        hasResultSet: captureIndex !== -1,
        resultSetCount: Math.max(1, resultSetCount),
        affectedRows,
        warningCount,
        insertId: nonzeroInsertId ?? firstInsertId,
      })
    }

    let stream
    try {
      stream = connection.query({ sql, rowsAsArray: true }, values)
    } catch (error) {
      finish(error)
      return
    }
    stream.on('fields', (fields) => {
      resultSetCount++
      if (Array.isArray(fields) && fields.length > 0) {
        if (captureIndex === -1) {
          captureIndex = resultSetCount
          columns = fields.map((field) => field.name)
        }
      }
    })
    stream.on('result', (row) => {
      if (settled) return
      if (Array.isArray(row)) {
        if (captureIndex !== -1 && resultSetCount === captureIndex && rows.length < retainLimit) rows.push(row)
        return
      }
      // OK/ResultSetHeader packet (DML/DDL result, or final CALL packet).
      if (row && typeof row === 'object') headers.push(row)
    })
    stream.on('error', (error) => finish(error))
    stream.on('end', () => finish(null))
  })
}

/**
 * Enforce the selected-column whitelist against the real columns of the
 * target table/view. Exact catalog names are required (callers requesting a
 * different case or an unknown name receive INVALID_IDENTIFIER before the
 * controlled SELECT runs). Only invoked when a projection was supplied.
 */
async function assertSelectedColumns(connection, database, table, selected) {
  if (selected === undefined) return
  const listing = await query(
    connection,
    'SELECT COLUMN_NAME AS name FROM information_schema.columns WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION',
    [database, table],
  )
  const available = new Set((listing.rows ?? []).map((row) => String(row.name)))
  if (available.size === 0) {
    throw new WorkbenchError('DB_OBJECT_NOT_FOUND', 'The requested table or view was not found.', { status: 404 })
  }
  for (const name of selected) {
    if (!available.has(name)) {
      throw new WorkbenchError('INVALID_IDENTIFIER', `Unknown column "${name}" for table "${table}".`, { status: 400 })
    }
  }
}

export async function runMysql(operation) {
  const started = performance.now()
  const { kind, target, secrets, options = {} } = operation
  const elapsed = () => Math.round(performance.now() - started)
  const timeoutMs = options.timeoutMs

  if (kind === 'test') {
    return withSession(target, secrets, timeoutMs, async (connection) => {
      const version = await query(connection, 'SELECT VERSION() AS version')
      return {
        ok: true,
        serverVersion: `MySQL ${version.rows[0]?.version || ''}`.trim().slice(0, 300),
        durationMs: elapsed(),
      }
    })
  }

  if (kind === 'query') {
    checkSql('mysql', options.sql)
    const command = commandFromSql(options.sql)
    return withSession(target, secrets, timeoutMs, async (connection) => {
      const outcome = await executeStatement(connection, options.sql, undefined, options.maxRows + 1)
      const result = resultFromArrays(outcome.columns, outcome.rows, {
        maxRows: options.maxRows,
        durationMs: elapsed(),
        extra: {
          source: 'query',
          maxRows: options.maxRows,
          hasResultSet: outcome.hasResultSet,
          command,
          resultSetCount: outcome.resultSetCount,
        },
      })
      if (outcome.affectedRows !== undefined) result.affectedRows = outcome.affectedRows
      if (outcome.insertId !== undefined) result.insertId = outcome.insertId
      if (outcome.warningCount !== undefined) result.warningCount = outcome.warningCount
      return result
    })
  }

  if (kind === 'table-data') {
    const built = buildTableQuery('mysql', {
      schema: options.schema,
      table: options.table,
      limit: options.limit,
      offset: options.offset,
      where: options.where,
      orderBy: options.orderBy,
      columns: options.columns,
    })
    return withSession(target, secrets, timeoutMs, async (connection) => {
      await assertSelectedColumns(connection, options.schema, options.table, built.columns)
      const outcome = await executeStatement(connection, built.sql, built.params, options.limit + 1)
      const result = resultFromArrays(outcome.columns, outcome.rows, {
        maxRows: options.limit,
        durationMs: elapsed(),
        extra: { offset: options.offset, limit: options.limit, source: 'table', executedSql: built.sql },
      })
      result.hasMore = outcome.rows.length > options.limit || Boolean(result.byteTruncated)
      try {
        result.edit = buildMysqlEdit(await fetchMysqlEditRows(connection, options.schema, options.table))
      } catch {
        result.edit = unsupportedEdit('EDIT_METADATA_UNAVAILABLE', { engine: null })
      }
      return result
    })
  }

  if (kind === 'mutate-table') {
    const database = requireSelectedDatabase(target)
    const schema = requireOptionString(options.schema, 'schema')
    if (schema !== database) {
      throw new WorkbenchError('INVALID_IDENTIFIER', 'schema must match the selected database for MySQL.', { status: 400 })
    }
    const table = requireOptionString(options.table, 'table')
    const operations = normalizeMutateOperations(options.operations)
    return withSession(target, secrets, timeoutMs, async (connection) => (
      executeMysqlMutation(connection, database, table, operations, elapsed)
    ))
  }

  if (kind === 'databases') {
    return withSession(target, secrets, timeoutMs, async (connection) => {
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
    return withSession(target, secrets, timeoutMs, async (connection) => {
      const tableListing = await query(
        connection,
        'SELECT TABLE_NAME AS name, TABLE_TYPE AS tableType FROM information_schema.tables WHERE TABLE_SCHEMA = ? ORDER BY BINARY TABLE_NAME LIMIT 2001',
        [database],
      )
      const routineListing = await query(
        connection,
        `SELECT ROUTINE_NAME AS name, ROUTINE_TYPE AS routineType, DTD_IDENTIFIER AS returnType
           FROM information_schema.routines
          WHERE ROUTINE_SCHEMA = ?
            AND ROUTINE_TYPE IN ('FUNCTION', 'PROCEDURE')
          ORDER BY BINARY ROUTINE_NAME, BINARY ROUTINE_TYPE
          LIMIT 1001`,
        [database],
      )
      const objects = objectListingFromRows(tableListing.rows)
      const routines = routineListingFromRows(routineListing.rows)
      return {
        kind: 'mysql',
        database,
        schema: database,
        tables: objects.tables,
        routines: routines.routines,
        truncated: objects.truncated,
        routinesTruncated: routines.routinesTruncated,
        durationMs: elapsed(),
      }
    })
  }

  if (kind === 'columns') {
    const database = requireSelectedDatabase(target)
    const table = requireOptionString(options.table, 'table')
    return withSession(target, secrets, timeoutMs, async (connection) => {
      const listing = await query(
        connection,
        'SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_KEY AS columnKey, EXTRA AS extra, GENERATION_EXPRESSION AS generationExpression FROM information_schema.columns WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION LIMIT 513',
        [database, table],
      )
      const { columns, truncated } = columnMetadataFromRows(listing.rows)
      return { columns, truncated, durationMs: elapsed() }
    })
  }

  if (kind === 'definition') {
    const database = requireSelectedDatabase(target)
    const objectType = options.objectType
    const expectedKey = SHOW_CREATE_KEYS[objectType]
    if (!expectedKey) {
      throw new WorkbenchError('INVALID_OPERATION', `Definition for ${objectType} is not supported for MySQL connections.`, { status: 400 })
    }
    const name = requireOptionString(options.name, 'name')
    const qualified = `${quoteIdentifier(database)}.${quoteIdentifier(name)}`
    let statement
    if (objectType === 'table') statement = `SHOW CREATE TABLE ${qualified}`
    else if (objectType === 'view') statement = `SHOW CREATE VIEW ${qualified}`
    else if (objectType === 'function') statement = `SHOW CREATE FUNCTION ${qualified}`
    else statement = `SHOW CREATE PROCEDURE ${qualified}`
    return withSession(target, secrets, timeoutMs, async (connection) => {
      const response = await query(connection, statement)
      const row = Array.isArray(response.rows) ? response.rows[0] : undefined
      if (!row || typeof row !== 'object') {
        throw new WorkbenchError('DB_OBJECT_NOT_FOUND', 'The requested database object was not found.', { status: 404 })
      }
      const outcome = mysqlShowCreateOutcome(row, objectType)
      if (outcome.status === 'forbidden') {
        // MySQL returns the routine row with a NULL DDL field when it exists
        // but the account is neither its DEFINER nor a holder of SHOW_ROUTINE
        // (nor otherwise permitted to see its body). Do not misreport that as
        // a missing object; an absent row was already handled above.
        throw new WorkbenchError('DB_PERMISSION_DENIED', 'The database account does not have permission to view this object definition.', { status: 403 })
      }
      if (outcome.status !== 'ok') throw new WorkbenchError('DB_OBJECT_NOT_FOUND', 'The requested database object was not found.', { status: 404 })
      const definition = outcome.sql
      return {
        kind: 'mysql',
        database,
        schema: database,
        sql: definition,
        objectType,
        name,
        durationMs: elapsed(),
      }
    })
  }

  throw new WorkbenchError('INVALID_OPERATION', 'Unsupported MySQL operation.', { status: 400 })
}
