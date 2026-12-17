import pg from 'pg'
import Cursor from 'pg-cursor'
import { checkSql } from './sql-policy.js'
import { resultFromArrays } from './result.js'

const { Client } = pg
const MAX_SCHEMAS = 50
const MAX_TABLES = 500
const MAX_COLUMNS = 5_000
const MAX_COLUMNS_PER_TABLE = 256

function quoteIdentifier(value) {
  return '"' + value.replaceAll('"', '""') + '"'
}

function sslConfig(mode) {
  if (mode === 'disable') return false
  return { rejectUnauthorized: true, minVersion: 'TLSv1.2' }
}

function clientFor(target, secrets) {
  const explicitPassword = typeof secrets?.password === 'string' ? secrets.password : ''
  return new Client({
    host: target.host,
    port: target.port,
    database: target.database,
    user: target.username,
    // pg treats an empty string password as "not supplied" and then consults
    // PGPASSWORD/pgpass. A password callback is used even when empty so this
    // connection only ever uses the credential explicitly held by this Host.
    password: async () => explicitPassword,
    ssl: sslConfig(target.sslMode),
    connectionTimeoutMillis: 5_000,
    application_name: 'dsh-db-workbench',
    keepAlive: false,
    options: '',
    client_encoding: 'UTF8',
  })
}

async function withReadOnlySession(target, secrets, timeoutMs, callback) {
  const client = clientFor(target, secrets)
  let connected = false
  let tx = false
  try {
    await client.connect()
    connected = true
    await client.query('BEGIN TRANSACTION READ ONLY')
    tx = true
    const serverBudget = Math.max(250, Math.min(60_000, Number(timeoutMs) || 9_000))
    await client.query(`SET LOCAL statement_timeout = ${Math.floor(serverBudget)}`)
    await client.query(`SET LOCAL lock_timeout = ${Math.min(2_000, Math.floor(serverBudget))}`)
    await client.query(`SET LOCAL idle_in_transaction_session_timeout = ${Math.max(1_000, Math.floor(serverBudget) + 1_000)}`)
    const state = await client.query('SHOW transaction_read_only')
    if (state.rows?.[0]?.transaction_read_only !== 'on') {
      throw Object.assign(new Error('PostgreSQL did not enter a read-only transaction.'), { code: 'READ_ONLY_REQUIRED' })
    }
    return await callback(client)
  } finally {
    if (connected) {
      if (tx) {
        try { await client.query('ROLLBACK') } catch {}
      }
      try { await client.end() } catch {}
    }
  }
}

async function readWithCursor(client, text, values, maxRows) {
  const cursor = client.query(new Cursor(text, values, { rowMode: 'array' }))
  try {
    const rows = await cursor.read(maxRows)
    return {
      columns: (cursor._result?.fields || []).map((field) => field.name),
      rows,
    }
  } finally {
    try { await cursor.close() } catch {}
  }
}

export async function runPostgres(operation) {
  const started = performance.now()
  const { kind, target, secrets, options = {} } = operation
  const elapsed = () => Math.round(performance.now() - started)
  const timeoutMs = options.timeoutMs

  if (kind === 'test') {
    return withReadOnlySession(target, secrets, timeoutMs, async (client) => {
      const version = await client.query('SELECT version() AS version')
      return {
        ok: true,
        serverVersion: String(version.rows[0]?.version || 'PostgreSQL').slice(0, 300),
        readOnly: true,
        durationMs: elapsed(),
      }
    })
  }

  if (kind === 'query') {
    checkSql('postgres', options.sql)
    return withReadOnlySession(target, secrets, timeoutMs, async (client) => {
      const { columns, rows } = await readWithCursor(client, options.sql, [], options.maxRows + 1)
      return resultFromArrays(columns, rows, {
        maxRows: options.maxRows,
        durationMs: elapsed(),
        extra: { source: 'query', maxRows: options.maxRows },
      })
    })
  }

  if (kind === 'table-data') {
    return withReadOnlySession(target, secrets, timeoutMs, async (client) => {
      const sql = `SELECT * FROM ${quoteIdentifier(options.schema)}.${quoteIdentifier(options.table)} LIMIT $1 OFFSET $2`
      const { columns, rows } = await readWithCursor(client, sql, [options.limit + 1, options.offset], options.limit + 1)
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
    return withReadOnlySession(target, secrets, timeoutMs, async (client) => {
      const version = await client.query('SELECT version() AS version')
      const schemaResult = await client.query(
        `SELECT n.nspname AS name
           FROM pg_catalog.pg_namespace n
          WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND n.nspname NOT LIKE 'pg_toast%'
            AND n.nspname NOT LIKE 'pg_temp_%'
            AND has_schema_privilege(n.oid, 'USAGE')
          ORDER BY n.nspname COLLATE "C" LIMIT 51`,
      )
      let truncated = schemaResult.rows.length > MAX_SCHEMAS
      const schemaRows = schemaResult.rows.slice(0, MAX_SCHEMAS)
      const schemas = new Map(schemaRows.map((row) => [row.name, { name: row.name, tables: [] }]))

      const tableResult = await client.query(
        `SELECT n.nspname AS schema, c.relname AS name,
                CASE WHEN c.relkind IN ('v', 'm') THEN 'view' ELSE 'table' END AS type
           FROM pg_catalog.pg_class c
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
            AND n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND n.nspname NOT LIKE 'pg_toast%'
            AND n.nspname NOT LIKE 'pg_temp_%'
            AND has_table_privilege(c.oid, 'SELECT')
          ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C" LIMIT 501`,
      )
      if (tableResult.rows.length > MAX_TABLES) truncated = true
      const tableMap = new Map()
      for (const row of tableResult.rows.slice(0, MAX_TABLES)) {
        const schema = schemas.get(row.schema)
        if (!schema) continue
        const table = { name: row.name, type: row.type, columns: [] }
        schema.tables.push(table)
        tableMap.set(`${row.schema}\0${row.name}`, table)
      }

      const columnResult = await client.query(
        `SELECT table_schema AS schema, table_name AS table, column_name AS name,
                data_type AS type, is_nullable AS nullable
           FROM information_schema.columns
          WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
            AND table_schema NOT LIKE 'pg_toast%'
            AND table_schema NOT LIKE 'pg_temp_%'
          ORDER BY table_schema COLLATE "C", table_name COLLATE "C", ordinal_position LIMIT 5001`,
      )
      if (columnResult.rows.length > MAX_COLUMNS) truncated = true
      for (const row of columnResult.rows.slice(0, MAX_COLUMNS)) {
        const table = tableMap.get(`${row.schema}\0${row.table}`)
        if (!table) continue
        if (table.columns.length >= MAX_COLUMNS_PER_TABLE) { truncated = true; continue }
        table.columns.push({ name: row.name, type: row.type || '', nullable: row.nullable === 'YES' })
      }

      return {
        kind: 'postgres',
        serverVersion: String(version.rows[0]?.version || 'PostgreSQL').slice(0, 300),
        database: target.database,
        schemas: [...schemas.values()],
        truncated,
        durationMs: elapsed(),
      }
    })
  }
  throw Object.assign(new Error('Unsupported PostgreSQL operation.'), { code: 'INVALID_OPERATION' })
}
