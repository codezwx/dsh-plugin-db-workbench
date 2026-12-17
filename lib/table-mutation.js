import { WorkbenchError, validationError } from './errors.js'
import { MAX_TABLE_COLUMNS, quoteTableIdentifier } from './table-query.js'

export const MAX_MUTATION_OPERATIONS = 200
export const MAX_MUTATION_COLUMNS = MAX_TABLE_COLUMNS
export const MAX_MUTATION_COLUMN_NAME_CHARS = 512
export const MAX_WIRE_TEXT_CHARS = 100_000
export const MAX_WIRE_NUMBER_CHARS = 1_000

const DIALECTS = new Set(['sqlite', 'mysql', 'postgres'])
const WIRE_KINDS = new Set(['null', 'default', 'text', 'number', 'boolean'])
const DECIMAL_RE = /^[+-]?[0-9]+(?:\.[0-9]+)?$/
const EXPANDABLE_DECIMAL_RE = /^[+-]?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/
const SQLITE_MIN_INT64 = -(1n << 63n)
const SQLITE_MAX_INT64 = (1n << 63n) - 1n

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function defineData(target, key, value) {
  // A real catalog column may be named "__proto__". Define it as an own data
  // property so neither validation nor SQL building can mutate a prototype.
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
}

function optionalColumnName(raw, field) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_MUTATION_COLUMN_NAME_CHARS || raw.includes('\0')) {
    throw validationError(`${field} is not a valid column identifier.`)
  }
  return raw
}

function normalizeWireValue(raw, field, { allowDefault = true, allowNull = true } = {}) {
  if (!isPlainObject(raw)) throw validationError(`${field} must be a wire value object.`)
  const keys = Object.keys(raw)
  const kind = raw.kind
  if (typeof kind !== 'string' || !WIRE_KINDS.has(kind)) throw validationError(`${field}.kind is invalid.`)
  if (kind === 'default' && !allowDefault) throw validationError(`${field} cannot be a default marker.`)
  if (kind === 'null' && !allowNull) throw validationError(`${field} cannot be null.`)
  if (kind === 'null' || kind === 'default') {
    if (keys.length !== 1) throw validationError(`${field} must contain only "kind" for ${kind}.`)
    return { kind }
  }
  if (keys.length !== 2 || !Object.hasOwn(raw, 'value')) {
    throw validationError(`${field} must contain exactly "kind" and "value".`)
  }
  const value = raw.value
  if (kind === 'text') {
    if (typeof value !== 'string' || value.length > MAX_WIRE_TEXT_CHARS) {
      throw validationError(`${field}.value must be a string of at most ${MAX_WIRE_TEXT_CHARS} characters.`)
    }
    return { kind, value }
  }
  if (kind === 'number') {
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_WIRE_NUMBER_CHARS || !DECIMAL_RE.test(value)) {
      throw validationError(`${field}.value must be a finite decimal string (optional sign, digits, optional fractional digits).`)
    }
    return { kind, value }
  }
  if (typeof value !== 'boolean') throw validationError(`${field}.value must be a boolean.`)
  return { kind, value }
}

function normalizeWireMap(raw, field, { minEntries, allowDefault, allowNull }) {
  if (!isPlainObject(raw)) throw validationError(`${field} must be an object.`)
  const names = Object.keys(raw)
  if (names.length < minEntries || names.length > MAX_MUTATION_COLUMNS) {
    throw validationError(`${field} must contain between ${minEntries} and ${MAX_MUTATION_COLUMNS} columns.`)
  }
  const normalized = {}
  for (const name of names) {
    optionalColumnName(name, `${field} column`)
    const value = normalizeWireValue(raw[name], `${field}.${name}`, { allowDefault, allowNull })
    defineData(normalized, name, value)
  }
  return normalized
}

/**
 * Exact decimal comparison key; null when the value is not a finite decimal.
 * Wire numbers are validated as plain decimal strings, while raw JavaScript
 * numbers (and numeric strings returned by some drivers) may use exponent
 * notation in String(value); those are expanded exactly without Number
 * arithmetic so a finite float such as 1e-7 or 1e21 never causes a false
 * conflict against the client's plain-decimal wire string.
 */
export function canonicalDecimal(value) {
  let text
  if (typeof value === 'bigint') text = value.toString()
  else if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    text = String(value)
  } else if (typeof value === 'string') text = value
  else return null
  if (!EXPANDABLE_DECIMAL_RE.test(text)) return null
  let negative = false
  if (text[0] === '+' || text[0] === '-') {
    negative = text[0] === '-'
    text = text.slice(1)
  }
  let exponent = 0
  const exponentIndex = text.search(/[eE]/)
  if (exponentIndex !== -1) {
    const exponentText = text.slice(exponentIndex + 1)
    if (!/^[+-]?[0-9]+$/.test(exponentText) || exponentText.replace(/^[+-]/, '').length > 5) return null
    exponent = Number(exponentText)
    if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 2_000) return null
    text = text.slice(0, exponentIndex)
  }
  const dot = text.indexOf('.')
  const integerDigits = dot === -1 ? text : text.slice(0, dot)
  const fractionDigits = dot === -1 ? '' : text.slice(dot + 1)
  let integer
  let fraction
  if (exponent === 0) {
    integer = integerDigits
    fraction = fractionDigits
  } else {
    const digits = integerDigits + fractionDigits
    const point = integerDigits.length + exponent
    if (point <= 0) {
      integer = '0'
      fraction = '0'.repeat(-point) + digits
    } else if (point >= digits.length) {
      integer = digits + '0'.repeat(point - digits.length)
      fraction = ''
    } else {
      integer = digits.slice(0, point)
      fraction = digits.slice(point)
    }
  }
  integer = integer.replace(/^0+(?=\d)/, '')
  fraction = fraction.replace(/0+$/, '')
  if (integer === '0' && fraction === '') negative = false
  return `${negative ? '-' : ''}${integer}${fraction === '' ? '' : `.${fraction}`}`
}

function canonicalWireValue(wire) {
  if (wire.kind === 'number') return { kind: 'number', value: canonicalDecimal(wire.value) }
  return { kind: wire.kind, value: wire.value }
}

function keyFingerprint(key) {
  const entries = Object.keys(key).sort().map((name) => [name, canonicalWireValue(key[name])])
  return JSON.stringify(entries)
}

/**
 * Strictly validate the table mutation operation list. Returns fresh normalized
 * objects containing only known fields and already-validated wire values.
 */
export function normalizeMutateOperations(value) {
  if (!Array.isArray(value)) throw validationError('operations must be an array.')
  if (value.length === 0 || value.length > MAX_MUTATION_OPERATIONS) {
    throw validationError(`operations must contain between 1 and ${MAX_MUTATION_OPERATIONS} operations.`)
  }
  const normalized = []
  const seenKeys = new Map()
  for (let index = 0; index < value.length; index++) {
    const raw = value[index]
    const field = `operations[${index}]`
    if (!isPlainObject(raw)) throw validationError(`${field} must be an object.`)
    const op = raw.op
    if (typeof op !== 'string' || !['insert', 'update', 'delete'].includes(op)) throw validationError(`${field}.op is invalid.`)
    const allowed = op === 'insert'
      ? ['op', 'values']
      : op === 'update' ? ['op', 'key', 'changes', 'original'] : ['op', 'key', 'original']
    for (const key of Object.keys(raw)) {
      if (!allowed.includes(key)) throw validationError(`Unexpected field "${key}" in ${field}.`)
    }
    if (op === 'insert') {
      const values = normalizeWireMap(raw.values, `${field}.values`, { minEntries: 0, allowDefault: true, allowNull: true })
      normalized.push({ op, values })
      continue
    }
    if (op === 'update') {
      const key = normalizeWireMap(raw.key, `${field}.key`, { minEntries: 1, allowDefault: false, allowNull: false })
      const changes = normalizeWireMap(raw.changes, `${field}.changes`, { minEntries: 1, allowDefault: true, allowNull: true })
      const original = normalizeWireMap(raw.original, `${field}.original`, { minEntries: 1, allowDefault: false, allowNull: true })
      const changeNames = Object.keys(changes).sort()
      const originalNames = Object.keys(original).sort()
      if (changeNames.length !== originalNames.length || changeNames.some((name, i) => name !== originalNames[i])) {
        throw validationError(`${field}.original must contain exactly the same columns as changes.`)
      }
      const fingerprint = keyFingerprint(key)
      if (seenKeys.has(fingerprint)) {
        throw validationError(`${field} targets the same row key as operations[${seenKeys.get(fingerprint)}].`)
      }
      seenKeys.set(fingerprint, index)
      normalized.push({ op, key, changes, original })
      continue
    }
    const key = normalizeWireMap(raw.key, `${field}.key`, { minEntries: 1, allowDefault: false, allowNull: false })
    const original = normalizeWireMap(raw.original, `${field}.original`, { minEntries: 0, allowDefault: false, allowNull: true })
    const fingerprint = keyFingerprint(key)
    if (seenKeys.has(fingerprint)) {
      throw validationError(`${field} targets the same row key as operations[${seenKeys.get(fingerprint)}].`)
    }
    seenKeys.set(fingerprint, index)
    normalized.push({ op, key, original })
  }
  return normalized
}

/**
 * Compare one raw driver value to a wire value without lossy coercion:
 * bigints and decimal strings compare by exact canonical decimal, booleans by
 * boolean identity, strings byte-for-byte (never trimmed/case-folded) and
 * NULL only to null. Date objects are deliberately rejected: pg parses
 * timestamps into millisecond JS Dates, which can silently lose microseconds,
 * so they cannot prove an exact original-row snapshot or key match.
 */
export function cellMatchesWire(driverValue, wire) {
  if (!wire || typeof wire !== 'object') return false
  if (wire.kind === 'null') return driverValue === null
  if (wire.kind === 'boolean') return typeof driverValue === 'boolean' && driverValue === wire.value
  if (wire.kind === 'text') {
    return typeof driverValue === 'string' && driverValue === wire.value
  }
  if (wire.kind === 'number') {
    let driverCanonical = null
    if (typeof driverValue === 'bigint') driverCanonical = canonicalDecimal(driverValue)
    else if (typeof driverValue === 'number') driverCanonical = canonicalDecimal(driverValue)
    else if (typeof driverValue === 'string') driverCanonical = canonicalDecimal(driverValue)
    else return false
    const wireCanonical = canonicalDecimal(wire.value)
    return driverCanonical !== null && wireCanonical !== null && driverCanonical === wireCanonical
  }
  return false
}

/** Convert one validated concrete wire value to a bound driver parameter. */
export function wireToParam(dialect, wire) {
  if (!DIALECTS.has(dialect)) throw new TypeError('Unknown SQL dialect.')
  if (!wire || typeof wire !== 'object') throw new TypeError('Invalid wire value.')
  if (wire.kind === 'null') return null
  if (wire.kind === 'text') return wire.value
  if (wire.kind === 'boolean') return dialect === 'sqlite' ? (wire.value ? 1 : 0) : wire.value
  if (wire.kind === 'number') {
    if (dialect === 'sqlite') {
      if (!wire.value.includes('.')) {
        try {
          const integer = BigInt(wire.value)
          if (integer >= SQLITE_MIN_INT64 && integer <= SQLITE_MAX_INT64) return integer
        } catch {
          // Fall through to exact decimal text; SQLite affinity decides storage.
        }
      }
      return wire.value
    }
    return wire.value
  }
  throw new TypeError('Default markers are omitted, not bound as parameters.')
}

function assertDialect(dialect) {
  if (!DIALECTS.has(dialect)) throw new TypeError('Unknown SQL dialect.')
}

function qualifiedTable(dialect, schema, table) {
  return `${quoteTableIdentifier(dialect, schema)}.${quoteTableIdentifier(dialect, table)}`
}

function addParam(dialect, params, wire) {
  params.push(wireToParam(dialect, wire))
  return dialect === 'postgres' ? `$${params.length}` : '?'
}

function keyPredicates(dialect, keyEntries, params) {
  if (!Array.isArray(keyEntries) || keyEntries.length === 0) throw new TypeError('A key is required.')
  return keyEntries.map(([name, wire]) => {
    if (!wire || wire.kind === 'null' || wire.kind === 'default') throw new TypeError('Key values must be concrete and non-null.')
    return `${quoteTableIdentifier(dialect, name)} = ${addParam(dialect, params, wire)}`
  })
}

export function buildInsertStatement(dialect, schema, table, entries) {
  assertDialect(dialect)
  const qualified = qualifiedTable(dialect, schema, table)
  if (!Array.isArray(entries) || entries.length === 0) {
    return {
      sql: dialect === 'mysql' ? `INSERT INTO ${qualified} () VALUES ()` : `INSERT INTO ${qualified} DEFAULT VALUES`,
      params: [],
    }
  }
  const params = []
  const columns = []
  const placeholders = []
  for (const entry of entries) {
    if (entry.value.kind === 'default') throw new TypeError('Default insert markers must be omitted before building SQL.')
    columns.push(quoteTableIdentifier(dialect, entry.name))
    placeholders.push(addParam(dialect, params, entry.value))
  }
  return { sql: `INSERT INTO ${qualified} (${columns.join(', ')}) VALUES (${placeholders.join(', ')})`, params }
}

export function buildSelectForUpdateStatement(dialect, schema, table, selectColumns, keyEntries) {
  assertDialect(dialect)
  if (!Array.isArray(selectColumns) || selectColumns.length === 0) throw new TypeError('At least one selected column is required.')
  const params = []
  const projection = selectColumns.map((name) => quoteTableIdentifier(dialect, name)).join(', ')
  const where = keyPredicates(dialect, keyEntries, params).join(' AND ')
  const sql = `SELECT ${projection} FROM ${qualifiedTable(dialect, schema, table)} WHERE ${where} LIMIT 2${dialect === 'sqlite' ? '' : ' FOR UPDATE'}`
  return { sql, params }
}

export function buildUpdateStatement(dialect, schema, table, changes, keyEntries) {
  assertDialect(dialect)
  if (!Array.isArray(changes) || changes.length === 0) throw new TypeError('At least one changed column is required.')
  const params = []
  const assignments = []
  for (const change of changes) {
    const column = quoteTableIdentifier(dialect, change.name)
    if (change.value.kind === 'default') {
      if (dialect === 'sqlite') throw new TypeError('SQLite does not support UPDATE ... SET column = DEFAULT.')
      assignments.push(`${column} = DEFAULT`)
    } else {
      assignments.push(`${column} = ${addParam(dialect, params, change.value)}`)
    }
  }
  const where = keyPredicates(dialect, keyEntries, params).join(' AND ')
  return { sql: `UPDATE ${qualifiedTable(dialect, schema, table)} SET ${assignments.join(', ')} WHERE ${where}`, params }
}

export function buildDeleteStatement(dialect, schema, table, keyEntries) {
  assertDialect(dialect)
  const params = []
  const where = keyPredicates(dialect, keyEntries, params).join(' AND ')
  return { sql: `DELETE FROM ${qualifiedTable(dialect, schema, table)} WHERE ${where}`, params }
}

function columnTypeOf(row) {
  const value = row.type !== undefined ? row.type : row.COLUMN_TYPE
  return value === null || value === undefined ? '' : String(value)
}

function mysqlGenerated(row) {
  const extra = String(row.extra ?? row.EXTRA ?? '').toUpperCase()
  const expression = row.generationExpression ?? row.GENERATION_EXPRESSION
  return /\b(VIRTUAL|STORED|PERSISTENT)\b/.test(extra)
    || (typeof expression === 'string' && expression.length > 0)
}

function pgGenerated(row) {
  if (typeof row.generated === 'boolean') return row.generated
  return (typeof row.attgenerated === 'string' && row.attgenerated.length > 0)
    || (typeof row.generated === 'string' && row.generated.length > 0 && row.generated !== 'f' && row.generated !== 'false')
}

function pgPkOrdinal(row) {
  if (Number.isInteger(row.pkOrd) && row.pkOrd > 0) return row.pkOrd
  if (typeof row.pkOrd === 'string' && /^[0-9]+$/.test(row.pkOrd) && Number(row.pkOrd) > 0) return Number(row.pkOrd)
  return 0
}

export function unsupportedEdit(reasonCode, {
  tableType = 'table', engine = null, transactional = false, columns = [], primaryKey = [],
} = {}) {
  return {
    supported: false,
    tableType,
    engine,
    transactional,
    canInsert: false,
    canUpdate: false,
    canDelete: false,
    reasonCode,
    columns,
    primaryKey,
  }
}

function editMetadata({
  tableType, engine, transactional, canInsert, canUpdate, canDelete, reasonCode, columns, primaryKey,
}) {
  return {
    supported: canInsert || canUpdate || canDelete,
    tableType,
    engine,
    transactional,
    canInsert,
    canUpdate,
    canDelete,
    reasonCode,
    columns,
    primaryKey,
  }
}

/**
 * Build the tableData.edit object from information_schema rows produced by
 * MYSQL_EDIT_COLUMNS_SQL (or equivalent test rows).
 */
export function buildMysqlEdit(rows) {
  const list = Array.isArray(rows) ? rows : []
  if (list.length === 0) return unsupportedEdit('EDIT_METADATA_UNAVAILABLE', { engine: null })
  const first = list[0] ?? {}
  const upperType = String(first.tableType ?? first.TABLE_TYPE ?? '').toUpperCase()
  const isView = upperType.includes('VIEW')
  const isBase = upperType === 'BASE TABLE'
  const rawEngineValue = first.engine !== undefined ? first.engine : first.ENGINE
  const rawEngine = rawEngineValue === null || rawEngineValue === undefined || rawEngineValue === '' ? null : String(rawEngineValue)
  const engine = rawEngine !== null && rawEngine.toLowerCase() === 'innodb' ? 'InnoDB' : rawEngine
  const tableType = isView ? 'view' : 'table'
  if (list.length > MAX_MUTATION_COLUMNS) {
    return unsupportedEdit('EDIT_TOO_WIDE', { tableType, engine, transactional: isBase && engine === 'InnoDB' })
  }
  // MySQL reports COLUMN_KEY='PRI' for UNIQUE NOT NULL columns too. Only a
  // real PRIMARY KEY row from information_schema.key_column_usage
  // (CONSTRAINT_NAME = 'PRIMARY', ordinal position within the key) counts.
  const pkOrdinals = list.map((row, index) => {
    const rawOrdinal = row.pkOrd !== undefined ? row.pkOrd : row.PK_ORDINAL
    if (rawOrdinal !== undefined && rawOrdinal !== null) {
      const ordinal = Number(rawOrdinal)
      return Number.isFinite(ordinal) && ordinal > 0 ? Math.trunc(ordinal) : 0
    }
    return row.primaryKey === true ? MAX_MUTATION_COLUMNS + index + 1 : 0
  })
  const columns = list.map((row, index) => {
    const extra = String(row.extra ?? row.EXTRA ?? '').toUpperCase()
    const rawDefault = row.columnDefault !== undefined ? row.columnDefault : row.COLUMN_DEFAULT
    return {
      name: String(row.name !== undefined ? row.name : row.COLUMN_NAME),
      type: columnTypeOf(row),
      nullable: row.nullable === 'YES' || row.nullable === true,
      primaryKey: pkOrdinals[index] > 0,
      generated: mysqlGenerated(row),
      hasDefault: (rawDefault !== null && rawDefault !== undefined)
        || /DEFAULT_GENERATED/.test(extra) || /AUTO_INCREMENT/.test(extra),
    }
  })
  const pkPairs = []
  for (let index = 0; index < list.length; index++) {
    if (pkOrdinals[index] > 0) pkPairs.push([pkOrdinals[index], columns[index].name])
  }
  pkPairs.sort((a, b) => a[0] - b[0])
  const primaryKey = pkPairs.map((pair) => pair[1])
  if (!isBase) {
    if (isView) {
      return unsupportedEdit('EDIT_VIEW_READ_ONLY', { tableType: 'view', engine: null, transactional: false, columns, primaryKey: [] })
    }
    return unsupportedEdit('EDIT_NOT_BASE_TABLE', { tableType: 'table', engine, transactional: false, columns, primaryKey: [] })
  }
  if (columns.length === 0) return unsupportedEdit('EDIT_METADATA_UNAVAILABLE', { tableType: 'table', engine, transactional: false })
  if (engine === null || engine.toLowerCase() !== 'innodb') {
    return unsupportedEdit('EDIT_NON_TRANSACTIONAL', { tableType: 'table', engine, transactional: false, columns, primaryKey })
  }
  return editMetadata({
    tableType: 'table', engine: 'InnoDB', transactional: true,
    canInsert: true, canUpdate: primaryKey.length > 0, canDelete: primaryKey.length > 0,
    reasonCode: primaryKey.length > 0 ? null : 'EDIT_NO_PRIMARY_KEY', columns, primaryKey,
  })
}

/**
 * Build tableData.edit from PG_EDIT_SQL rows: relkind on every row, nullable
 * attribute fields (zero-column relations have a row with name = null),
 * pkOrd from pg_index key positions only (INCLUDE columns excluded).
 */
export function buildPostgresEdit(rows) {
  const list = Array.isArray(rows) ? rows : []
  if (list.length === 0) return unsupportedEdit('EDIT_METADATA_UNAVAILABLE', { tableType: 'table', engine: 'postgresql' })
  const relkind = String(list[0]?.relkind ?? '').toLowerCase()
  const tableType = ({ r: 'table', p: 'partitioned_table', v: 'view', m: 'materialized_view', f: 'foreign_table' })[relkind] ?? 'table'
  const isBase = relkind === 'r' || relkind === 'p'
  const rawColumns = list.filter((row) => row && row.name !== null && row.name !== undefined)
  if (rawColumns.length > MAX_MUTATION_COLUMNS) {
    return unsupportedEdit('EDIT_TOO_WIDE', { tableType, engine: 'postgresql', transactional: isBase })
  }
  const ordinals = rawColumns.map((row) => pgPkOrdinal(row))
  const columns = rawColumns.map((row, index) => {
    const primaryKey = ordinals[index] > 0 || row.primaryKey === true
    return {
      name: String(row.name),
      type: columnTypeOf(row),
      nullable: row.nullable === true,
      primaryKey,
      generated: pgGenerated(row),
      hasDefault: row.hasdef === true || row.hasDefault === true
        || row.identity === true || (typeof row.identity === 'string' && row.identity.length > 0),
    }
  })
  const pkPairs = []
  for (let index = 0; index < rawColumns.length; index++) {
    const row = rawColumns[index]
    const ordinal = ordinals[index] > 0 ? ordinals[index] : (row.primaryKey === true ? MAX_MUTATION_COLUMNS + index + 1 : 0)
    if (ordinal > 0) pkPairs.push([ordinal, columns[index].name])
  }
  pkPairs.sort((a, b) => a[0] - b[0])
  const primaryKey = isBase ? pkPairs.map((pair) => pair[1]) : []
  if (!isBase) {
    const reason = relkind === 'v' || relkind === 'm' ? 'EDIT_VIEW_READ_ONLY' : 'EDIT_NOT_BASE_TABLE'
    return unsupportedEdit(reason, { tableType, engine: 'postgresql', transactional: false, columns, primaryKey: [] })
  }
  if (columns.length === 0) return unsupportedEdit('EDIT_METADATA_UNAVAILABLE', { tableType, engine: 'postgresql', transactional: true })
  return editMetadata({
    tableType, engine: 'postgresql', transactional: true,
    canInsert: true, canUpdate: primaryKey.length > 0, canDelete: primaryKey.length > 0,
    reasonCode: primaryKey.length > 0 ? null : 'EDIT_NO_PRIMARY_KEY', columns, primaryKey,
  })
}

export function buildSqliteEdit(entry, rows) {
  const list = Array.isArray(rows) ? rows : []
  if (!entry || typeof entry !== 'object') return unsupportedEdit('EDIT_METADATA_UNAVAILABLE', { tableType: 'table', engine: 'sqlite' })
  const rawType = String(entry.type ?? '').toLowerCase()
  const sql = typeof entry.sql === 'string' ? entry.sql : ''
  const isView = rawType === 'view'
  const isVirtual = rawType === 'table' && /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(sql)
  const realRows = list.filter((row) => row && Number(row.hidden ?? 0) !== 1)
  if (realRows.length > MAX_MUTATION_COLUMNS) {
    return unsupportedEdit('EDIT_TOO_WIDE', { tableType: isView ? 'view' : 'table', engine: 'sqlite', transactional: false })
  }
  const declaredPkCount = realRows.filter((row) => Number(row.pk ?? 0) > 0).length
  const columns = realRows.map((row) => {
    const pk = Number(row.pk ?? 0)
    const hidden = Number(row.hidden ?? 0)
    const notNull = Number(row.notNull !== undefined ? row.notNull : (row.notnull !== undefined ? row.notnull : row['notnull'] ?? 0))
    const rawDefault = row.dfltValue !== undefined ? row.dfltValue : row.dflt_value
    const type = row.type === null || row.type === undefined ? '' : String(row.type)
    const integerRowidAlias = pk > 0 && declaredPkCount === 1 && type.trim().toUpperCase() === 'INTEGER'
    return {
      name: String(row.name),
      type,
      nullable: notNull === 0,
      primaryKey: pk > 0,
      generated: hidden === 2 || hidden === 3,
      hasDefault: (rawDefault !== null && rawDefault !== undefined) || integerRowidAlias,
    }
  })
  const pkPairs = []
  for (let index = 0; index < realRows.length; index++) {
    const pk = Number(realRows[index].pk ?? 0)
    if (pk > 0) pkPairs.push([pk, columns[index].name])
  }
  pkPairs.sort((a, b) => a[0] - b[0])
  const primaryKey = pkPairs.map((pair) => pair[1])
  if (isView) return unsupportedEdit('EDIT_VIEW_READ_ONLY', { tableType: 'view', engine: 'sqlite', transactional: false, columns, primaryKey: [] })
  if (isVirtual) return unsupportedEdit('EDIT_NOT_BASE_TABLE', { tableType: 'virtual_table', engine: 'sqlite', transactional: false, columns, primaryKey: [] })
  if (rawType !== 'table') return unsupportedEdit('EDIT_NOT_BASE_TABLE', { tableType: 'table', engine: 'sqlite', transactional: false, columns, primaryKey: [] })
  if (columns.length === 0) return unsupportedEdit('EDIT_METADATA_UNAVAILABLE', { tableType: 'table', engine: 'sqlite', transactional: false })
  return editMetadata({
    tableType: 'table', engine: 'sqlite', transactional: true,
    canInsert: true, canUpdate: primaryKey.length > 0, canDelete: primaryKey.length > 0,
    reasonCode: primaryKey.length > 0 ? null : 'EDIT_NO_PRIMARY_KEY', columns, primaryKey,
  })
}

function unsupportedError(reason, message, extra = {}) {
  return new WorkbenchError('EDIT_UNSUPPORTED', message, { status: 409, details: { reason, ...extra } })
}

function editReasonMessage(reason) {
  switch (reason) {
    case 'EDIT_VIEW_READ_ONLY': return 'Views and materialized views are read-only.'
    case 'EDIT_NOT_BASE_TABLE': return 'Only ordinary base tables can be edited.'
    case 'EDIT_NON_TRANSACTIONAL': return 'The table uses a non-transactional storage engine and is read-only.'
    case 'EDIT_TOO_WIDE':
    case 'EDIT_METADATA_UNAVAILABLE': return 'This table cannot be edited because its complete column metadata is unavailable or exceeds the edit limit.'
    default: return 'This table cannot be edited.'
  }
}

/**
 * Validate operations against real catalog metadata and turn them into fully
 * determined, position-addressed statements. Runs inside the transaction
 * before any DML; every failure is a known EDIT_UNSUPPORTED (no effects).
 */
export function prepareMutationOperations(edit, operations, dialect) {
  assertDialect(dialect)
  if (!edit || edit.supported !== true) {
    const reason = edit?.reasonCode && String(edit.reasonCode).startsWith('EDIT_') ? edit.reasonCode : 'EDIT_METADATA_UNAVAILABLE'
    throw unsupportedError(reason, editReasonMessage(reason))
  }
  if (!Array.isArray(edit.columns) || edit.columns.length === 0 || edit.columns.length > MAX_MUTATION_COLUMNS || !Array.isArray(edit.primaryKey)) {
    throw unsupportedError('EDIT_METADATA_UNAVAILABLE', editReasonMessage('EDIT_METADATA_UNAVAILABLE'))
  }
  const columnMap = new Map()
  for (const column of edit.columns) columnMap.set(column.name, column)
  if (edit.primaryKey.some((name) => !columnMap.has(name))) {
    throw unsupportedError('EDIT_METADATA_UNAVAILABLE', editReasonMessage('EDIT_METADATA_UNAVAILABLE'))
  }
  const primaryKey = [...edit.primaryKey]
  const primaryKeySet = new Set(primaryKey)
  const prepared = []
  for (let index = 0; index < operations.length; index++) {
    const op = operations[index]
    const context = { operationIndex: index, op: op.op }
    if (op.op === 'insert') {
      const entries = []
      for (const name of Object.keys(op.values)) {
        const column = columnMap.get(name)
        if (!column) throw unsupportedError('EDIT_UNKNOWN_COLUMN', `Unknown column "${name}" for insert.`, { ...context, column: name })
        if (column.generated) throw unsupportedError('EDIT_GENERATED_COLUMN', `Generated column "${name}" cannot be written.`, { ...context, column: name })
        const value = op.values[name]
        if (value.kind !== 'default') entries.push({ name, value })
      }
      prepared.push({ op: 'insert', operationIndex: index, entries })
      continue
    }
    const keyNames = Object.keys(op.key)
    if (primaryKey.length === 0) {
      throw unsupportedError('EDIT_NO_PRIMARY_KEY', 'This table has no declared primary key; update and delete require one.', context)
    }
    if (keyNames.length !== primaryKey.length || primaryKey.some((name) => !Object.hasOwn(op.key, name))) {
      throw unsupportedError('EDIT_KEY_MISMATCH', 'The row key must contain exactly the table primary key columns.', { ...context, expected: primaryKey })
    }
    const keyEntries = primaryKey.map((name) => [name, op.key[name]])
    if (op.op === 'update') {
      const changes = []
      const originalForChanges = []
      for (const name of Object.keys(op.changes)) {
        const column = columnMap.get(name)
        if (!column) throw unsupportedError('EDIT_UNKNOWN_COLUMN', `Unknown column "${name}" for update.`, { ...context, column: name })
        if (primaryKeySet.has(name) || column.primaryKey) {
          throw unsupportedError('EDIT_PRIMARY_KEY_READONLY', `Primary key column "${name}" cannot be changed.`, { ...context, column: name })
        }
        if (column.generated) throw unsupportedError('EDIT_GENERATED_COLUMN', `Generated column "${name}" cannot be written.`, { ...context, column: name })
        const value = op.changes[name]
        if (value.kind === 'default' && dialect === 'sqlite') {
          throw unsupportedError('EDIT_DEFAULT_UNSUPPORTED', 'SQLite does not support updating a column to its DEFAULT value.', { ...context, column: name })
        }
        changes.push({ name, value })
        originalForChanges.push(op.original[name])
      }
      prepared.push({
        op: 'update', operationIndex: index, keyEntries, changes, originalForChanges,
        selectColumns: [...primaryKey, ...changes.map((change) => change.name)],
      })
      continue
    }
    const required = edit.columns.filter((column) => !column.generated).map((column) => column.name)
    const requiredSet = new Set(required)
    const supplied = Object.keys(op.original)
    const suppliedSet = new Set(supplied)
    if (supplied.length !== required.length || required.some((name) => !suppliedSet.has(name))) {
      const missing = required.filter((name) => !suppliedSet.has(name)).slice(0, 32)
      const unexpected = supplied.filter((name) => !requiredSet.has(name)).slice(0, 32)
      throw unsupportedError('EDIT_ORIGINAL_MISMATCH', 'Delete original must contain exactly every non-generated table column.', { ...context, missing, unexpected })
    }
    prepared.push({
      op: 'delete', operationIndex: index, keyEntries,
      selectColumns: required,
      originalValues: required.map((name) => op.original[name]),
    })
  }
  return prepared
}

export class MutationOutcomeError extends WorkbenchError {
  constructor(code, message, { status = 409, details = undefined } = {}) {
    super(code, message, { status, details })
    this.name = 'MutationOutcomeError'
  }
}

const CONFLICT_MESSAGES = Object.freeze({
  row_missing: 'The row no longer exists.',
  value_changed: 'The row changed since it was loaded.',
  not_unique: 'The row key did not identify exactly one row.',
  affected_rows: 'The database did not apply exactly the expected number of rows.',
})

export function conflictError(index, op, reason) {
  return new MutationOutcomeError('EDIT_CONFLICT', CONFLICT_MESSAGES[reason] ?? 'The table changed concurrently.', {
    status: 409,
    details: { operationIndex: index, op, reason },
  })
}

export function failureResult(code, message, status, details) {
  return { mutationError: { code, message, status, details } }
}

export function outcomeUnknownResult({ commitAttempted, progress = null, includeProgress = false } = {}) {
  const details = {}
  if (includeProgress && progress && Number.isInteger(progress.index) && progress.index >= 0) {
    details.operationIndex = progress.index
    details.op = progress.op
  }
  details.commitAttempted = Boolean(commitAttempted)
  details.mayHaveCommitted = true
  return failureResult('EDIT_OUTCOME_UNKNOWN', 'The transaction outcome is unknown; changes may or may not have been committed.', 503, details)
}

export function driverErrorDetails(error, progress, rolledBack) {
  const details = {}
  if (progress && Number.isInteger(progress.index) && progress.index >= 0) {
    details.operationIndex = progress.index
    details.op = progress.op
  }
  let sqlState
  if (typeof error?.sqlState === 'string' && error.sqlState.length > 0) sqlState = error.sqlState
  else if (typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code)) sqlState = error.code
  if (sqlState) details.sqlState = sqlState
  let driverCode
  if (typeof error?.errno === 'number' || typeof error?.errno === 'string') driverCode = String(error.errno)
  else if (typeof error?.errcode === 'number') driverCode = String(error.errcode)
  else if (typeof error?.code === 'string' && error.code.length > 0 && error.code.length <= 64) driverCode = error.code
  if (driverCode) details.driverCode = driverCode
  if (typeof error?.constraint === 'string' && error.constraint.length > 0 && error.constraint.length <= 128) details.constraint = error.constraint
  details.rolledBack = rolledBack
  return details
}

/**
 * Settle an error raised after BEGIN. Never claims a rollback that was not
 * confirmed; a failed/ambiguous COMMIT is always EDIT_OUTCOME_UNKNOWN.
 */
export async function settleMutationFailure(error, { rollback, commitAttempted = false, progress = null }) {
  if (commitAttempted) return outcomeUnknownResult({ commitAttempted: true })
  let rolledBack = false
  try {
    await rollback()
    rolledBack = true
  } catch {
    rolledBack = false
  }
  if (!rolledBack) return outcomeUnknownResult({ commitAttempted: false, progress, includeProgress: true })
  if (error instanceof WorkbenchError) {
    const details = { ...(error.details && typeof error.details === 'object' ? error.details : {}), rolledBack: true }
    const status = Number.isInteger(error.status) ? error.status : 409
    return failureResult(error.code, error.message, status, details)
  }
  return failureResult(
    'EDIT_CONSTRAINT',
    'The database rejected the change because of a constraint or data error.',
    409,
    driverErrorDetails(error, progress, true),
  )
}

/**
 * Apply catalog-prepared operations strictly in request order. The adapter
 * provides selectForUpdate/insert/update/delete and must enforce row locking
 * (FOR UPDATE where supported). Any mismatch throws a conflict that the
 * caller rolls back before reporting.
 */
export async function applyPreparedOperations(dialect, prepared, adapter, progress = { index: -1, op: null }) {
  assertDialect(dialect)
  const applied = { inserted: 0, updated: 0, deleted: 0 }
  for (let index = 0; index < prepared.length; index++) {
    const op = prepared[index]
    progress.index = index
    progress.op = op.op
    const conflict = (reason) => { throw conflictError(index, op.op, reason) }
    if (op.op === 'insert') {
      const affected = await adapter.insert(op)
      if (affected !== 1) conflict('affected_rows')
      applied.inserted++
      continue
    }
    if (op.op === 'update') {
      const rows = await adapter.selectForUpdate(op.selectColumns, op.keyEntries)
      if (!Array.isArray(rows) || rows.length === 0) conflict('row_missing')
      if (rows.length > 1) conflict('not_unique')
      const row = rows[0]
      if (!Array.isArray(row) || row.length !== op.selectColumns.length) {
        throw new Error('The locked row has an unexpected result shape.')
      }
      const pkCount = op.keyEntries.length
      for (let k = 0; k < pkCount; k++) {
        if (!cellMatchesWire(row[k], op.keyEntries[k][1])) conflict('value_changed')
      }
      for (let c = 0; c < op.changes.length; c++) {
        if (!cellMatchesWire(row[pkCount + c], op.originalForChanges[c])) conflict('value_changed')
      }
      const affected = await adapter.update(op)
      if (dialect === 'mysql') {
        if (affected !== 0 && affected !== 1) conflict('affected_rows')
      } else if (affected !== 1) {
        conflict('affected_rows')
      }
      applied.updated++
      continue
    }
    const rows = await adapter.selectForUpdate(op.selectColumns, op.keyEntries)
    if (!Array.isArray(rows) || rows.length === 0) conflict('row_missing')
    if (rows.length > 1) conflict('not_unique')
    const row = rows[0]
    if (!Array.isArray(row) || row.length !== op.selectColumns.length) {
      throw new Error('The locked row has an unexpected result shape.')
    }
    for (let c = 0; c < op.selectColumns.length; c++) {
      if (!cellMatchesWire(row[c], op.originalValues[c])) conflict('value_changed')
    }
    const affected = await adapter.delete(op)
    if (affected !== 1) conflict('affected_rows')
    applied.deleted++
  }
  return applied
}
