import pg from 'pg'
import Cursor from 'pg-cursor'
import { checkSql } from './sql-policy.js'
import { resultFromArrays } from './result.js'

const { Client } = pg
const MAX_DATABASES = 5_000
const MAX_SCHEMAS = 500
const MAX_OBJECTS = 2_000
const MAX_COLUMNS = 512

function quoteIdentifier(value) {
  return '"' + value.replaceAll('"', '""') + '"'
}

/**
 * Build the transaction-local search_path statement for a validated schema
 * name. The identifier is double-quoted with embedded quotes doubled; it is
 * never interpolated raw, so quotes/spaces/semicolons in a schema name stay
 * inside one identifier.
 */
export function searchPathStatement(schema) {
  return `SET LOCAL search_path TO ${quoteIdentifier(requireOptionString(schema, 'schema'))}`
}

function sslConfig(mode) {
  if (mode === 'disable') return false
  return { rejectUnauthorized: true, minVersion: 'TLSv1.2' }
}

export function clientFor(target, secrets) {
  const explicitPassword = typeof secrets?.password === 'string' ? secrets.password : ''
  return new Client({
    host: target.host,
    port: target.port,
    // The guide/maintenance database defaults to the always-present "postgres"
    // database when a target carries no database. Every per-operation database
    // selection otherwise overrides this on a fresh short-lived client.
    database: typeof target.database === 'string' && target.database.length > 0 ? target.database : 'postgres',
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

/** Pure mapping for the pg_database visibility query (used by runPostgres and tests). */
export function databaseListingFromRows(rows) {
  const list = Array.isArray(rows) ? rows : []
  return {
    databases: list.slice(0, MAX_DATABASES).map((row) => String(row.name)),
    truncated: list.length > MAX_DATABASES,
  }
}

/** Pure mapping for the pg_namespace visibility query. */
export function schemaListingFromRows(rows) {
  const list = Array.isArray(rows) ? rows : []
  return {
    schemas: list.slice(0, MAX_SCHEMAS).map((row) => ({ name: String(row.name) })),
    truncated: list.length > MAX_SCHEMAS,
  }
}

/** Pure mapping for the selected-schema pg_class listing. */
export function objectListingFromRows(rows) {
  const list = Array.isArray(rows) ? rows : []
  return {
    tables: list.slice(0, MAX_OBJECTS).map((row) => ({
      name: String(row.name),
      type: String(row.type ?? '').toLowerCase() === 'view' ? 'view' : 'table',
    })),
    truncated: list.length > MAX_OBJECTS,
  }
}

/** Pure mapping for the selected-schema/table pg_attribute column listing. */
export function columnMetadataFromRows(rows) {
  const list = Array.isArray(rows) ? rows : []
  return {
    columns: list.slice(0, MAX_COLUMNS).map((row) => ({
      name: String(row.name),
      type: row.type === null || row.type === undefined ? '' : String(row.type),
      nullable: row.nullable === true,
    })),
    truncated: list.length > MAX_COLUMNS,
  }
}

function requireOptionString(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw Object.assign(new Error(`${label} is invalid.`), { code: 'INVALID_IDENTIFIER' })
  }
  return value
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
    const schema = options.schema === undefined || options.schema === null
      ? undefined
      : requireOptionString(options.schema, 'schema')
    checkSql('postgres', options.sql)
    return withReadOnlySession(target, secrets, timeoutMs, async (client) => {
      // Inside the READ ONLY transaction: unqualified table names in the
      // client's SQL then resolve against the selected schema only. LOCAL
      // keeps the change scoped to this short-lived transaction/client.
      if (schema !== undefined) await client.query(searchPathStatement(schema))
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

  if (kind === 'databases') {
    return withReadOnlySession(target, secrets, timeoutMs, async (client) => {
      const version = await client.query('SELECT version() AS version')
      const listing = await client.query(
        `SELECT d.datname AS name
           FROM pg_catalog.pg_database d
          WHERE d.datallowconn
            AND NOT d.datistemplate
            AND has_database_privilege(d.oid, 'CONNECT')
          ORDER BY d.datname COLLATE "C"
          LIMIT 5001`,
      )
      const { databases, truncated } = databaseListingFromRows(listing.rows)
      return {
        kind: 'postgres',
        serverVersion: String(version.rows[0]?.version || 'PostgreSQL').slice(0, 300),
        database: target.database ?? 'postgres',
        databases,
        truncated,
        durationMs: elapsed(),
      }
    })
  }

  if (kind === 'schemas') {
    return withReadOnlySession(target, secrets, timeoutMs, async (client) => {
      const listing = await client.query(
        `SELECT n.nspname AS name
           FROM pg_catalog.pg_namespace n
          WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND n.nspname NOT LIKE 'pg_toast%'
            AND n.nspname NOT LIKE 'pg_temp_%'
            AND has_schema_privilege(n.oid, 'USAGE')
          ORDER BY n.nspname COLLATE "C"
          LIMIT 501`,
      )
      const { schemas, truncated } = schemaListingFromRows(listing.rows)
      return {
        kind: 'postgres',
        database: target.database ?? 'postgres',
        schemas,
        truncated,
        durationMs: elapsed(),
      }
    })
  }

  if (kind === 'objects') {
    const schema = requireOptionString(options.schema, 'schema')
    return withReadOnlySession(target, secrets, timeoutMs, async (client) => {
      const listing = await client.query(
        `SELECT c.relname AS name,
                CASE WHEN c.relkind IN ('v', 'm') THEN 'view' ELSE 'table' END AS type
           FROM pg_catalog.pg_class c
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1
            AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
            AND has_table_privilege(c.oid, 'SELECT')
          ORDER BY c.relname COLLATE "C"
          LIMIT 2001`,
        [schema],
      )
      const { tables, truncated } = objectListingFromRows(listing.rows)
      return {
        kind: 'postgres',
        database: target.database ?? 'postgres',
        schema,
        tables,
        truncated,
        durationMs: elapsed(),
      }
    })
  }

  if (kind === 'columns') {
    const schema = requireOptionString(options.schema, 'schema')
    const table = requireOptionString(options.table, 'table')
    return withReadOnlySession(target, secrets, timeoutMs, async (client) => {
      const listing = await client.query(
        `SELECT a.attname AS name,
                pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
                NOT a.attnotnull AS nullable
           FROM pg_catalog.pg_attribute a
           JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1
            AND c.relname = $2
            AND a.attnum > 0
            AND NOT a.attisdropped
            AND has_column_privilege(c.oid, a.attnum, 'SELECT')
          ORDER BY a.attnum
          LIMIT 513`,
        [schema, table],
      )
      const { columns, truncated } = columnMetadataFromRows(listing.rows)
      return {
        kind: 'postgres',
        database: target.database ?? 'postgres',
        schema,
        table,
        columns,
        truncated,
        durationMs: elapsed(),
      }
    })
  }
  throw Object.assign(new Error('Unsupported PostgreSQL operation.'), { code: 'INVALID_OPERATION' })
}
