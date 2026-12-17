import pg from 'pg'
import { WorkbenchError } from './errors.js'
import { checkSql, commandFromSql } from './sql-policy.js'
import { resultFromArrays } from './result.js'
import {
  applyPreparedOperations,
  buildDeleteStatement,
  buildInsertStatement,
  buildPostgresEdit,
  buildSelectForUpdateStatement,
  buildUpdateStatement,
  normalizeMutateOperations,
  prepareMutationOperations,
  settleMutationFailure,
  unsupportedEdit,
} from './table-mutation.js'
import { buildTableQuery } from './table-query.js'

const { Client, Query } = pg
const MAX_DATABASES = 5_000
const MAX_SCHEMAS = 500
const MAX_OBJECTS = 2_000
const MAX_ROUTINES = 1_000
const MAX_COLUMNS = 512
const WRITE_COMMANDS = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE'])

function quoteIdentifier(value) {
  return '"' + value.replaceAll('"', '""') + '"'
}

/**
 * Build the session-scoped search_path statement for a validated schema name.
 * The identifier is double-quoted with embedded quotes doubled and is never
 * interpolated raw.
 */
export function searchPathStatement(schema) {
  return `SET search_path TO ${quoteIdentifier(requireOptionString(schema, 'schema'))}`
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
    tables: list.slice(0, MAX_OBJECTS).map((row) => {
      const raw = String(row.type ?? row.relkind ?? '').toLowerCase()
      let type = 'table'
      if (raw === 'view' || raw === 'v') type = 'view'
      else if (raw === 'materialized_view' || raw === 'm') type = 'materialized_view'
      else if (raw === 'foreign_table' || raw === 'f') type = 'foreign_table'
      return { name: String(row.name), type }
    }),
    truncated: list.length > MAX_OBJECTS,
  }
}

/** Pure mapping for the selected-schema pg_proc routine listing. */
export function routineListingFromRows(rows) {
  const list = Array.isArray(rows) ? rows : []
  return {
    routines: list.slice(0, MAX_ROUTINES).map((row) => {
      const type = String(row.routineType ?? row.type ?? '').toLowerCase() === 'procedure' ? 'procedure' : 'function'
      const returnType = row.returnType === null || row.returnType === undefined ? undefined : String(row.returnType)
      const language = row.language === null || row.language === undefined ? undefined : String(row.language)
      return {
        name: String(row.name),
        type,
        signature: String(row.signature ?? row.name),
        identity: String(row.identity),
        ...(type === 'function' && returnType ? { returnType } : {}),
        ...(language ? { language } : {}),
      }
    }),
    routinesTruncated: list.length > MAX_ROUTINES,
  }
}

/** Pure mapping for the selected-schema/table pg_attribute column listing. */
export function columnMetadataFromRows(rows) {
  const list = Array.isArray(rows) ? rows : []
  return {
    columns: list.slice(0, MAX_COLUMNS).map((row) => {
      const generated = typeof row.generated === 'boolean'
        ? row.generated
        : (typeof row.attgenerated === 'string' && row.attgenerated.length > 0)
          || (typeof row.generated === 'string' && row.generated.length > 0 && row.generated !== 'f' && row.generated !== 'false')
      const primaryKey = (Number.isInteger(row.pkOrd) && row.pkOrd > 0)
        || (typeof row.pkOrd === 'string' && /^[0-9]+$/.test(row.pkOrd) && Number(row.pkOrd) > 0)
        || row.primaryKey === true
      return {
        name: String(row.name),
        type: row.type === null || row.type === undefined ? '' : String(row.type),
        nullable: row.nullable === true,
        primaryKey,
        generated,
      }
    }),
    truncated: list.length > MAX_COLUMNS,
  }
}

// Primary key membership from pg_index key positions only (ord <= indnkeyatts),
// so INCLUDE columns added after the key columns are never treated as PK.
const PG_PRIMARY_KEY_ORDINAL = `COALESCE((
         SELECT k.ord::int
           FROM pg_catalog.pg_index i
           CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
          WHERE i.indrelid = c.oid
            AND i.indisprimary
            AND k.ord <= i.indnkeyatts
            AND k.attnum = a.attnum
          ORDER BY k.ord
          LIMIT 1
       ), 0) AS "pkOrd"`

const PG_EDIT_SQL = `SELECT c.relkind::text AS relkind,
       a.attname AS name,
       pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
       NOT a.attnotnull AS nullable,
       (a.attgenerated <> '') AS generated,
       a.atthasdef AS hasdef,
       (a.attidentity <> '') AS identity,
       ${PG_PRIMARY_KEY_ORDINAL}
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_catalog.pg_attribute a
    ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
 WHERE n.nspname = $1
   AND c.relname = $2
   AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
 ORDER BY a.attnum
 LIMIT 513`

async function fetchPostgresEditRows(client, schema, table) {
  const result = await client.query(PG_EDIT_SQL, [schema, table])
  return Array.isArray(result.rows) ? result.rows : []
}

async function executePostgresMutation(client, schema, table, operations, elapsed) {
  const progress = { index: -1, op: null }
  let began = false
  let commitAttempted = false
  try {
    await client.query('BEGIN')
    began = true
    // Re-read the live catalog inside the transaction; never trust browser
    // capabilities from tableData.edit.
    const rows = await fetchPostgresEditRows(client, schema, table)
    if (rows.length === 0 || typeof rows[0]?.relkind !== 'string') {
      throw new WorkbenchError('DB_OBJECT_NOT_FOUND', 'The requested table was not found.', { status: 404 })
    }
    const edit = buildPostgresEdit(rows)
    const prepared = prepareMutationOperations(edit, operations, 'postgres')
    const adapter = {
      async selectForUpdate(selectColumns, keyEntries) {
        const built = buildSelectForUpdateStatement('postgres', schema, table, selectColumns, keyEntries)
        const result = await client.query({ text: built.sql, values: built.params, rowMode: 'array' })
        if (!Array.isArray(result.rows)) throw new Error('Unexpected SELECT result shape.')
        return result.rows
      },
      async insert(op) {
        const built = buildInsertStatement('postgres', schema, table, op.entries)
        const result = await client.query(built.sql, built.params)
        return result.rowCount
      },
      async update(op) {
        const built = buildUpdateStatement('postgres', schema, table, op.changes, op.keyEntries)
        const result = await client.query(built.sql, built.params)
        return result.rowCount
      },
      async delete(op) {
        const built = buildDeleteStatement('postgres', schema, table, op.keyEntries)
        const result = await client.query(built.sql, built.params)
        return result.rowCount
      },
    }
    const applied = await applyPreparedOperations('postgres', prepared, adapter, progress)
    commitAttempted = true
    await client.query('COMMIT')
    return { committed: true, applied, operationCount: prepared.length, durationMs: elapsed() }
  } catch (error) {
    if (!began) throw error
    return await settleMutationFailure(error, {
      rollback: () => client.query('ROLLBACK'),
      commitAttempted,
      progress,
    })
  }
}

function requireOptionString(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new WorkbenchError('INVALID_IDENTIFIER', `${label} is invalid.`, { status: 400 })
  }
  return value
}

function requireOid(value) {
  if (typeof value !== 'string' || !/^[0-9]{1,20}$/.test(value)) {
    throw new WorkbenchError('INVALID_IDENTIFIER', 'identity must be a numeric PostgreSQL routine oid.', { status: 400 })
  }
  return value
}

function notFound() {
  return new WorkbenchError('DB_OBJECT_NOT_FOUND', 'The requested database object was not found.', { status: 404 })
}

/**
 * Short-lived client. No read-only transaction or rollback is used: each
 * operation is a single autocommitted statement. Session timeouts bound the
 * server work and the client is always closed in finally.
 */
async function withSession(target, secrets, timeoutMs, callback) {
  const client = clientFor(target, secrets)
  let connected = false
  try {
    await client.connect()
    connected = true
    const serverBudget = Math.max(250, Math.min(60_000, Number(timeoutMs) || 9_000))
    await client.query(`SET statement_timeout = ${Math.floor(serverBudget)}`)
    await client.query(`SET lock_timeout = ${Math.min(2_000, Math.floor(serverBudget))}`)
    return await callback(client)
  } finally {
    if (connected) {
      try { await client.end() } catch {}
    }
  }
}

/**
 * Stream a Query's row events without buffering all rows in pg's Result.
 * A 'row' listener and no callback disable pg's internal accumulation; rows
 * are retained only up to `retainLimit`, but the query always runs to command
 * completion so UPDATE/DELETE ... RETURNING commits fully and side effects
 * after the displayed rows are never cut off by an early close.
 */
function executeQuery(client, text, values, retainLimit) {
  return new Promise((resolve, reject) => {
    let settled = false
    let query
    try {
      query = new Query({ text, ...(values === undefined ? {} : { values }), rowMode: 'array' })
    } catch (error) {
      reject(error)
      return
    }
    const rows = []
    query.on('row', (row) => {
      if (rows.length < retainLimit) rows.push(row)
    })
    query.on('error', (error) => {
      if (settled) return
      settled = true
      reject(error)
    })
    query.on('end', (result) => {
      if (settled) return
      settled = true
      const fields = Array.isArray(result?.fields) ? result.fields : []
      const columns = fields.map((field) => field.name)
      resolve({
        columns,
        rows,
        hasResultSet: columns.length > 0,
        command: typeof result?.command === 'string' ? result.command : '',
        serverRowCount: typeof result?.rowCount === 'number' ? result.rowCount : null,
      })
    })
    try {
      client.query(query)
    } catch (error) {
      if (settled) return
      settled = true
      reject(error)
    }
  })
}

async function viewDefinition(client, schema, name, relkind) {
  const result = await client.query(
    `SELECT pg_catalog.pg_get_viewdef(c.oid, true) AS body
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1
        AND c.relname = $2
        AND c.relkind::text = $3
      LIMIT 1`,
    [schema, name, relkind],
  )
  const body = result.rows?.[0]?.body
  if (typeof body !== 'string') throw notFound()
  return body
}

async function routineDefinition(client, schema, name, objectType, identity) {
  const prokind = objectType === 'procedure' ? 'p' : 'f'
  let result
  if (identity !== undefined) {
    result = await client.query(
      `SELECT pg_catalog.pg_get_functiondef(p.oid) AS definition
         FROM pg_catalog.pg_proc p
         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE p.oid = $1::oid
          AND n.nspname = $2
          AND p.proname = $3
          AND p.prokind::text = $4
        LIMIT 1`,
      [requireOid(identity), schema, name, prokind],
    )
  } else {
    result = await client.query(
      `SELECT pg_catalog.pg_get_functiondef(p.oid) AS definition
         FROM pg_catalog.pg_proc p
         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1
          AND p.proname = $2
          AND p.prokind::text = $3
        ORDER BY p.oid
        LIMIT 2`,
      [schema, name, prokind],
    )
    if ((result.rows?.length ?? 0) > 1) {
      throw new WorkbenchError('VALIDATION', 'Multiple overloads exist for this routine; specify identity.', { status: 400 })
    }
  }
  const definition = result.rows?.[0]?.definition
  if (typeof definition !== 'string') throw notFound()
  return definition
}

async function tableDefinition(client, schema, name) {
  const found = await client.query(
    `SELECT c.oid::text AS identity
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1
        AND c.relname = $2
        AND c.relkind IN ('r', 'p')
      LIMIT 1`,
    [schema, name],
  )
  const oid = found.rows?.[0]?.identity
  if (typeof oid !== 'string') throw notFound()

  const columns = await client.query(
    `SELECT a.attname AS name,
            pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
            a.attnotnull AS notnull,
            pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS default_expr
       FROM pg_catalog.pg_attribute a
       LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = $1::oid
        AND a.attnum > 0
        AND NOT a.attisdropped
      ORDER BY a.attnum`,
    [oid],
  )
  const primaryKey = await client.query(
    `SELECT a.attname AS name
       FROM pg_catalog.pg_constraint con
       JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
       JOIN pg_catalog.pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
      WHERE con.conrelid = $1::oid
        AND con.contype = 'p'
      ORDER BY k.ord`,
    [oid],
  )

  const lines = (columns.rows ?? []).map((column) => {
    let line = `  ${quoteIdentifier(column.name)} ${column.type}`
    if (typeof column.default_expr === 'string' && column.default_expr.length > 0) line += ` DEFAULT ${column.default_expr}`
    if (column.notnull === true) line += ' NOT NULL'
    return line
  })
  if ((primaryKey.rows?.length ?? 0) > 0) {
    lines.push(`  PRIMARY KEY (${primaryKey.rows.map((column) => quoteIdentifier(column.name)).join(', ')})`)
  }
  const body = lines.length > 0 ? `\n${lines.join(',\n')}\n` : ''
  return `CREATE TABLE ${quoteIdentifier(schema)}.${quoteIdentifier(name)} (${body});`
}

async function indexDefinition(client, schema, name) {
  const result = await client.query(
    `SELECT pg_catalog.pg_get_indexdef(i.indexrelid) AS definition
       FROM pg_catalog.pg_index i
       JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = ic.relnamespace
      WHERE n.nspname = $1
        AND ic.relname = $2
      LIMIT 1`,
    [schema, name],
  )
  const definition = result.rows?.[0]?.definition
  if (typeof definition !== 'string') throw notFound()
  return definition
}

/**
 * Enforce the selected-column whitelist against the real columns of the
 * target relation before the controlled SELECT. Exact PostgreSQL column
 * names are required. Missing relations (and zero-column relations when a
 * projection was requested) are distinguished from unknown column names.
 */
async function assertSelectedColumns(client, schema, table, selected) {
  if (selected === undefined) return
  const listing = await client.query(
    `SELECT a.attname AS name
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
      WHERE n.nspname = $1
        AND c.relname = $2
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND a.attnum > 0
        AND NOT a.attisdropped
      ORDER BY a.attnum`,
    [schema, table],
  )
  const available = new Set((listing.rows ?? []).map((row) => String(row.name)))
  if (available.size === 0) {
    const exists = await client.query(
      `SELECT 1 AS present
         FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1
          AND c.relname = $2
          AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        LIMIT 1`,
      [schema, table],
    )
    if ((exists.rows?.length ?? 0) === 0) throw notFound()
  }
  for (const name of selected) {
    if (!available.has(name)) {
      throw new WorkbenchError('INVALID_IDENTIFIER', `Unknown column "${name}" for table "${table}".`, { status: 400 })
    }
  }
}

export async function runPostgres(operation) {
  const started = performance.now()
  const { kind, target, secrets, options = {} } = operation
  const elapsed = () => Math.round(performance.now() - started)
  const timeoutMs = options.timeoutMs

  if (kind === 'test') {
    return withSession(target, secrets, timeoutMs, async (client) => {
      const version = await client.query('SELECT version() AS version')
      return {
        ok: true,
        serverVersion: String(version.rows[0]?.version || 'PostgreSQL').slice(0, 300),
        durationMs: elapsed(),
      }
    })
  }

  if (kind === 'query') {
    const schema = options.schema === undefined || options.schema === null
      ? undefined
      : requireOptionString(options.schema, 'schema')
    checkSql('postgres', options.sql)
    return withSession(target, secrets, timeoutMs, async (client) => {
      // Session-scoped search_path, safely quoted; the connection is
      // short-lived and each statement autocommits outside any transaction.
      if (schema !== undefined) await client.query(searchPathStatement(schema))
      const outcome = await executeQuery(client, options.sql, undefined, options.maxRows + 1)
      const command = outcome.command || commandFromSql(options.sql)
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
      if (outcome.serverRowCount !== null && (WRITE_COMMANDS.has(command) || !outcome.hasResultSet)) {
        result.affectedRows = outcome.serverRowCount
      }
      return result
    })
  }

  if (kind === 'table-data') {
    const built = buildTableQuery('postgres', {
      schema: options.schema,
      table: options.table,
      limit: options.limit,
      offset: options.offset,
      where: options.where,
      orderBy: options.orderBy,
      columns: options.columns,
    })
    return withSession(target, secrets, timeoutMs, async (client) => {
      await assertSelectedColumns(client, options.schema, options.table, built.columns)
      const outcome = await executeQuery(client, built.sql, built.params, options.limit + 1)
      const result = resultFromArrays(outcome.columns, outcome.rows, {
        maxRows: options.limit,
        durationMs: elapsed(),
        extra: { offset: options.offset, limit: options.limit, source: 'table', executedSql: built.sql },
      })
      result.hasMore = outcome.rows.length > options.limit || Boolean(result.byteTruncated)
      try {
        result.edit = buildPostgresEdit(await fetchPostgresEditRows(client, options.schema, options.table))
      } catch {
        result.edit = unsupportedEdit('EDIT_METADATA_UNAVAILABLE', { engine: 'postgresql' })
      }
      return result
    })
  }

  if (kind === 'mutate-table') {
    const schema = requireOptionString(options.schema, 'schema')
    const table = requireOptionString(options.table, 'table')
    const operations = normalizeMutateOperations(options.operations)
    return withSession(target, secrets, timeoutMs, async (client) => (
      executePostgresMutation(client, schema, table, operations, elapsed)
    ))
  }

  if (kind === 'databases') {
    return withSession(target, secrets, timeoutMs, async (client) => {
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
    return withSession(target, secrets, timeoutMs, async (client) => {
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
    return withSession(target, secrets, timeoutMs, async (client) => {
      const tableListing = await client.query(
        `SELECT c.relname AS name,
                CASE c.relkind
                  WHEN 'v' THEN 'view'
                  WHEN 'm' THEN 'materialized_view'
                  WHEN 'f' THEN 'foreign_table'
                  ELSE 'table'
                END AS type
           FROM pg_catalog.pg_class c
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1
            AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
            AND has_table_privilege(c.oid, 'SELECT')
          ORDER BY c.relname COLLATE "C"
          LIMIT 2001`,
        [schema],
      )
      const routineListing = await client.query(
        `SELECT p.oid::text AS identity,
                p.proname AS name,
                CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END AS "routineType",
                p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')' AS signature,
                CASE WHEN p.prokind = 'f' THEN pg_catalog.format_type(p.prorettype, NULL) ELSE NULL END AS "returnType",
                l.lanname AS language
           FROM pg_catalog.pg_proc p
           JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
           JOIN pg_catalog.pg_language l ON l.oid = p.prolang
          WHERE n.nspname = $1
            AND p.prokind IN ('f', 'p')
            AND has_function_privilege(p.oid, 'EXECUTE')
          ORDER BY p.proname COLLATE "C",
                   pg_catalog.pg_get_function_identity_arguments(p.oid) COLLATE "C",
                   p.oid
          LIMIT 1001`,
        [schema],
      )
      const objects = objectListingFromRows(tableListing.rows)
      const routines = routineListingFromRows(routineListing.rows)
      return {
        kind: 'postgres',
        database: target.database ?? 'postgres',
        schema,
        tables: objects.tables,
        routines: routines.routines,
        truncated: objects.truncated,
        routinesTruncated: routines.routinesTruncated,
        durationMs: elapsed(),
      }
    })
  }

  if (kind === 'columns') {
    const schema = requireOptionString(options.schema, 'schema')
    const table = requireOptionString(options.table, 'table')
    return withSession(target, secrets, timeoutMs, async (client) => {
      const listing = await client.query(
        `SELECT a.attname AS name,
                pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
                NOT a.attnotnull AS nullable,
                (a.attgenerated <> '') AS generated,
                ${PG_PRIMARY_KEY_ORDINAL}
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

  if (kind === 'definition') {
    const schema = requireOptionString(options.schema, 'schema')
    const name = requireOptionString(options.name, 'name')
    const objectType = options.objectType
    const database = typeof target.database === 'string' && target.database.length > 0 ? target.database : 'postgres'
    return withSession(target, secrets, timeoutMs, async (client) => {
      let sql
      if (objectType === 'table') {
        sql = await tableDefinition(client, schema, name)
      } else if (objectType === 'view') {
        const body = await viewDefinition(client, schema, name, 'v')
        sql = `CREATE OR REPLACE VIEW ${quoteIdentifier(schema)}.${quoteIdentifier(name)} AS\n${body}`
      } else if (objectType === 'materialized_view') {
        const body = await viewDefinition(client, schema, name, 'm')
        sql = `CREATE MATERIALIZED VIEW ${quoteIdentifier(schema)}.${quoteIdentifier(name)} AS\n${body}`
      } else if (objectType === 'function' || objectType === 'procedure') {
        sql = await routineDefinition(client, schema, name, objectType, options.identity)
      } else if (objectType === 'index') {
        sql = await indexDefinition(client, schema, name)
      } else {
        throw new WorkbenchError('INVALID_OPERATION', `Definition for ${objectType} is not supported for PostgreSQL connections.`, { status: 400 })
      }
      return {
        kind: 'postgres',
        database,
        schema,
        sql,
        objectType,
        name,
        durationMs: elapsed(),
      }
    })
  }

  throw new WorkbenchError('INVALID_OPERATION', 'Unsupported PostgreSQL operation.', { status: 400 })
}
