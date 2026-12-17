import { Annotation, Compartment, EditorState, Prec } from '@codemirror/state'
import {
  EditorView, drawSelection, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, placeholder,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { MySQL, PostgreSQL, SQLite, sql } from '@codemirror/lang-sql'
import { acceptCompletion, autocompletion, closeCompletion, completionKeymap, completionStatus, startCompletion } from '@codemirror/autocomplete'
import { HighlightStyle, bracketMatching, indentOnInput, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'

const DIALECTS = { mysql: MySQL, postgres: PostgreSQL, sqlite: SQLite }
const ExternalSync = Annotation.define()
const NON_ALIAS = new Set([
  'where', 'join', 'left', 'right', 'inner', 'outer', 'full', 'cross', 'natural', 'on', 'using',
  'group', 'order', 'limit', 'offset', 'having', 'union', 'intersect', 'except', 'for', 'fetch',
  'set', 'values', 'returning', 'window', 'as',
])
const TABLE_INTRODUCERS = new Set(['from', 'join', 'update', 'into'])

function keywordData(kind) {
  const spec = (DIALECTS[kind] || SQLite).spec
  const keywords = String(spec.keywords || '').split(/\s+/).filter(Boolean)
  const types = String(spec.types || '').split(/\s+/).filter(Boolean)
  const builtin = String(spec.builtin || '').split(/\s+/).filter(Boolean)
  return { keywords, types, builtin, keywordSet: new Set(keywords.map((value) => value.toLowerCase())) }
}

const keywordCache = new Map()
function dialectKeywords(kind) {
  if (!keywordCache.has(kind)) keywordCache.set(kind, keywordData(kind))
  return keywordCache.get(kind)
}

function unquote(raw) {
  if (raw.startsWith('`') && raw.endsWith('`')) return raw.slice(1, -1).replaceAll('``', '`')
  if (raw.startsWith('"') && raw.endsWith('"')) return raw.slice(1, -1).replaceAll('""', '"')
  if (raw.startsWith('[') && raw.endsWith(']')) return raw.slice(1, -1).replaceAll(']]', ']')
  return raw
}

function formatIdentifier(name, kind, forceQuote = false) {
  const { keywordSet } = dialectKeywords(kind)
  const simple = kind === 'postgres'
    ? /^[a-z_][a-z0-9_$]*$/.test(name)
    : /^[A-Za-z_][A-Za-z0-9_$]*$/.test(name)
  if (!forceQuote && simple && !keywordSet.has(name.toLowerCase())) return name
  if (kind === 'mysql') return '`' + name.replaceAll('`', '``') + '`'
  return '"' + name.replaceAll('"', '""') + '"'
}

/**
 * Parse the identifier/dot chain that ends at the cursor. The returned values
 * are unquoted; `quoted` preserves whether the user wrote a quoted identifier
 * (used for PostgreSQL case-sensitive resolution). `start` is the start of the
 * fragment being replaced by an acceptance (after the last dot), while
 * `chainStart` is the start of the whole qualifier chain (used for clause
 * detection). Both are relative to the supplied line prefix.
 */
export function parseCompletionToken(before) {
  const empty = () => ({ parts: [], prefix: '', prefixQuoted: false, start: before.length, chainStart: before.length })
  const tokens = tokenizeSql(before)
  if (tokens.length === 0) return empty()
  const last = tokens[tokens.length - 1]
  const tail = before.slice(last.end)
  if (!/^\s*$/.test(tail)) return empty()
  const identifier = (token) => token && (token.type === 'word' || token.type === 'id')
  const valueOf = (token) => token.type === 'id' ? token.value : token.raw
  let idx = tokens.length - 1
  let prefix = ''
  let prefixQuoted = false
  let start = before.length
  let chainStart = before.length
  if (identifier(last)) {
    // A word followed by whitespace is no longer the token under the cursor.
    if (tail.length > 0) return empty()
    prefix = valueOf(last)
    prefixQuoted = last.type === 'id'
    start = last.start
    chainStart = last.start
    idx--
  } else if (last.type !== 'dot') {
    return empty()
  }
  const partsRev = []
  const between = (left, right) => /^\s*$/.test(before.slice(left.end, right.start))
  while (idx >= 0 && tokens[idx].type === 'dot') {
    const dot = tokens[idx]
    idx--
    if (!identifier(tokens[idx]) || !between(tokens[idx], dot)) break
    const qualifier = tokens[idx]
    partsRev.push({ value: valueOf(qualifier), quoted: qualifier.type === 'id' })
    chainStart = qualifier.start
    idx--
    if (idx < 0 || tokens[idx].type !== 'dot') break
    if (!between(tokens[idx], qualifier)) break
  }
  return { parts: partsRev.reverse(), prefix, prefixQuoted, start, chainStart }
}

function tokenizeSql(text) {
  const tokens = []
  let i = 0
  const isWordStart = (ch) => /[A-Za-z_\u0080-\uffff]/.test(ch)
  const isWord = (ch) => /[A-Za-z0-9_$\u0080-\uffff]/.test(ch)
  while (i < text.length) {
    const ch = text[i]
    if (/\s/.test(ch)) { i++; continue }
    if (ch === '-' && text[i + 1] === '-') {
      i += 2
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (ch === '#') {
      i++
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i = Math.min(text.length, i + 2)
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`' || ch === '[') {
      const begin = i
      const close = ch === '[' ? ']' : ch
      i++
      let closed = false
      while (i < text.length) {
        if (ch === '\'' && text[i] === '\\' && i + 1 < text.length) { i += 2; continue }
        if (text[i] === close) {
          if (i + 1 < text.length && text[i + 1] === close) { i += 2; continue }
          i++
          closed = true
          break
        }
        i++
      }
      const raw = text.slice(begin, i)
      if (ch === '\'') tokens.push({ type: 'string', raw, value: raw, closed, start: begin, end: i })
      else tokens.push({ type: 'id', raw, value: unquote(closed ? raw : raw + close), quoted: true, start: begin, end: i })
      continue
    }
    if (isWordStart(ch)) {
      const begin = i
      i++
      while (i < text.length && isWord(text[i])) i++
      tokens.push({ type: 'word', raw: text.slice(begin, i), value: text.slice(begin, i), start: begin, end: i })
      continue
    }
    if (ch === '.') { tokens.push({ type: 'dot', raw: '.', start: i, end: i + 1 }); i++; continue }
    if (ch === ';') { tokens.push({ type: 'semi', raw: ';', start: i, end: i + 1 }); i++; continue }
    tokens.push({ type: 'punct', raw: ch, start: i, end: i + 1 })
    i++
  }
  return tokens
}

/**
 * Tokens of the one statement containing the cursor. Both the text before and
 * after the cursor matter: `SELECT i. FROM inventory.items AS i` defines its
 * alias physically after the completion position but in the same statement.
 */
function statementTokensAt(tokens, pos) {
  let begin = 0
  let end = tokens.length
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.type !== 'semi') continue
    if (token.end <= pos) begin = i + 1
    else if (token.start >= pos) { end = i; break }
  }
  return tokens.slice(begin, end)
}

function tokensBefore(tokens, position) {
  return tokens.filter((token) => token.end <= position)
}

function tableSources(tokens, kind, context) {
  const sources = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.type !== 'word' || !TABLE_INTRODUCERS.has(token.value.toLowerCase())) continue
    let j = i + 1
    if (tokens[j]?.type === 'punct' && tokens[j].raw === '(') continue
    const names = []
    while (j < tokens.length) {
      const entry = tokens[j]
      if (entry.type !== 'word' && entry.type !== 'id') break
      names.push({ value: entry.value, quoted: Boolean(entry.quoted) })
      j++
      if (tokens[j]?.type === 'dot') { j++; continue }
      break
    }
    if (names.length === 0) continue
    let alias = null
    let aliasQuoted = false
    if (tokens[j]?.type === 'word' && tokens[j].value.toLowerCase() === 'as') {
      j++
      if (tokens[j] && (tokens[j].type === 'id' || tokens[j].type === 'word')) {
        alias = tokens[j].value
        aliasQuoted = tokens[j].type === 'id'
        j++
      }
    } else if (tokens[j] && (tokens[j].type === 'id' || (tokens[j].type === 'word' && !NON_ALIAS.has(tokens[j].value.toLowerCase()) && !TABLE_INTRODUCERS.has(tokens[j].value.toLowerCase())))) {
      alias = tokens[j].value
      aliasQuoted = tokens[j].type === 'id'
      j++
    }
    let database = context.database
    let schema = context.schema
    let table = names.at(-1).value
    if (kind === 'mysql') {
      if (names.length === 2) { database = names[0].value; schema = names[0].value; table = names[1].value }
      else if (names.length > 2) continue
    } else if (kind === 'postgres') {
      if (names.length === 2) { schema = names[0].value; table = names[1].value }
      else if (names.length > 2) continue
    } else if (kind === 'sqlite') {
      if (names.length === 2 && names[0].value.toLowerCase() === 'main') { schema = 'main'; table = names[1].value }
      else if (names.length > 2) continue
    }
    const source = {
      database, schema, table,
      alias: alias ?? table,
      aliasQuoted: alias === null ? names.at(-1).quoted : aliasQuoted,
      explicitAlias: alias !== null,
    }
    sources.push(source)
  }
  return sources
}

function matchesName(item, raw, quoted) {
  const name = typeof item === 'string' ? item : item.name
  if (name === raw) return true
  if (quoted) return false
  return name.toLowerCase() === raw.toLowerCase()
}

function findOne(items, raw, quoted) {
  if (!Array.isArray(items)) return null
  const exact = items.find((item) => (typeof item === 'string' ? item : item.name) === raw)
  if (exact !== undefined) return exact
  if (quoted) return null
  const lower = raw.toLowerCase()
  const matches = items.filter((item) => (typeof item === 'string' ? item : item.name).toLowerCase() === lower)
  return matches.length === 1 ? matches[0] : null
}

function resolveAlias(sources, raw, quoted) {
  const exact = sources.filter((source) => source.alias === raw)
  if (exact.length === 1) return exact[0]
  if (quoted) return null
  const folded = sources.filter((source) => source.alias.toLowerCase() === raw.toLowerCase())
  return folded.length === 1 ? folded[0] : null
}

function metaOptions(items, kind, type, detail) {
  const seen = new Set()
  const options = []
  for (const item of items) {
    const name = typeof item === 'string' ? item : item.name
    if (typeof name !== 'string' || name.length === 0 || seen.has(name)) continue
    seen.add(name)
    options.push({
      label: name,
      apply: formatIdentifier(name, kind, false),
      type,
      detail: typeof detail === 'function' ? detail(item) : detail,
      boost: 30,
    })
  }
  return options
}

function keywordOptions(kind) {
  const { keywords, types, builtin } = dialectKeywords(kind)
  const options = []
  const seen = new Set()
  const add = (list, type) => {
    for (const raw of list) {
      const label = raw.toUpperCase()
      if (seen.has(label)) continue
      seen.add(label)
      options.push({ label, apply: label, type, detail: type === 'keyword' ? 'keyword' : type, boost: type === 'keyword' ? 0 : 2 })
    }
  }
  add(keywords, 'keyword')
  add(types, 'type')
  add(builtin, 'function')
  return options
}

/**
 * DataGrip-style identifier matcher. Exact and prefix matches rank first;
 * otherwise every typed character must appear in order, with bonuses for
 * word/underscore/camel-case segment boundaries and consecutive runs. `sysu`
 * therefore matches `sys_user`, `SU` matches `sysUser`, and case is ignored.
 * Returns null when the query is not a subsequence of the label.
 */
export function completionMatchScore(label, query) {
  const text = String(label)
  const q = String(query || '')
  if (!q) return 0
  const lowerText = text.toLowerCase()
  const lowerQuery = q.toLowerCase()
  if (lowerText === lowerQuery) return 100000 + (text === q ? 100 : 0)
  if (lowerText.startsWith(lowerQuery)) {
    return 80000 + Math.round((lowerQuery.length / Math.max(1, lowerText.length)) * 1000)
  }
  const m = lowerQuery.length
  const n = lowerText.length
  if (m > n) return null
  const boundary = new Array(n)
  boundary[0] = true
  for (let i = 1; i < n; i++) {
    const prev = text[i - 1]
    const current = text[i]
    if (/[_\-.\s$/]/.test(prev)) boundary[i] = true
    else if (/[a-z0-9]/.test(prev) && /[A-Z]/.test(current)) boundary[i] = true
    else if (/[A-Z]/.test(prev) && /[A-Z]/.test(current) && i + 1 < n && /[a-z]/.test(text[i + 1])) boundary[i] = true
    else boundary[i] = false
  }
  let previous = new Array(n).fill(-Infinity)
  for (let i = 0; i < n; i++) {
    if (lowerText[i] === lowerQuery[0]) previous[i] = 600 + (boundary[i] ? 320 : 0) - i * 2
  }
  for (let j = 1; j < m; j++) {
    const current = new Array(n).fill(-Infinity)
    let bestPrefix = -Infinity
    let bestIndex = -1
    for (let i = 0; i < n; i++) {
      // `bestPrefix` tracks the best match strictly before i. Consecutive
      // matches get a larger bonus than boundary-only jumps.
      if (i > 0 && previous[i - 1] > -Infinity) {
        const consecutive = previous[i - 1] + 240
        if (consecutive > bestPrefix) { bestPrefix = consecutive; bestIndex = i - 1 }
      }
      if (lowerText[i] === lowerQuery[j]) {
        let score = -Infinity
        if (i > 0 && previous[i - 1] > -Infinity) score = previous[i - 1] + 240
        if (bestPrefix > -Infinity) {
          // Non-consecutive matches lose a little for every skipped character.
          const skipped = i - bestIndex - 1
          score = Math.max(score, bestPrefix - Math.min(120, skipped * 8))
        }
        if (score > -Infinity) current[i] = score + 180 + (boundary[i] ? 320 : 0)
      }
    }
    previous = current
  }
  const best = Math.max(...previous)
  return best > -Infinity ? best + 500 : null
}

function rankOptions(options, prefix) {
  if (!prefix) return options.slice()
  const scored = []
  for (let index = 0; index < options.length; index++) {
    const option = options[index]
    const score = completionMatchScore(option.label, prefix)
    if (score === null) continue
    scored.push({ option, score: score + (option.boost || 0), index })
  }
  scored.sort((a, b) => b.score - a.score || String(a.option.label).length - String(b.option.label).length || a.index - b.index)
  return scored.map((entry) => entry.option)
}

/**
 * Context-aware completion source. It only reads metadata through the supplied
 * provider (never hard-coded application tables) and rechecks the provider's
 * active context after every await so a workspace/connection switch cannot
 * commit results computed for the previous namespace.
 */
export function createSqlCompletionSource(provider) {
  return async (context) => {
    const model = provider.getContext()
    if (!model || !model.kind) return null
    const doc = context.state.doc
    const line = doc.lineAt(context.pos)
    const before = line.text.slice(0, context.pos - line.from)
    const token = parseCompletionToken(before)
    const from = line.from + token.start
    const chainStart = line.from + token.chainStart
    const afterDot = token.parts.length > 0
    if (!context.explicit && !afterDot && token.prefix.length === 0) return null
    const kind = model.kind
    const prefix = token.prefix
    const signature = model.signature
    const stale = () => {
      if (context.aborted) return true
      const latest = provider.getContext()
      return !latest || latest.signature !== signature
    }
    // Aliases can be declared after the cursor (SELECT i. FROM t AS i) or on a
    // later line. Inspect the complete statement containing the cursor, while
    // the immediate clause is derived only from tokens before the current token.
    const wholeDocument = doc.toString()
    const statementTokens = statementTokensAt(tokenizeSql(wholeDocument), context.pos)
    const headTokens = tokensBefore(statementTokens, chainStart)
    const lastWord = [...headTokens].reverse().find((entry) => entry.type === 'word')?.value.toLowerCase() || ''
    const afterFrom = TABLE_INTRODUCERS.has(lastWord)
    const sources = tableSources(statementTokens, kind, model)
    const keywordOnly = () => {
      if (afterDot) return null
      const matches = rankOptions(keywordOptions(kind), prefix)
      return matches.length > 0 ? { from, options: matches, filter: false } : null
    }
    const finish = (metadata, detail, extra = []) => {
      if (stale()) return null
      const opts = [
        ...metaOptions(metadata, kind, detail.type || 'property', detail.detail || ''),
        ...extra,
        ...(detail.keywords === false ? [] : keywordOnly()?.options || []),
      ]
      // `filter:false` tells CodeMirror our source already ranked every
      // candidate (no hidden prefix filter / stale validFor regex). Results
      // without validFor are recomputed after each typed character.
      const filtered = rankOptions(opts, prefix)
      if (filtered.length === 0) return null
      provider.clearError?.()
      return { from, options: filtered, filter: false }
    }
    const catchMeta = (error) => {
      if (stale()) return null
      provider.reportError?.(error)
      return context.aborted ? null : keywordOnly()
    }
    const columnDetail = { type: 'property', detail: (item) => item.type || 'column' }
    const tableDetail = { type: 'table', detail: (item) => item.type === 'view' ? 'view' : 'table' }
    const listColumnsFor = async (source) => {
      const columns = await provider.listColumns(source.database, source.schema, source.table)
      if (stale()) return null
      return columns
    }
    const tableOptionsFor = async (database, schema) => {
      const tables = await provider.listObjects(database, schema)
      if (stale()) return null
      return tables
    }
    try {
      if (!afterDot) {
        // Explicit Ctrl-Space or a typed prefix: offer keywords, and after
        // FROM/JOIN offer real tables from the active database/schema. In an
        // expression position offer columns of every table referenced by the
        // current statement, including aliases declared after the cursor.
        if (afterFrom) {
          let tables = []
          if (kind === 'sqlite') tables = await tableOptionsFor('main', 'main')
          else if (model.database) tables = await tableOptionsFor(model.database, kind === 'mysql' ? model.database : (model.schema || 'public'))
          if (stale()) return null
          return finish(tables, tableDetail)
        }
        if (sources.length > 0) {
          const groups = []
          for (const source of sources) {
            const columns = await listColumnsFor(source)
            if (stale()) return null
            groups.push({ source, columns })
          }
          const counts = new Map()
          for (const { columns } of groups) {
            for (const column of columns) counts.set(column.name, (counts.get(column.name) || 0) + 1)
          }
          const unqualified = []
          const qualified = []
          const seenQualified = new Set()
          for (const { source, columns } of groups) {
            for (const column of columns) {
              if (counts.get(column.name) === 1) unqualified.push(column)
              const label = source.alias + '.' + column.name
              if (seenQualified.has(label)) continue
              seenQualified.add(label)
              qualified.push({
                label,
                apply: formatIdentifier(source.alias, kind, source.aliasQuoted) + '.' + formatIdentifier(column.name, kind, false),
                type: 'property',
                detail: (column.type || 'column') + ' · ' + source.alias,
                boost: 24,
              })
            }
          }
          return finish(unqualified, columnDetail, qualified)
        }
        return keywordOnly()
      }
      if (model.kind === 'sqlite') {
        if (token.parts.length === 1) {
          const q = token.parts[0]
          const qobj = { value: q.value, quoted: q.quoted }
          if ((afterFrom || !afterFrom) && qobj.value.toLowerCase() === 'main' && !qobj.quoted) {
            const objects = await tableOptionsFor('main', 'main')
            return finish(objects, tableDetail)
          }
          let source = resolveAlias(sources, q.value, q.quoted)
          if (!source) {
            const objects = await tableOptionsFor('main', 'main')
            if (stale()) return null
            const found = findOne(objects, q.value, q.quoted)
            if (found) source = { database: 'main', schema: 'main', table: found.name || found }
          }
          if (!source) return null
          const columns = await listColumnsFor(source)
          if (stale()) return null
          return finish(columns, columnDetail)
        }
        if (token.parts.length === 2 && token.parts[0].value.toLowerCase() === 'main' && !token.parts[0].quoted) {
          const objects = await tableOptionsFor('main', 'main')
          if (stale()) return null
          const table = findOne(objects, token.parts[1].value, token.parts[1].quoted)
          if (!table) return null
          const columns = await listColumnsFor({ database: 'main', schema: 'main', table: table.name || table })
          if (stale()) return null
          return finish(columns, columnDetail)
        }
        return null
      }
      if (model.kind === 'mysql') {
        const databaseNames = await provider.listDatabases()
        if (stale()) return null
        if (token.parts.length === 1) {
          const q = token.parts[0]
          if (!afterFrom) {
            const source = resolveAlias(sources, q.value, q.quoted)
            if (source) {
              const columns = await listColumnsFor(source)
              if (stale()) return null
              return finish(columns, columnDetail)
            }
          }
          const db = findOne(databaseNames, q.value, q.quoted)
          if (db) {
            const dbName = typeof db === 'string' ? db : db.name
            const tables = await tableOptionsFor(dbName, dbName)
            return finish(tables, tableDetail)
          }
          // Plain `table.` without a FROM clause still resolves a real table in
          // the explicitly active database (never another database).
          if (!afterFrom && model.database) {
            const tables = await tableOptionsFor(model.database, model.database)
            if (stale()) return null
            const table = findOne(tables, q.value, q.quoted)
            if (table) {
              const columns = await listColumnsFor({ database: model.database, schema: model.database, table: typeof table === 'string' ? table : table.name })
              if (stale()) return null
              return finish(columns, columnDetail)
            }
          }
          return null
        }
        if (token.parts.length === 2) {
          const [dbTok, tableTok] = token.parts
          const db = findOne(databaseNames, dbTok.value, dbTok.quoted)
          if (!db) return null
          const dbName = typeof db === 'string' ? db : db.name
          const tables = await tableOptionsFor(dbName, dbName)
          if (stale()) return null
          const table = findOne(tables, tableTok.value, tableTok.quoted)
          if (!table) return null
          const tableName = typeof table === 'string' ? table : table.name
          const columns = await listColumnsFor({ database: dbName, schema: dbName, table: tableName })
          if (stale()) return null
          return finish(columns, columnDetail)
        }
        return null
      }
      if (model.kind === 'postgres') {
        if (!model.database) return afterDot ? null : keywordOnly()
        if (token.parts.length === 1) {
          const q = token.parts[0]
          if (!afterFrom) {
            const source = resolveAlias(sources, q.value, q.quoted)
            if (source) {
              const columns = await listColumnsFor(source)
              if (stale()) return null
              return finish(columns, columnDetail)
            }
            if (model.schema) {
              const tables = await tableOptionsFor(model.database, model.schema)
              if (stale()) return null
              const table = findOne(tables, q.value, q.quoted)
              if (table) {
                const columns = await listColumnsFor({ database: model.database, schema: model.schema, table: typeof table === 'string' ? table : table.name })
                if (stale()) return null
                return finish(columns, columnDetail)
              }
            }
          }
          const schemas = await provider.listSchemas(model.database)
          if (stale()) return null
          const schema = findOne(schemas, q.value, q.quoted)
          if (schema) {
            const schemaName = typeof schema === 'string' ? schema : schema.name
            const tables = await tableOptionsFor(model.database, schemaName)
            return finish(tables, tableDetail)
          }
          if (!afterFrom) {
            // Not an alias, a table in the active schema, or a schema: no
            // fabricated cross-database suggestion is returned.
            const source = resolveAlias(sources, q.value, q.quoted)
            if (source) {
              const columns = await listColumnsFor(source)
              if (stale()) return null
              return finish(columns, columnDetail)
            }
          }
          return null
        }
        if (token.parts.length === 2) {
          // PostgreSQL identifiers are schema.table inside the selected database.
          // A database prefix is never treated as a cross-database qualifier.
          const [schemaTok, tableTok] = token.parts
          const schemas = await provider.listSchemas(model.database)
          if (stale()) return null
          const schema = findOne(schemas, schemaTok.value, schemaTok.quoted)
          if (!schema) return null
          const schemaName = typeof schema === 'string' ? schema : schema.name
          const tables = await tableOptionsFor(model.database, schemaName)
          if (stale()) return null
          const table = findOne(tables, tableTok.value, tableTok.quoted)
          if (!table) return null
          const tableName = typeof table === 'string' ? table : table.name
          const columns = await listColumnsFor({ database: model.database, schema: schemaName, table: tableName })
          if (stale()) return null
          return finish(columns, columnDetail)
        }
        return null
      }
      return null
    } catch (error) {
      return catchMeta(error)
    }
  }
}

const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--dbw-text)', backgroundColor: 'var(--dbw-surface)', fontSize: '12px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace', lineHeight: '1.55', overflow: 'auto' },
  '.cm-content': { padding: '7px 0', caretColor: 'var(--dbw-brand)' },
  '.cm-line': { padding: '0 10px 0 6px' },
  '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--dbw-muted)', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 6px 0 8px', minWidth: '24px', opacity: '0.8' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--dbw-brand) 5%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--dbw-text)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--dbw-brand) 24%, transparent)' },
  '.cm-cursor': { borderLeftColor: 'var(--dbw-brand)' },
  '.cm-matchingBracket': { backgroundColor: 'color-mix(in srgb, var(--dbw-brand) 18%, transparent)', outline: 'none' },
  '.cm-placeholder': { color: 'var(--dbw-muted)' },
  '.cm-tooltip': { backgroundColor: 'var(--dbw-raised)', color: 'var(--dbw-text)', border: '1px solid var(--dbw-line2)', borderRadius: '7px', boxShadow: '0 8px 28px color-mix(in srgb, var(--dbw-text) 18%, transparent)' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '11.5px', maxHeight: '220px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '3px 8px', color: 'var(--dbw-text)' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'color-mix(in srgb, var(--dbw-brand) 18%, var(--dbw-raised))', color: 'var(--dbw-text)' },
  '.cm-completionIcon': { opacity: '0.75', paddingRight: '5px' },
  '.cm-completionDetail': { color: 'var(--dbw-muted)', fontStyle: 'normal', marginLeft: '8px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected] .cm-completionDetail': { color: 'var(--dbw-muted)' },
}, { dark: false })

const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword], color: 'var(--dbw-syn-keyword)', fontWeight: '650' },
  { tag: [tags.typeName, tags.standard(tags.typeName)], color: 'var(--dbw-syn-type)' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--dbw-syn-string)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--dbw-syn-number)' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'var(--dbw-muted)', fontStyle: 'italic' },
  { tag: [tags.operator, tags.punctuation], color: 'var(--dbw-syn-punctuation)' },
  { tag: [tags.propertyName, tags.attributeName], color: 'var(--dbw-syn-column)' },
  { tag: [tags.variableName, tags.special(tags.variableName)], color: 'var(--dbw-text)' },
  { tag: tags.invalid, color: 'var(--dbw-error)' },
])

/**
 * Create a native CodeMirror 6 SQL editor. React remains external to the
 * bundle; this module only owns the imperative editor view.
 */
export function createSqlEditor({
  parent, kind = 'sqlite', value = '', disabled = false, label = 'SQL editor', placeholder: placeholderText = '',
  onChange = () => {}, onSelection = () => {}, onRun = () => {}, provider = null, legalLabel = '',
}) {
  let localValue = value
  let destroyed = false
  let autoTimer = null
  const editableCompartment = new Compartment()
  const placeholderCompartment = new Compartment()
  const dialect = DIALECTS[kind] || SQLite

  const editableExtensions = (isDisabled) => [
    EditorView.editable.of(!isDisabled),
    EditorState.readOnly.of(isDisabled),
    EditorView.contentAttributes.of({ 'aria-label': label, 'aria-disabled': String(Boolean(isDisabled)), 'aria-multiline': 'true', ...(legalLabel ? { 'data-dbw-editor': legalLabel } : {}) }),
  ]
  const placeholderExtensions = (text) => text ? [placeholder(text)] : []

  const completionSource = provider
    ? createSqlCompletionSource(provider)
    : () => null

  const runKeymap = Prec.highest(keymap.of([
    { key: 'Mod-Enter', run: (view) => { onRun(view); return true } },
    {
      key: 'Tab',
      run: (view) => {
        if (completionStatus(view.state) === 'active') return acceptCompletion(view)
        return false
      },
    },
  ]))

  const extensions = [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    syntaxHighlighting(highlight),
    sql({ dialect }),
    autocompletion({
      override: [completionSource],
      activateOnTyping: true,
      activateOnTypingDelay: 90,
      interactionDelay: 0,
      selectOnOpen: true,
      closeOnBlur: true,
      defaultKeymap: true,
    }),
    runKeymap,
    keymap.of([...completionKeymap, ...defaultKeymap, ...historyKeymap]),
    theme,
    editableCompartment.of(editableExtensions(disabled)),
    placeholderCompartment.of(placeholderExtensions(placeholderText)),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        const external = update.transactions.some((tr) => tr.annotation(ExternalSync))
        if (!external) {
          localValue = update.state.doc.toString()
          onChange(localValue)
          const typed = update.transactions.some((tr) => tr.isUserEvent('input.type'))
          if (typed && !disabled) {
            clearTimeout(autoTimer)
            autoTimer = setTimeout(() => {
              if (destroyed) return
              const status = completionStatus(view.state)
              if (status !== 'active') startCompletion(view)
            }, 35)
          }
        }
      }
      if (update.selectionSet || update.docChanged) {
        const external = update.transactions.some((tr) => tr.annotation(ExternalSync))
        if (!external) {
          const selection = update.state.selection.main
          onSelection(selection.from, selection.to)
        }
      }
    }),
  ]

  const view = new EditorView({
    state: EditorState.create({ doc: value, extensions }),
    parent,
  })

  return {
    view,
    getValue: () => localValue,
    getSelection: () => {
      const selection = view.state.selection.main
      return { start: selection.from, end: selection.to }
    },
    setValue(next) {
      const text = typeof next === 'string' ? next : ''
      if (destroyed || text === localValue) return
      const previous = localValue
      localValue = text
      // Keep a simple common-prefix/suffix cursor mapping when another pane
      // edits the shared draft, without stealing its local selection events.
      const current = view.state.doc.toString()
      let prefix = 0
      const limit = Math.min(current.length, text.length)
      while (prefix < limit && current[prefix] === text[prefix]) prefix++
      let suffix = 0
      while (suffix < limit - prefix && current[current.length - 1 - suffix] === text[text.length - 1 - suffix]) suffix++
      const oldSel = view.state.selection.main
      const mapPos = (pos) => {
        if (pos <= prefix) return pos
        if (pos >= current.length - suffix) return Math.max(prefix, pos + (text.length - current.length))
        return Math.min(text.length, prefix + Math.max(0, pos - prefix))
      }
      view.dispatch({
        changes: { from: 0, to: current.length, insert: text },
        selection: { anchor: mapPos(oldSel.anchor), head: mapPos(oldSel.head) },
        annotations: ExternalSync.of(true),
      })
      if (previous !== text) closeCompletion(view)
    },
    setDisabled(next) {
      if (destroyed) return
      disabled = Boolean(next)
      view.dispatch({ effects: editableCompartment.reconfigure(editableExtensions(disabled)) })
      if (disabled) closeCompletion(view)
    },
    setLabel(nextLabel) {
      if (destroyed) return
      // Keep a static accessible label; updated through a fresh extension
      // only on explicit calls so ordinary renders remain cheap.
      view.dispatch({ effects: editableCompartment.reconfigure(editableExtensions(disabled)) })
    },
    focus() { if (!destroyed) view.focus() },
    destroy() {
      destroyed = true
      clearTimeout(autoTimer)
      view.destroy()
    },
  }
}

export const __editorTest = Object.freeze({ tokenizeSql, statementTokensAt, tableSources, findOne, resolveAlias, completionMatchScore })
