import { WorkbenchError, validationError } from './errors.js'

export const MAX_REQUEST_BYTES = 256 * 1024
export const MAX_HTTP_RESPONSE_BYTES = 5 * 1024 * 1024

const ACTION_FIELDS = Object.freeze({
  list: ['workspaceId'],
  save: ['workspaceId', 'id', 'connection', 'credentials'],
  delete: ['workspaceId', 'id'],
  test: ['workspaceId', 'id', 'connection', 'credentials'],
  catalog: ['workspaceId', 'connectionId'],
  tableData: ['workspaceId', 'connectionId', 'database', 'schema', 'table', 'limit', 'offset'],
  query: ['workspaceId', 'connectionId', 'database', 'schema', 'sql', 'maxRows'],
  databases: ['workspaceId', 'connectionId'],
  schemas: ['workspaceId', 'connectionId', 'database'],
  objects: ['workspaceId', 'connectionId', 'database', 'schema'],
  columns: ['workspaceId', 'connectionId', 'database', 'schema', 'table'],
  definition: ['workspaceId', 'connectionId', 'database', 'schema', 'name', 'objectType', 'identity'],
})
const OBJECT_TYPES = new Set(['table', 'view', 'materialized_view', 'function', 'procedure', 'trigger', 'index'])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function optionalString(value, field, allowNull = false) {
  if (value === undefined) return undefined
  if (value === null && allowNull) return null
  if (typeof value !== 'string' || value.length > 200_000 || value.includes('\0')) throw validationError(`${field} is invalid.`)
  return value
}

function optionalInteger(value, field) {
  if (value === undefined) return undefined
  if (!Number.isInteger(value)) throw validationError(`${field} must be an integer.`)
  return value
}

function requiredString(value, field) {
  const result = optionalString(value, field)
  if (result === undefined || result === '') throw validationError(`${field} is required.`)
  return result
}

function optionalDatabase(value) {
  const database = optionalString(value, 'database')
  if (database === '') throw validationError('database is invalid.')
  return database
}

/** Strict request shape validation; service performs field-level validation. */
export function validateRequest(value) {
  if (!isPlainObject(value)) throw validationError('Request body must be a JSON object.')
  const action = value.action
  if (typeof action !== 'string' || !Object.hasOwn(ACTION_FIELDS, action)) throw validationError('Unknown action.')
  const allowed = new Set(['action', ...ACTION_FIELDS[action]])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw validationError(`Unexpected field "${key}" for action "${action}".`)
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw validationError(`Invalid field "${key}".`)
  }
  const workspaceId = optionalString(value.workspaceId, 'workspaceId')
  if (workspaceId === undefined || workspaceId === '') throw validationError('workspaceId is required.')
  const parsed = { action, workspaceId }

  if (action === 'list') return parsed
  if (action === 'save' || action === 'test') {
    if (!isPlainObject(value.connection)) throw validationError('connection is required and must be an object.')
    parsed.connection = value.connection
    if (value.id !== undefined && value.id !== null) parsed.id = optionalString(value.id, 'id')
    if (value.credentials !== undefined) {
      if (!isPlainObject(value.credentials)) throw validationError('credentials must be an object.')
      parsed.credentials = value.credentials
    }
    return parsed
  }
  if (action === 'delete') {
    const id = optionalString(value.id, 'id')
    if (id === undefined || id === '') throw validationError('id is required.')
    parsed.id = id
    return parsed
  }
  const connectionId = optionalString(value.connectionId, 'connectionId')
  if (connectionId === undefined || connectionId === '') throw validationError('connectionId is required.')
  parsed.connectionId = connectionId
  if (action === 'catalog' || action === 'databases') return parsed
  if (action === 'tableData') {
    const database = optionalDatabase(value.database)
    if (database !== undefined) parsed.database = database
    for (const field of ['schema', 'table']) {
      const fieldValue = optionalString(value[field], field)
      if (fieldValue === undefined || fieldValue === '') throw validationError(`${field} is required.`)
      parsed[field] = fieldValue
    }
    for (const field of ['limit', 'offset']) {
      const fieldValue = optionalInteger(value[field], field)
      if (fieldValue !== undefined) parsed[field] = fieldValue
    }
    return parsed
  }
  if (action === 'query') {
    const database = optionalDatabase(value.database)
    if (database !== undefined) parsed.database = database
    const schema = optionalString(value.schema, 'schema')
    if (schema === '') throw validationError('schema is invalid.')
    if (schema !== undefined) parsed.schema = schema
    const sql = optionalString(value.sql, 'sql')
    if (sql === undefined) throw validationError('sql is required.')
    parsed.sql = sql
    const maxRows = optionalInteger(value.maxRows, 'maxRows')
    if (maxRows !== undefined) parsed.maxRows = maxRows
    return parsed
  }
  if (action === 'schemas') {
    parsed.database = requiredString(value.database, 'database')
    return parsed
  }
  if (action === 'objects') {
    parsed.database = requiredString(value.database, 'database')
    const schema = optionalString(value.schema, 'schema')
    if (schema === '') throw validationError('schema is invalid.')
    if (schema !== undefined) parsed.schema = schema
    return parsed
  }
  if (action === 'columns') {
    for (const field of ['database', 'schema', 'table']) {
      parsed[field] = requiredString(value[field], field)
    }
    return parsed
  }
  if (action === 'definition') {
    const database = optionalDatabase(value.database)
    if (database !== undefined) parsed.database = database
    const schema = optionalString(value.schema, 'schema')
    if (schema === '') throw validationError('schema is invalid.')
    if (schema !== undefined) parsed.schema = schema
    parsed.name = requiredString(value.name, 'name')
    parsed.objectType = requiredString(value.objectType, 'objectType')
    if (!OBJECT_TYPES.has(parsed.objectType)) throw validationError('objectType is invalid.')
    const identity = optionalString(value.identity, 'identity')
    if (identity === '') throw validationError('identity is invalid.')
    if (identity !== undefined) parsed.identity = identity
    return parsed
  }
  throw validationError('Unknown action.')
}

async function readJson(request) {
  const contentType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  if (contentType !== 'application/json') {
    throw new WorkbenchError('UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.', { status: 415 })
  }
  const declared = request.headers.get('content-length')
  if (declared !== null) {
    const length = Number(declared)
    if (!Number.isFinite(length) || length < 0) throw validationError('Invalid Content-Length.')
    if (length > MAX_REQUEST_BYTES) throw new WorkbenchError('REQUEST_TOO_LARGE', 'Request body is too large.', { status: 413 })
  }
  const text = await request.text()
  if (Buffer.byteLength(text, 'utf8') > MAX_REQUEST_BYTES) {
    throw new WorkbenchError('REQUEST_TOO_LARGE', 'Request body is too large.', { status: 413 })
  }
  try {
    return JSON.parse(text)
  } catch {
    throw validationError('Request body is not valid JSON.')
  }
}

async function dispatch(request, service) {
  const payload = validateRequest(await readJson(request))
  const signal = request.signal
  switch (payload.action) {
    case 'list':
      return service.list(payload.workspaceId)
    case 'save':
      return service.save(payload.workspaceId, payload.id ?? null, payload.connection, payload.credentials)
    case 'delete':
      return service.remove(payload.workspaceId, payload.id)
    case 'test':
      return service.test(payload.workspaceId, payload.id ?? null, payload.connection, payload.credentials, { signal })
    case 'catalog':
      return service.catalog(payload.workspaceId, payload.connectionId, { signal })
    case 'tableData':
      return service.tableData(payload.workspaceId, payload.connectionId, {
        ...(payload.database === undefined ? {} : { database: payload.database }),
        schema: payload.schema,
        table: payload.table,
        ...(payload.limit === undefined ? {} : { limit: payload.limit }),
        ...(payload.offset === undefined ? {} : { offset: payload.offset }),
      }, { signal })
    case 'query':
      return service.query(payload.workspaceId, payload.connectionId, {
        sql: payload.sql,
        ...(payload.database === undefined ? {} : { database: payload.database }),
        ...(payload.schema === undefined ? {} : { schema: payload.schema }),
        ...(payload.maxRows === undefined ? {} : { maxRows: payload.maxRows }),
      }, { signal })
    case 'databases':
      return service.databases(payload.workspaceId, payload.connectionId, { signal })
    case 'schemas':
      return service.schemas(payload.workspaceId, payload.connectionId, { database: payload.database }, { signal })
    case 'objects':
      return service.objects(payload.workspaceId, payload.connectionId, {
        database: payload.database,
        ...(payload.schema === undefined ? {} : { schema: payload.schema }),
      }, { signal })
    case 'columns':
      return service.columns(payload.workspaceId, payload.connectionId, {
        database: payload.database,
        schema: payload.schema,
        table: payload.table,
      }, { signal })
    case 'definition':
      return service.definition(payload.workspaceId, payload.connectionId, {
        ...(payload.database === undefined ? {} : { database: payload.database }),
        ...(payload.schema === undefined ? {} : { schema: payload.schema }),
        name: payload.name,
        objectType: payload.objectType,
        ...(payload.identity === undefined ? {} : { identity: payload.identity }),
      }, { signal })
    default:
      throw validationError('Unknown action.')
  }
}

function jsonResponse(body, status) {
  return Response.json(body, {
    status,
    headers: {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

/**
 * Authenticated Host route handler. DSH's Connection service admits only an
 * authenticated owner peer to this exact same-origin route and applies the
 * host's loopback/Origin protection; no permissive CORS headers are added.
 */
export async function handleApiRequest(request, service) {
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } }, 405)
  }
  try {
    const data = await dispatch(request, service)
    const payload = { ok: true, data }
    if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_HTTP_RESPONSE_BYTES) {
      return jsonResponse({ ok: false, error: { code: 'RESULT_TOO_LARGE', message: 'The response exceeds the transfer budget.' } }, 413)
    }
    return jsonResponse(payload, 200)
  } catch (error) {
    if (error instanceof WorkbenchError) {
      const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 400
      return jsonResponse({
        ok: false,
        error: {
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
      }, status)
    }
    return jsonResponse({ ok: false, error: { code: 'INTERNAL', message: 'Unexpected Database Workbench error.' } }, 500)
  }
}
