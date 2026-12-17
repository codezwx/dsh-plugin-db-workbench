import { validationError } from './errors.js'

export const MAX_SQL_BYTES = 100_000

const COMPOUND_OBJECTS = Object.freeze({
  mysql: new Set(['PROCEDURE', 'FUNCTION', 'TRIGGER', 'EVENT']),
  postgres: new Set(['FUNCTION', 'PROCEDURE']),
  sqlite: new Set(['TRIGGER']),
})
const CONTROL_END = new Set(['IF', 'WHILE', 'LOOP', 'REPEAT', 'FOR'])
const TOP_LEVEL_TRANSACTION = new Set(['BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'ABORT', 'END', 'XA'])

function reject(code, message) {
  throw validationError(message, code)
}

function transactionUnsupported() {
  reject('SQL_TRANSACTION_UNSUPPORTED', 'Transaction control statements are not supported; each execution is a single autocommitted statement.')
}

function skipTrivia(text, start, dialect) {
  const n = text.length
  let i = start
  while (i < n) {
    const ch = text[i]
    if (/\s/.test(ch)) { i++; continue }
    if (dialect === 'mysql' && ch === '#') {
      const end = text.indexOf('\n', i + 1)
      i = end === -1 ? n : end + 1
      continue
    }
    if (ch === '-' && text[i + 1] === '-') {
      const isComment = dialect !== 'mysql' || i + 2 >= n || /[\s\u0000-\u001f]/.test(text[i + 2])
      if (isComment) {
        const end = text.indexOf('\n', i + 2)
        i = end === -1 ? n : end + 1
        continue
      }
    }
    if (ch === '/' && text[i + 1] === '*') {
      let depth = 1
      let j = i + 2
      while (j < n && depth > 0) {
        if (dialect === 'postgres' && text[j] === '/' && text[j + 1] === '*') { depth++; j += 2; continue }
        if (text[j] === '*' && text[j + 1] === '/') { depth--; j += 2; continue }
        j++
      }
      if (depth !== 0) return n
      i = j
      continue
    }
    break
  }
  return i
}

function peekKeyword(text, start, dialect) {
  const index = skipTrivia(text, start, dialect)
  const match = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(text.slice(index))
  if (!match) return null
  return { word: match[0].toUpperCase(), end: index + match[0].length }
}

/**
 * Host-side shape validation for one SQL request. This is deliberately NOT a
 * SQL parser and NOT an authorization boundary: the database account,
 * autocommit single-statement execution and the engines' privileges decide
 * what actually runs. Writes (DML/DDL/routines/triggers) are allowed; only the
 * single-statement boundary, explicit top-level transaction control, SQLite's
 * file-attachment statements and MySQL executable comments are rejected here,
 * alongside NUL/byte-size checks.
 *
 * Returns the leading keyword (or an empty string for keyword-less input).
 */
export function checkSql(dialect, input) {
  if (!Object.hasOwn(COMPOUND_OBJECTS, dialect)) reject('SQL_INVALID', 'Unknown SQL dialect.')
  if (typeof input !== 'string') reject('SQL_INVALID', 'SQL must be a string.')
  if (input.length === 0 || input.trim() === '') reject('SQL_EMPTY', 'SQL is empty.')
  if (input.includes('\0')) reject('SQL_INVALID', 'SQL must not contain NUL bytes.')
  if (Buffer.byteLength(input, 'utf8') > MAX_SQL_BYTES) reject('SQL_TOO_LARGE', 'SQL is too large.')

  const text = input
  const n = text.length
  let i = 0
  let firstKeyword = null
  let sawSignificant = false
  let terminated = false
  let parenDepth = 0
  let compoundCandidate = false
  let blockDepth = 0
  let caseDepth = 0

  while (i < n) {
    const ch = text[i]
    const next = text[i + 1]

    if (/\s/.test(ch)) { i++; continue }

    // MySQL line comment.
    if (dialect === 'mysql' && ch === '#') {
      const end = text.indexOf('\n', i + 1)
      i = end === -1 ? n : end + 1
      continue
    }
    // -- line comment (MySQL requires whitespace/control after the dashes).
    if (ch === '-' && next === '-') {
      const isComment = dialect !== 'mysql' || i + 2 >= n || /[\s\u0000-\u001f]/.test(text[i + 2])
      if (isComment) {
        const end = text.indexOf('\n', i + 2)
        i = end === -1 ? n : end + 1
        continue
      }
    }
    // /* ... */ block comments (nested in PostgreSQL). MySQL executable
    // version comments are refused because the server could alter the shape;
    // ordinary comments and optimizer hints remain comments here.
    if (ch === '/' && next === '*') {
      if (dialect === 'mysql' && (text[i + 2] === '!' || (text[i + 2] === 'M' && text[i + 3] === '!'))) {
        reject('SQL_FORBIDDEN_COMMENT', 'MySQL executable comments are not allowed.')
      }
      let depth = 1
      let j = i + 2
      while (j < n && depth > 0) {
        if (dialect === 'postgres' && text[j] === '/' && text[j + 1] === '*') { depth++; j += 2; continue }
        if (text[j] === '*' && text[j + 1] === '/') { depth--; j += 2; continue }
        j++
      }
      if (depth !== 0) reject('SQL_INVALID', 'Unterminated SQL comment.')
      i = j
      continue
    }

    if (terminated) reject('SQL_MULTIPLE_STATEMENTS', 'Only one SQL statement is allowed.')

    if (ch === ';') {
      if (!sawSignificant) reject('SQL_INVALID', 'SQL must contain a statement.')
      if (blockDepth > 0) { i++; continue }
      terminated = true
      i++
      continue
    }

    sawSignificant = true

    // String literals.
    if (ch === "'" || (dialect === 'mysql' && ch === '"')) {
      let backslash = dialect === 'mysql'
      if (dialect === 'postgres') {
        const prefix = text.slice(Math.max(0, i - 3), i).toUpperCase()
        if (prefix.endsWith('E') && !/[A-Za-z0-9_$]/.test(text[i - 2] || '')) backslash = true
        if (prefix.endsWith('U&')) backslash = true
      }
      const quote = ch
      let j = i + 1
      let closed = false
      while (j < n) {
        if (backslash && text[j] === '\\') { j += 2; continue }
        if (text[j] === quote) {
          if (text[j + 1] === quote) { j += 2; continue }
          closed = true
          j++
          break
        }
        j++
      }
      if (!closed) reject('SQL_INVALID', 'Unterminated SQL string literal.')
      i = j
      continue
    }

    // Quoted identifiers.
    if (ch === '"' || ch === '`' || (dialect === 'sqlite' && ch === '[')) {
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
      if (!closed) reject('SQL_INVALID', 'Unterminated quoted SQL identifier.')
      i = j
      continue
    }

    // PostgreSQL dollar-quoted string; semicolons inside are data.
    if (dialect === 'postgres' && ch === '$') {
      const match = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i))
      if (match) {
        const tag = match[0]
        const end = text.indexOf(tag, i + tag.length)
        if (end === -1) reject('SQL_INVALID', 'Unterminated dollar-quoted string.')
        i = end + tag.length
        continue
      }
    }

    if (ch === '(') { parenDepth++; i++; continue }
    if (ch === ')') { if (parenDepth > 0) parenDepth--; i++; continue }

    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1
      while (j < n && /[A-Za-z0-9_$]/.test(text[j])) j++
      const word = text.slice(i, j).toUpperCase()
      const end = j

      if (firstKeyword === null) {
        firstKeyword = word
        if (TOP_LEVEL_TRANSACTION.has(word)) transactionUnsupported()
        if (word === 'START' || word === 'PREPARE') {
          const nextKeyword = peekKeyword(text, end, dialect)
          if (nextKeyword && nextKeyword.word === 'TRANSACTION') transactionUnsupported()
        }
        if (word === 'SET') {
          let nextKeyword = peekKeyword(text, end, dialect)
          if (nextKeyword && (nextKeyword.word === 'SESSION' || nextKeyword.word === 'GLOBAL' || nextKeyword.word === 'LOCAL')) {
            nextKeyword = peekKeyword(text, nextKeyword.end, dialect)
          }
          if (nextKeyword && nextKeyword.word === 'TRANSACTION') transactionUnsupported()
        }
        if (dialect === 'sqlite' && (word === 'ATTACH' || word === 'DETACH')) {
          reject('SQL_FORBIDDEN_STATEMENT', 'SQLite ATTACH and DETACH statements are not allowed.')
        }
      }

      if (firstKeyword === 'CREATE' && parenDepth === 0 && COMPOUND_OBJECTS[dialect].has(word)) {
        compoundCandidate = true
      }

      if (dialect === 'sqlite' && firstKeyword === 'VACUUM' && parenDepth === 0 && word === 'INTO') {
        reject('SQL_FORBIDDEN_STATEMENT', 'SQLite VACUUM INTO is not allowed.')
      }

      // Compound routine/trigger bodies: BEGIN...END blocks (and SQL-standard
      // PostgreSQL BEGIN ATOMIC...END) are one statement even when they hold
      // semicolons. A top-level BEGIN was already rejected as transaction
      // control above; this only applies inside a CREATE routine/trigger/event.
      if (word === 'BEGIN' && compoundCandidate && parenDepth === 0 && blockDepth === 0) {
        if (dialect === 'postgres') {
          const nextKeyword = peekKeyword(text, end, dialect)
          if (nextKeyword && nextKeyword.word === 'ATOMIC') {
            blockDepth++
            i = nextKeyword.end
            continue
          }
        } else {
          blockDepth++
          i = end
          continue
        }
      } else if (word === 'BEGIN' && blockDepth > 0 && parenDepth === 0) {
        blockDepth++
        i = end
        continue
      }

      if (blockDepth > 0) {
        if (word === 'CASE') {
          caseDepth++
          i = end
          continue
        }
        if (word === 'END') {
          const nextKeyword = peekKeyword(text, end, dialect)
          if (nextKeyword && CONTROL_END.has(nextKeyword.word)) {
            // END IF / END WHILE / END LOOP / END REPEAT / END FOR.
            i = end
            continue
          }
          if (nextKeyword && nextKeyword.word === 'CASE') {
            if (caseDepth > 0) caseDepth--
            i = nextKeyword.end
            continue
          }
          if (caseDepth > 0) caseDepth--
          else blockDepth--
          i = end
          continue
        }
      }

      i = end
      continue
    }

    // Any other punctuation/operator byte.
    i++
  }

  if (!sawSignificant) reject('SQL_EMPTY', 'SQL is empty.')
  if (blockDepth > 0) reject('SQL_INVALID', 'Unterminated compound statement body.')
  if (caseDepth > 0) reject('SQL_INVALID', 'Unterminated CASE expression.')
  return firstKeyword ?? ''
}

export function firstKeyword(sql) {
  if (typeof sql !== 'string') return ''
  const stripped = sql.replace(/^(?:\s|--[^\n]*(?:\n|$)|#[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/, '')
  const match = /^([A-Za-z]+)/.exec(stripped)
  return match ? match[1].toUpperCase() : ''
}

const MAIN_STATEMENTS = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'VALUES'])

/**
 * Upper-case primary command for engines that do not report `command`
 * themselves (SQLite/MySQL). For a WITH statement this finds the first
 * top-level statement keyword after the CTE definitions.
 */
export function commandFromSql(sql) {
  const first = firstKeyword(sql)
  if (first !== 'WITH' || typeof sql !== 'string') return first
  const n = sql.length
  let i = 0
  let depth = 0
  while (i < n) {
    const ch = sql[i]
    const next = sql[i + 1]
    if (/\s/.test(ch)) { i++; continue }
    if (ch === '#' || (ch === '-' && next === '-')) {
      const end = sql.indexOf('\n', i + (ch === '#' ? 1 : 2))
      i = end === -1 ? n : end + 1
      continue
    }
    if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2)
      i = end === -1 ? n : end + 2
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      let j = i + 1
      while (j < n) {
        if (sql[j] === '\\' && quote !== '`') { j += 2; continue }
        if (sql[j] === quote) {
          if (sql[j + 1] === quote) { j += 2; continue }
          j++
          break
        }
        j++
      }
      i = j
      continue
    }
    if (ch === '(') { depth++; i++; continue }
    if (ch === ')') { if (depth > 0) depth--; i++; continue }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1
      while (j < n && /[A-Za-z0-9_$]/.test(sql[j])) j++
      const word = sql.slice(i, j).toUpperCase()
      if (depth === 0 && MAIN_STATEMENTS.has(word)) return word
      i = j
      continue
    }
    i++
  }
  return first
}
