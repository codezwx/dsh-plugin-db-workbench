import { validationError } from './errors.js'

export const MAX_SQL_BYTES = 100_000

const ALLOWED_FIRST = Object.freeze({
  sqlite: new Set(['SELECT', 'WITH', 'EXPLAIN', 'VALUES']),
  postgres: new Set(['SELECT', 'WITH', 'EXPLAIN', 'SHOW', 'VALUES', 'TABLE']),
  mysql: new Set(['SELECT', 'WITH', 'EXPLAIN', 'SHOW', 'DESCRIBE', 'DESC']),
})

// SQLite's authorizer receives every scalar/aggregate/window function name.
// This is an allowlist of ordinary read-only built-ins; anything else is denied
// before execution. Extension loading is additionally disabled at open time.
export const SQLITE_ALLOWED_FUNCTIONS = Object.freeze(new Set([
  'abs', 'acos', 'acosh', 'asin', 'asinh', 'atan', 'atan2', 'atanh', 'avg',
  'ceil', 'ceiling', 'char', 'coalesce', 'concat', 'concat_ws', 'cos', 'cosh',
  'count', 'cume_dist', 'date', 'datetime', 'degrees', 'dense_rank', 'exp',
  'first_value', 'floor', 'format', 'glob', 'group_concat', 'groups', 'hex',
  'ifnull', 'iif', 'instr', 'json', 'json_array', 'json_array_length',
  'json_error_position', 'json_extract', 'json_group_array', 'json_group_object',
  'json_insert', 'json_object', 'json_patch', 'json_quote', 'json_remove',
  'json_replace', 'json_set', 'json_type', 'json_valid', 'jsonb', 'jsonb_array',
  'jsonb_extract', 'jsonb_group_array', 'jsonb_group_object', 'jsonb_insert',
  'jsonb_object', 'jsonb_patch', 'jsonb_quote', 'jsonb_remove', 'jsonb_replace',
  'jsonb_set', 'lag', 'last_insert_rowid', 'last_value', 'lead', 'length', 'like',
  'likelihood', 'likely', 'ln', 'log', 'log10', 'log2', 'lower', 'ltrim', 'max',
  'min', 'mod', 'nth_value', 'ntile', 'nullif', 'octet_length', 'percent_rank',
  'pi', 'pow', 'power', 'printf', 'quote', 'radians', 'random', 'rank', 'replace',
  'round', 'row_number', 'rtrim', 'sign', 'sin', 'sinh', 'sqrt', 'substr',
  'substring', 'sum', 'tan', 'tanh', 'time', 'timediff', 'total', 'trim', 'trunc',
  'typeof', 'unhex', 'unicode', 'unixepoch', 'unlikely', 'upper', 'sqlite_version',
]))

const POSTGRES_FORBIDDEN_FUNCTIONS = [
  'dblink', 'dblink_connect', 'dblink_connect_u', 'dblink_disconnect', 'dblink_exec',
  'lo_create', 'lo_export', 'lo_from_bytea', 'lo_import', 'lo_unlink',
  'nextval', 'pg_cancel_backend', 'pg_ls_archive_statusdir', 'pg_ls_dir', 'pg_ls_logdir',
  'pg_ls_tmpdir', 'pg_ls_waldir', 'pg_read_binary_file', 'pg_read_file', 'pg_reload_conf',
  'pg_rotate_logfile', 'pg_stat_file', 'pg_terminate_backend', 'pg_write_file',
  'set_config', 'setval',
]

const MYSQL_FORBIDDEN_FUNCTIONS = [
  'benchmark', 'get_lock', 'is_free_lock', 'is_used_lock', 'load_file',
  'master_pos_wait', 'release_lock', 'release_all_locks', 'sleep',
  'source_pos_wait', 'sys_exec', 'sys_eval', 'wait_for_executed_gtid_set',
  'wait_until_sql_thread_after_gtids',
]

function reject(code, message) {
  throw validationError(message, code)
}

/**
 * Conservative, dialect-aware lexical gate. It is deliberately not presented as
 * a SQL parser or as the isolation boundary: read-only open/transactions,
 * disabled multi-statements and the SQLite authorizer remain authoritative.
 *
 * Returns the leading bare keyword. Rejects multiple statements, disallowed
 * statement families, executable comments and a small dangerous-function list.
 */
export function checkSql(dialect, input) {
  if (typeof input !== 'string') reject('SQL_INVALID', 'SQL must be a string.')
  if (input.length === 0 || input.trim() === '') reject('SQL_EMPTY', 'SQL is empty.')
  if (input.includes('\0')) reject('SQL_INVALID', 'SQL must not contain NUL bytes.')
  if (Buffer.byteLength(input, 'utf8') > MAX_SQL_BYTES) reject('SQL_TOO_LARGE', 'SQL is too large.')

  const text = input
  const code = []
  let i = 0
  let sawStatement = false
  let afterTerminator = false

  const space = () => code.push(' ')
  const markCode = () => {
    if (afterTerminator) reject('SQL_MULTIPLE_STATEMENTS', 'Only one SQL statement is allowed.')
    sawStatement = true
  }

  while (i < text.length) {
    const ch = text[i]
    const next = text[i + 1]

    if (/\s/.test(ch)) { space(); i++; continue }

    // Comments. MySQL's "--" comment requires whitespace/control after it.
    if (dialect === 'mysql' && ch === '#') {
      const end = text.indexOf('\n', i + 1)
      space(); i = end === -1 ? text.length : end + 1; continue
    }
    if (ch === '-' && next === '-') {
      const mysqlComment = dialect !== 'mysql' || i + 2 >= text.length || /[\s\u0000-\u001f]/.test(text[i + 2])
      if (mysqlComment) {
        const end = text.indexOf('\n', i + 2)
        space(); i = end === -1 ? text.length : end + 1; continue
      }
    }
    if (ch === '/' && next === '*') {
      if (dialect === 'mysql' && text[i + 2] === '!') {
        reject('SQL_FORBIDDEN_COMMENT', 'MySQL executable comments are not allowed.')
      }
      let depth = 1
      let j = i + 2
      while (j < text.length && depth > 0) {
        if (dialect === 'postgres' && text[j] === '/' && text[j + 1] === '*') { depth++; j += 2; continue }
        if (text[j] === '*' && text[j + 1] === '/') { depth--; j += 2; continue }
        j++
      }
      if (depth !== 0) reject('SQL_INVALID', 'Unterminated SQL comment.')
      space(); i = j; continue
    }

    if (ch === ';') {
      if (!sawStatement || afterTerminator) reject('SQL_MULTIPLE_STATEMENTS', 'Only one SQL statement is allowed.')
      afterTerminator = true
      code.push(' ')
      i++
      continue
    }

    if (ch === "'" || (dialect === 'mysql' && ch === '"')) {
      markCode()
      let backslash = dialect === 'mysql'
      if (dialect === 'postgres') {
        // E'...' and U&'...' accept backslash escapes; ordinary strings do not.
        const prefix = text.slice(Math.max(0, i - 3), i).toUpperCase()
        if (prefix.endsWith('E') && !/[A-Za-z0-9_$]/.test(text[i - 2] || '')) backslash = true
        if (prefix.endsWith('U&')) backslash = true
      }
      const quote = ch
      let j = i + 1
      let closed = false
      while (j < text.length) {
        if (backslash && text[j] === '\\') { j += 2; continue }
        if (text[j] === quote) {
          if (text[j + 1] === quote) { j += 2; continue }
          closed = true; j++; break
        }
        j++
      }
      if (!closed) reject('SQL_INVALID', 'Unterminated SQL string literal.')
      space(); i = j; continue
    }

    if (ch === '"' || ch === '`' || (dialect === 'sqlite' && ch === '[')) {
      const close = ch === '[' ? ']' : ch
      markCode()
      let identifier = ''
      let j = i + 1
      let closed = false
      while (j < text.length) {
        if (text[j] === close) {
          if (close !== ']' && text[j + 1] === close) { identifier += text[j]; j += 2; continue }
          closed = true; j++; break
        }
        identifier += text[j]; j++
      }
      if (!closed) reject('SQL_INVALID', 'Unterminated quoted SQL identifier.')
      // Normalize identifiers to bare contents. This lets schema-qualified,
      // double-quoted, backticked and bracket-quoted spellings reach the same
      // dangerous-function checks without treating identifier text as a string.
      code.push(identifier); space(); i = j; continue
    }

    if (dialect === 'postgres' && ch === '$') {
      const match = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i))
      if (match) {
        markCode()
        const tag = match[0]
        const end = text.indexOf(tag, i + tag.length)
        if (end === -1) reject('SQL_INVALID', 'Unterminated dollar-quoted string.')
        space(); i = end + tag.length; continue
      }
    }

    markCode()
    code.push(ch)
    i++
  }

  if (!sawStatement) reject('SQL_EMPTY', 'SQL is empty.')
  const lowered = code.join('').toLowerCase()
  const first = /^\s*([a-z]+)/.exec(lowered)
  if (!first) reject('SQL_NOT_READ_ONLY', 'Only read-only query statements are allowed.')
  const keyword = first[1].toUpperCase()
  if (!ALLOWED_FIRST[dialect].has(keyword)) {
    reject('SQL_NOT_READ_ONLY', 'Only read-only query statements are allowed in this version.')
  }

  if (dialect === 'postgres') {
    for (const name of POSTGRES_FORBIDDEN_FUNCTIONS) {
      if (new RegExp(`(^|[^a-z0-9_$])${name}\\s*\\(`, 'i').test(lowered)) {
        reject('SQL_FORBIDDEN_FUNCTION', 'This SQL function is not allowed in read-only mode.')
      }
    }
  }
  if (dialect === 'mysql') {
    if (/(^|[^a-z0-9_$])into([^a-z0-9_$]|$)/i.test(lowered)) {
      reject('SQL_FORBIDDEN_CLAUSE', 'SELECT ... INTO is not allowed in read-only mode.')
    }
    for (const name of MYSQL_FORBIDDEN_FUNCTIONS) {
      if (new RegExp(`(^|[^a-z0-9_$])${name}\\s*\\(`, 'i').test(lowered)) {
        reject('SQL_FORBIDDEN_FUNCTION', 'This SQL function is not allowed in read-only mode.')
      }
    }
  }
  return keyword
}

export function firstKeyword(sql) {
  const match = /^\s*([A-Za-z]+)/.exec(sql)
  return match ? match[1].toUpperCase() : ''
}
