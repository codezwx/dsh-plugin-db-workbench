import { WorkbenchError, validationError } from './errors.js'

export const MAX_TABLE_FRAGMENT_CHARS = 8_000
export const MAX_TABLE_COLUMNS = 512
export const MAX_TABLE_COLUMN_NAME_CHARS = 512

const DIALECTS = new Set(['sqlite', 'mysql', 'postgres'])

// These words only make sense as outer SELECT-clause syntax (or as statement
// tails such as MySQL's INTO OUTFILE). A valid parenthesized WHERE expression
// or ORDER BY list never needs one at parenthesis depth zero. Keywords inside
// strings, quoted identifiers, comments or nested subqueries are untouched.
const FORBIDDEN_TOP_LEVEL_WORDS = new Set([
  'SELECT', 'WHERE', 'GROUP', 'HAVING', 'WINDOW', 'ORDER',
  'LIMIT', 'OFFSET', 'FETCH', 'FOR', 'LOCK', 'INTO', 'OUTFILE', 'DUMPFILE',
  'PROCEDURE', 'UNION', 'INTERSECT', 'EXCEPT', 'RETURNING', 'VALUES', 'TABLE',
])

function assertDialect(dialect) {
  if (!DIALECTS.has(dialect)) throw validationError('Unknown SQL dialect.', 'SQL_INVALID')
}

/**
 * Validate the transport shape of one optional fragment (`where` or
 * `orderBy`). Whitespace-only input is treated as absent, matching an empty
 * filter/order control; syntax is checked separately once the dialect is known.
 */
export function normalizeTableFragment(value, field) {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.includes('\0')) throw validationError(`${field} is invalid.`)
  if (value.length > MAX_TABLE_FRAGMENT_CHARS) throw validationError(`${field} is too long.`)
  if (value.trim() === '') return undefined
  return value
}

/**
 * Validate the optional selected-column list. Exact order is preserved and
 * duplicate names are removed (first occurrence wins); an explicit list must
 * contain at least one real column name. Catalog membership is checked by the
 * driver against the table/view's real columns.
 */
export function normalizeTableColumns(columns) {
  if (columns === undefined) return undefined
  if (!Array.isArray(columns)) throw validationError('columns must be an array.')
  if (columns.length === 0 || columns.length > MAX_TABLE_COLUMNS) {
    throw validationError(`columns must contain between 1 and ${MAX_TABLE_COLUMNS} column names.`)
  }
  const normalized = []
  const seen = new Set()
  for (let index = 0; index < columns.length; index++) {
    const name = columns[index]
    if (typeof name !== 'string' || name.length === 0 || name.length > MAX_TABLE_COLUMN_NAME_CHARS || name.includes('\0')) {
      throw validationError(`columns[${index}] is invalid.`)
    }
    if (!seen.has(name)) {
      seen.add(name)
      normalized.push(name)
    }
  }
  return normalized
}

function postgresStringUsesBackslash(text, quoteIndex) {
  const previous = text[quoteIndex - 1]
  if (previous === 'E' || previous === 'e') {
    const before = text[quoteIndex - 2]
    return before === undefined || !/[A-Za-z0-9_$]/.test(before)
  }
  if (previous === '&' && (text[quoteIndex - 2] === 'U' || text[quoteIndex - 2] === 'u')) {
    const before = text[quoteIndex - 3]
    return before === undefined || !/[A-Za-z0-9_$]/.test(before)
  }
  return false
}

/**
 * Validate one raw WHERE expression or ORDER BY list fragment for a dialect.
 * This is a structural single-expression guard, not a SQL parser:
 *  - refuses semicolons (even nested) and top-level clause/statement tails;
 *  - refuses unmatched parentheses and unclosed quotes/comments so the
 *    generated closing `)`, ORDER BY and LIMIT/OFFSET suffix can never be
 *    swallowed by a block comment;
 *  - allows trailing line comments because the query builder always puts a
 *    newline between the fragment and the generated suffix;
 *  - treats strings, quoted identifiers, PostgreSQL dollar-quoted strings and
 *    comments according to the dialect so their contents neither balance nor
 *    unbalance the fragment.
 * Stored functions/operators are still subject to database privileges; this
 * helper only guarantees the statement shape is a single controlled SELECT.
 */
function validateFragment(dialect, field, text, isOrderBy) {
  const fail = (reason) => { throw validationError(`${field} is invalid: ${reason}`) }
  const n = text.length
  let i = 0
  let parenDepth = 0
  let hasToken = false
  let itemHasToken = false
  // Recent top-level keywords, used to allow FROM only in the SQL-standard
  // `IS [NOT] DISTINCT FROM` predicate (and not as an injected FROM clause).
  let topWords = []

  const markToken = () => {
    hasToken = true
    itemHasToken = true
  }
  const resetTopWords = () => {
    if (parenDepth === 0) topWords = []
  }

  while (i < n) {
    const ch = text[i]
    const next = text[i + 1]

    if (/\s/.test(ch)) { i++; continue }

    // MySQL # line comment.
    if (dialect === 'mysql' && ch === '#') {
      const end = text.indexOf('\n', i + 1)
      i = end === -1 ? n : end + 1
      continue
    }

    // -- line comment. MySQL requires whitespace/control after the dashes.
    if (ch === '-' && next === '-') {
      const isComment = dialect !== 'mysql' || i + 2 >= n || /[\s\u0000-\u001f]/.test(text[i + 2])
      if (isComment) {
        const end = text.indexOf('\n', i + 2)
        i = end === -1 ? n : end + 1
        continue
      }
    }

    // /* ... */ block comments (nested in PostgreSQL).
    if (ch === '/' && next === '*') {
      if (dialect === 'mysql' && (text[i + 2] === '!' || (text[i + 2] === 'M' && text[i + 3] === '!'))) {
        fail('MySQL executable comments are not allowed.')
      }
      let depth = 1
      let j = i + 2
      while (j < n && depth > 0) {
        if (dialect === 'postgres' && text[j] === '/' && text[j + 1] === '*') {
          depth++
          j += 2
          continue
        }
        if (text[j] === '*' && text[j + 1] === '/') {
          depth--
          j += 2
          continue
        }
        j++
      }
      if (depth !== 0) fail('unterminated block comment.')
      i = j
      continue
    }

    if (ch === ';') fail('semicolons are not allowed.')

    // MySQL backslashes are ambiguous in string literals: with the default
    // sql_mode they escape the next quote, while NO_BACKSLASH_ESCAPES makes
    // them literal. Reject them outside comments/quoted identifiers so a
    // fragment can never be parsed as "inside a string" here but outside it
    // on a server with a different sql_mode. Doubled quotes work in both.
    if (dialect === 'mysql' && ch === '\\') {
      fail('backslash escapes are not allowed; use doubled quotes instead.')
    }

    // String literals.
    if (ch === "'" || (dialect === 'mysql' && ch === '"')) {
      let backslash = false
      if (dialect === 'postgres') backslash = postgresStringUsesBackslash(text, i)
      const quote = ch
      let j = i + 1
      let closed = false
      while (j < n) {
        if (dialect === 'mysql' && text[j] === '\\') {
          fail('backslash escapes are not allowed; use doubled quotes instead.')
        }
        if (backslash && text[j] === '\\') {
          j += 2
          continue
        }
        if (text[j] === quote) {
          if (text[j + 1] === quote) { j += 2; continue }
          closed = true
          j++
          break
        }
        j++
      }
      if (!closed) fail('unterminated string literal.')
      i = j
      resetTopWords()
      markToken()
      continue
    }

    // Quoted identifiers: "..." in PostgreSQL/SQLite, `...` in MySQL/SQLite,
    // [...] in SQLite. The quote ends the token so keyword checks never see it.
    const identifierQuote = (
      (dialect === 'postgres' && ch === '"')
      || (dialect === 'sqlite' && (ch === '"' || ch === '`' || ch === '['))
      || (dialect === 'mysql' && ch === '`')
    )
    if (identifierQuote) {
      const close = ch === '[' ? ']' : ch
      let j = i + 1
      let closed = false
      while (j < n) {
        if (text[j] === close) {
          if (close !== ']' && text[j + 1] === close) { j += 2; continue }
          closed = true
          j++
          break
        }
        j++
      }
      if (!closed) fail('unterminated quoted identifier.')
      i = j
      resetTopWords()
      markToken()
      continue
    }

    // PostgreSQL dollar-quoted strings ($$...$$ or $tag$...$tag$). Semicolons
    // and comment markers inside are plain string data.
    if (dialect === 'postgres' && ch === '$') {
      const match = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i))
      if (match) {
        const tag = match[0]
        const end = text.indexOf(tag, i + tag.length)
        if (end === -1) fail('unterminated dollar-quoted string.')
        i = end + tag.length
        resetTopWords()
        markToken()
        continue
      }
      if (/[0-9]/.test(next ?? '')) fail('parameter placeholders are not allowed.')
    }
    if (dialect === 'sqlite' && ch === '$' && /[0-9]/.test(next ?? '')) {
      fail('parameter placeholders are not allowed.')
    }

    // Positional placeholders belong to the generated LIMIT/OFFSET suffix.
    if ((dialect === 'mysql' || dialect === 'sqlite') && ch === '?') {
      fail('parameter placeholders are not allowed.')
    }

    if (ch === '(') {
      resetTopWords()
      parenDepth++
      markToken()
      i++
      continue
    }
    if (ch === ')') {
      if (parenDepth === 0) fail('unbalanced closing parenthesis.')
      parenDepth--
      resetTopWords()
      i++
      continue
    }
    if (ch === ',') {
      if (parenDepth === 0) {
        if (!isOrderBy) fail('only one SQL expression is allowed.')
        if (!itemHasToken) fail('empty ORDER BY item.')
        itemHasToken = false
      }
      resetTopWords()
      hasToken = true
      i++
      continue
    }

    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1
      while (j < n && /[A-Za-z0-9_$]/.test(text[j])) j++
      const word = text.slice(i, j).toUpperCase()
      if (parenDepth === 0) {
        if (word === 'FROM') {
          const distinctFrom = topWords.length >= 2
            && topWords[topWords.length - 2] === 'IS'
            && topWords[topWords.length - 1] === 'DISTINCT'
          const notDistinctFrom = topWords.length >= 3
            && topWords[topWords.length - 3] === 'IS'
            && topWords[topWords.length - 2] === 'NOT'
            && topWords[topWords.length - 1] === 'DISTINCT'
          if (!distinctFrom && !notDistinctFrom) {
            fail('top-level "FROM" is only allowed in IS [NOT] DISTINCT FROM.')
          }
        } else if (FORBIDDEN_TOP_LEVEL_WORDS.has(word)) {
          fail(`top-level "${word}" is not allowed in this fragment.`)
        }
        topWords.push(word)
        if (topWords.length > 4) topWords.shift()
      }
      i = j
      markToken()
      continue
    }

    // Any other operator/number/punctuation character.
    resetTopWords()
    markToken()
    i++
  }

  if (parenDepth !== 0) fail('unbalanced parentheses.')
  if (!hasToken) fail(isOrderBy ? 'empty ORDER BY list.' : 'empty SQL expression.')
  if (isOrderBy && !itemHasToken) fail('empty ORDER BY item.')
}

/**
 * Normalize and syntax-check the optional raw fragments for a dialect.
 * Returns raw (untrimmed) non-blank strings or undefined.
 */
export function validateTableFragments(dialect, { where, orderBy } = {}) {
  assertDialect(dialect)
  const normalizedWhere = normalizeTableFragment(where, 'where')
  const normalizedOrderBy = normalizeTableFragment(orderBy, 'orderBy')
  if (normalizedWhere !== undefined) validateFragment(dialect, 'where', normalizedWhere, false)
  if (normalizedOrderBy !== undefined) validateFragment(dialect, 'orderBy', normalizedOrderBy, true)
  return { where: normalizedWhere, orderBy: normalizedOrderBy }
}

/** Safely quote one identifier for a supported dialect. */
export function quoteTableIdentifier(dialect, value) {
  assertDialect(dialect)
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) {
    throw new WorkbenchError('INVALID_IDENTIFIER', 'The SQL identifier is invalid.', { status: 400 })
  }
  if (dialect === 'mysql') return '`' + value.replaceAll('`', '``') + '`'
  return '"' + value.replaceAll('"', '""') + '"'
}

/**
 * Build the controlled table-data SELECT. Only this function creates the SQL;
 * table/column identifiers are quoted, WHERE is wrapped in parentheses and
 * ORDER BY is a validated list. The raw fragments are followed by a newline
 * before any generated suffix, so a trailing `--`/`#` line comment cannot
 * comment out the closing parenthesis, ORDER BY or LIMIT/OFFSET. Unclosed
 * block comments, quotes and unbalanced parentheses are rejected above.
 *
 * `params` is always [limit + 1, offset]: the extra look-ahead row proves
 * hasMore. SQLite/MySQL use `?` placeholders and PostgreSQL uses `$1`/`$2`.
 */
export function buildTableQuery(dialect, options = {}) {
  assertDialect(dialect)
  const { schema, table, limit, offset } = options
  if (typeof schema !== 'string' || schema.length === 0 || schema.includes('\0')) {
    throw new WorkbenchError('INVALID_IDENTIFIER', 'schema is invalid.', { status: 400 })
  }
  if (typeof table !== 'string' || table.length === 0 || table.includes('\0')) {
    throw new WorkbenchError('INVALID_IDENTIFIER', 'table is invalid.', { status: 400 })
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw validationError('limit is invalid.')
  if (!Number.isInteger(offset) || offset < 0) throw validationError('offset is invalid.')

  const columns = normalizeTableColumns(options.columns)
  const { where, orderBy } = validateTableFragments(dialect, { where: options.where, orderBy: options.orderBy })
  const projection = columns === undefined ? '*' : columns.map((name) => quoteTableIdentifier(dialect, name)).join(', ')
  const qualified = `${quoteTableIdentifier(dialect, schema)}.${quoteTableIdentifier(dialect, table)}`
  const lines = [`SELECT ${projection}`, `FROM ${qualified}`]
  if (where !== undefined) lines.push('WHERE (', where, ')')
  if (orderBy !== undefined) lines.push('ORDER BY', orderBy)
  lines.push(dialect === 'postgres' ? 'LIMIT $1 OFFSET $2' : 'LIMIT ? OFFSET ?')
  const sql = lines.join('\n')
  return { sql, params: [limit + 1, offset], columns, where, orderBy }
}
