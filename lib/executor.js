import { WorkbenchError } from './errors.js'

function cleanMessage(message, secret) {
  let text = String(message ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').trim()
  const password = typeof secret === 'string' ? secret : ''
  if (password.length > 0) text = text.split(password).join('[redacted]')
  return text.slice(0, 1_200) || 'The database operation failed.'
}

export function normalizeError(error, operation) {
  if (error instanceof WorkbenchError) {
    return { code: error.code, message: error.message, status: error.status }
  }
  const rawCode = typeof error?.code === 'string'
    ? error.code
    : (typeof error?.code === 'number' ? String(error.code) : '')
  // mysql2 exposes the server's numeric error both as error.errno (number) and
  // in some call paths as a numeric error.code. Check both shapes so numeric
  // permission errors are not reduced to a generic DB_ERROR.
  const errno = typeof error?.errno === 'number' || typeof error?.errno === 'string' ? String(error.errno) : ''
  const sqlState = typeof error?.sqlState === 'string'
    ? error.sqlState
    : (/^[0-9A-Z]{5}$/.test(rawCode) ? rawCode : '')
  const message = cleanMessage(error?.message, operation.secrets?.password)
  const hasMysqlCode = (...codes) => codes.some((code) => rawCode === code || errno === code)

  if (rawCode === 'READ_ONLY_REQUIRED') return { code: 'READ_ONLY_UNAVAILABLE', message: 'The database session could not be put into read-only mode.', status: 502 }
  if (rawCode === 'RESULT_TOO_WIDE') return { code: 'RESULT_TOO_WIDE', message: 'The result has too many columns for this workbench.', status: 413 }
  if (rawCode === 'INVALID_IDENTIFIER' || rawCode === 'INVALID_OPERATION') {
    return { code: rawCode, message, status: 400 }
  }
  if (rawCode === 'ECONNREFUSED') return { code: 'DB_CONNECT_REFUSED', message: 'The database server refused the connection.', status: 502 }
  if (rawCode === 'ENOTFOUND' || rawCode === 'EAI_AGAIN') return { code: 'DB_HOST_NOT_FOUND', message: 'The database host name could not be resolved.', status: 502 }
  if (rawCode === 'ETIMEDOUT' || rawCode === 'PROTOCOL_SEQUENCE_TIMEOUT' || rawCode === 'ECONNRESET') {
    return { code: 'DB_CONNECT_TIMEOUT', message: 'The database connection timed out or was interrupted.', status: 504 }
  }
  if (/CERT|SELF_SIGNED|TLS|SSL|ERR_TLS|ERR_SSL/i.test(rawCode) || /certificate|self.signed|TLS|SSL/i.test(message)) {
    return { code: 'DB_TLS_ERROR', message: 'The TLS connection could not be verified. Check the host, certificate and sslMode.', status: 502 }
  }
  if (
    rawCode === '28P01' || rawCode === '28000'
    || sqlState === '28P01' || sqlState === '28000'
    || rawCode === 'ER_ACCESS_DENIED_ERROR' || rawCode === 'ER_ACCESS_DENIED_NO_PASSWORD_ERROR'
    || hasMysqlCode('1045')
  ) {
    return { code: 'DB_AUTH_FAILED', message: 'The database rejected the username or password.', status: 401 }
  }
  if (rawCode === 'ER_NO_DB_ERROR' || hasMysqlCode('1046')) {
    // MySQL uses SQLSTATE 3D000 for "No database selected" too, so the
    // specific MySQL error must be recognized before the generic 3D000 rule.
    return {
      code: 'DB_NO_DATABASE_SELECTED',
      message: 'No database is selected for this MySQL connection. Select a database or qualify table names with a database.',
      status: 400,
    }
  }
  if (rawCode === '3D000' || sqlState === '3D000' || rawCode === 'ER_BAD_DB_ERROR' || hasMysqlCode('1049')) {
    return { code: 'DB_DATABASE_NOT_FOUND', message: 'The requested database was not found.', status: 404 }
  }
  if (
    rawCode === '42501' || sqlState === '42501'
    || hasMysqlCode('1044', '1142', '1143', '1227')
    || rawCode === 'ER_DBACCESS_DENIED_ERROR' || rawCode === 'ER_TABLEACCESS_DENIED_ERROR' || rawCode === 'ER_COLUMNACCESS_DENIED_ERROR'
    || rawCode.startsWith('ER_') && /ACCESS_DENIED|SPECIFIC_ACCESS_DENIED|TABLEACCESS_DENIED|DBACCESS_DENIED/.test(rawCode)
  ) {
    return { code: 'DB_PERMISSION_DENIED', message: 'The database account does not have permission for this read operation.', status: 403 }
  }
  if (rawCode === '42P01' || rawCode === 'ER_NO_SUCH_TABLE' || /^no such (?:table|view)/i.test(message)) {
    return { code: 'DB_OBJECT_NOT_FOUND', message: 'The requested table or view was not found.', status: 404 }
  }
  if (rawCode === '42601' || rawCode === 'ER_PARSE_ERROR' || /^near ".*": syntax error|^near .*: syntax error|syntax error at or near/i.test(message)) {
    return { code: 'DB_SYNTAX_ERROR', message, status: 400 }
  }
  if (/not authorized|readonly database|attempt to write a readonly database|read-only transaction|cannot execute .* in a read-only transaction/i.test(message)) {
    return { code: 'READ_ONLY_DENIED', message: 'The database refused this statement under its read-only boundary.', status: 403 }
  }
  const knownDatabaseError = rawCode.startsWith('ERR_SQLITE') || rawCode.startsWith('ER_') || /^[0-9A-Z]{5}$/.test(rawCode) || Boolean(sqlState) || Boolean(errno) || rawCode === 'PROTOCOL_CONNECTION_LOST'
  if (knownDatabaseError) {
    return { code: rawCode === 'PROTOCOL_CONNECTION_LOST' ? 'DB_CONNECTION_LOST' : 'DB_ERROR', message, status: 400 }
  }
  return { code: 'DATABASE_ERROR', message: 'The database operation failed.', status: 500 }
}

/** Run one database operation inside the short-lived worker process. */
export async function runOperation(operation) {
  try {
    if (!operation || typeof operation !== 'object') throw new TypeError('Invalid operation.')
    let data
    if (operation.driver === 'sqlite') {
      const { runSqlite } = await import('./sqlite-driver.js')
      data = await runSqlite(operation)
    } else if (operation.driver === 'postgres') {
      const { runPostgres } = await import('./postgres-driver.js')
      data = await runPostgres(operation)
    } else if (operation.driver === 'mysql') {
      const { runMysql } = await import('./mysql-driver.js')
      data = await runMysql(operation)
    } else {
      throw Object.assign(new Error('Unsupported database driver.'), { code: 'INVALID_OPERATION' })
    }
    if (data && typeof data === 'object' && data.ok === true) {
      const { ok, ...rest } = data
      data = rest
    }
    return { ok: true, data }
  } catch (error) {
    return { ok: false, error: normalizeError(error, operation || {}) }
  }
}
