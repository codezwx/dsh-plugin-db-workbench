// Pure client-side staging model for editable table-data grids. All values
// crossing the API boundary are tagged wire values; no SQL is built here.

export const WIRE_NULL = Object.freeze({ kind: 'null' })
export const WIRE_DEFAULT = Object.freeze({ kind: 'default' })

function safeRecord() {
  return Object.create(null)
}

function copyRecord(source) {
  const target = safeRecord()
  if (source) for (const key of Object.keys(source)) target[key] = source[key]
  return target
}

export function emptyTableEdit() {
  return { updates: safeRecord(), inserts: [], deletes: safeRecord(), unknown: false }
}

export function cloneTableEdit(edit) {
  const source = edit || emptyTableEdit()
  const updates = safeRecord()
  for (const token of Object.keys(source.updates || {})) {
    const draft = source.updates[token]
    updates[token] = {
      key: copyRecord(draft?.key),
      changes: copyRecord(draft?.changes),
      original: copyRecord(draft?.original),
    }
  }
  const deletes = safeRecord()
  for (const token of Object.keys(source.deletes || {})) {
    const draft = source.deletes[token]
    deletes[token] = { key: copyRecord(draft?.key), original: copyRecord(draft?.original) }
  }
  return {
    updates,
    inserts: (source.inserts || []).map((entry) => ({ id: entry.id, values: copyRecord(entry.values) })),
    deletes,
    unknown: Boolean(source.unknown),
  }
}

export function isBooleanColumn(type) {
  const base = String(type || '').trim().toLowerCase().replace(/\(.*\)/, '').trim()
  return base === 'bool' || base === 'boolean'
}

export function isNumericColumn(type, kind = 'mysql') {
  const raw = String(type || '').trim().toLowerCase()
  if (!raw) return false
  if (kind === 'sqlite') {
    if (/int/.test(raw)) return true
    if (/char|clob|text|blob/.test(raw)) return false
    if (/real|floa|doub/.test(raw)) return true
    return true // NUMERIC affinity (including BOOLEAN/DATE declarations in SQLite)
  }
  const base = raw.replace(/\(.*\)/, '').replace(/\b(?:unsigned|zerofill)\b/g, '').trim()
  return new Set([
    'tinyint', 'smallint', 'mediumint', 'int', 'integer', 'bigint', 'year',
    'int2', 'int4', 'int8', 'serial', 'serial2', 'serial4', 'serial8', 'bigserial', 'smallserial',
    'decimal', 'numeric', 'dec', 'fixed', 'float', 'float4', 'float8', 'real', 'double', 'double precision',
  ]).has(base)
}

/** Normalize a finite decimal string without using JS floating point. */
export function normalizeNumericString(value) {
  let text = String(value).trim()
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null
  let sign = ''
  if (text[0] === '+' || text[0] === '-') {
    if (text[0] === '-') sign = '-'
    text = text.slice(1)
  }
  let [whole = '', fraction = ''] = text.split('.')
  whole = whole.replace(/^0+(?=\d)/, '') || '0'
  fraction = fraction.replace(/0+$/, '')
  if (whole === '0' && fraction === '') return '0'
  return sign + whole + (fraction ? '.' + fraction : '')
}

/** Convert a finite JS number to a plain decimal string (expand exponent). */
export function numberToPlainString(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const text = String(value)
  if (!/e/i.test(text)) return normalizeNumericString(text)
  const [mantissa, exponentText] = text.toLowerCase().split('e')
  const exponent = Number(exponentText)
  const negative = mantissa.startsWith('-')
  const unsigned = negative ? mantissa.slice(1) : mantissa
  const [whole, fraction = ''] = unsigned.split('.')
  const digits = whole + fraction
  const point = whole.length + exponent
  let result
  if (point <= 0) result = '0.' + '0'.repeat(-point) + digits
  else if (point >= digits.length) result = digits + '0'.repeat(point - digits.length)
  else result = digits.slice(0, point) + '.' + digits.slice(point)
  return normalizeNumericString((negative ? '-' : '') + result)
}

export function normalizeWire(wire) {
  if (!wire || typeof wire !== 'object') return null
  if (wire.kind === 'null') return WIRE_NULL
  if (wire.kind === 'default') return WIRE_DEFAULT
  if (wire.kind === 'text' && typeof wire.value === 'string') return { kind: 'text', value: wire.value }
  if (wire.kind === 'boolean' && typeof wire.value === 'boolean') return { kind: 'boolean', value: wire.value }
  if (wire.kind === 'number' && typeof wire.value === 'string') {
    const normalized = normalizeNumericString(wire.value)
    if (normalized !== null) return { kind: 'number', value: normalized }
  }
  return null
}

export function wireEqual(left, right) {
  const a = normalizeWire(left)
  const b = normalizeWire(right)
  if (!a || !b || a.kind !== b.kind) return false
  if (a.kind === 'null' || a.kind === 'default') return true
  return a.value === b.value
}

export function isLosslessCellTag(tag) {
  // null tag is a SQL NULL; a/t/j/x are previews or lossy serializations.
  // 'd' is a JS Date rendered to millisecond ISO text; it cannot preserve
  // PostgreSQL microsecond values, so it is deliberately not an editable,
  // identity or delete-protection snapshot. Date/time columns returned as
  // exact strings ('s', e.g. MySQL dateStrings/SQLite) remain editable.
  return tag === null || tag === undefined || tag === 's' || tag === 'n' || tag === 'b' || tag === 'o'
}

/** Convert a delivered grid cell into an exact wire representation. */
export function wireFromResultCell(value, tag, column = {}, kind = 'mysql') {
  if (value === null || value === undefined) return isLosslessCellTag(tag) ? WIRE_NULL : null
  if (!isLosslessCellTag(tag)) return null
  if (isBooleanColumn(column.type)) {
    if (typeof value === 'boolean') return { kind: 'boolean', value }
    if (value === 't' || value === 'true' || value === 1 || value === '1') return { kind: 'boolean', value: true }
    if (value === 'f' || value === 'false' || value === 0 || value === '0') return { kind: 'boolean', value: false }
  }
  if (typeof value === 'boolean') return { kind: 'boolean', value }
  if (tag === 'b') {
    const normalized = normalizeNumericString(String(value))
    return normalized === null ? null : { kind: 'number', value: normalized }
  }
  if (tag === 'n' || typeof value === 'number') {
    const plain = numberToPlainString(typeof value === 'number' ? value : Number(value))
    return plain === null ? null : { kind: 'number', value: plain }
  }
  if (isNumericColumn(column.type, kind)) {
    const normalized = normalizeNumericString(String(value))
    if (normalized !== null) return { kind: 'number', value: normalized }
  }
  return { kind: 'text', value: String(value) }
}

/** Convert user input for a column into a wire value. */
export function wireFromInput(column, text, kind = 'mysql', { forInsert = false } = {}) {
  const raw = String(text ?? '')
  if (isBooleanColumn(column.type)) {
    const lower = raw.trim().toLowerCase()
    if (lower === '' && forInsert) return { ok: true, wire: WIRE_DEFAULT }
    if (lower === 'true' || lower === 't') return { ok: true, wire: { kind: 'boolean', value: true } }
    if (lower === 'false' || lower === 'f') return { ok: true, wire: { kind: 'boolean', value: false } }
    return { ok: false, errorKey: 'editInvalidBoolean' }
  }
  if (isNumericColumn(column.type, kind)) {
    const trimmed = raw.trim()
    if (trimmed === '' && forInsert) return { ok: true, wire: WIRE_DEFAULT }
    const normalized = normalizeNumericString(trimmed)
    if (normalized === null) return { ok: false, errorKey: 'editInvalidNumber' }
    return { ok: true, wire: { kind: 'number', value: normalized } }
  }
  return { ok: true, wire: { kind: 'text', value: raw } }
}

export function wireToEditorText(wire) {
  if (!wire || wire.kind === 'null' || wire.kind === 'default') return ''
  if (wire.kind === 'boolean') return wire.value ? 'true' : 'false'
  return String(wire.value)
}

/** Compute the canonical primary-key identity for a delivered result row. */
export function rowIdentity(result, rowIndex, editMeta, columnsMeta, kind = 'mysql') {
  const primaryKey = Array.isArray(editMeta?.primaryKey) ? editMeta.primaryKey : []
  if (primaryKey.length === 0) return { ok: false, reasonKey: 'editNoPrimaryKey' }
  const byName = new Map((columnsMeta || []).map((column) => [column.name, column]))
  const key = safeRecord()
  for (const name of primaryKey) {
    const index = result.columns.findIndex((column) => column.name === name)
    if (index < 0) return { ok: false, reasonKey: 'editHiddenPrimaryKey' }
    const value = result.rows[rowIndex]?.[index]
    const tag = result.cellMeta?.[rowIndex]?.[index] ?? null
    if (value === null || value === undefined) return { ok: false, reasonKey: 'editNullPrimaryKey' }
    if (!isLosslessCellTag(tag)) return { ok: false, reasonKey: 'editLossyPrimaryKey' }
    const column = byName.get(name) || result.columns[index] || { name }
    const wire = wireFromResultCell(value, tag, column, kind)
    if (!wire || wire.kind === 'null' || wire.kind === 'default') return { ok: false, reasonKey: 'editInvalidPrimaryKey' }
    key[name] = wire
  }
  return { ok: true, key, token: keyToken(primaryKey, key) }
}

export function keyToken(primaryKey, key) {
  return JSON.stringify((primaryKey || []).map((name) => [name, normalizeWire(key?.[name])]))
}

export function captureRowOriginal(result, rowIndex, editMeta, columnsMeta, kind = 'mysql') {
  const byName = new Map((columnsMeta || []).map((column) => [column.name, column]))
  const original = safeRecord()
  for (const column of columnsMeta || []) {
    if (column.generated === true) continue
    const index = result.columns.findIndex((entry) => entry.name === column.name)
    if (index < 0) return { ok: false, reasonKey: 'editHiddenColumn', column: column.name }
    const value = result.rows[rowIndex]?.[index]
    const tag = result.cellMeta?.[rowIndex]?.[index] ?? null
    if (!isLosslessCellTag(tag)) return { ok: false, reasonKey: 'editLossyCell', column: column.name }
    const wire = wireFromResultCell(value, tag, byName.get(column.name) || column, kind)
    if (!wire) return { ok: false, reasonKey: 'editLossyCell', column: column.name }
    original[column.name] = wire
  }
  return { ok: true, original }
}

export function cellOriginalWire(result, rowIndex, editMeta, columnsMeta, columnName, kind = 'mysql') {
  const columns = columnsMeta || []
  const column = columns.find((entry) => entry.name === columnName)
  if (!column) return null
  const index = result.columns.findIndex((entry) => entry.name === columnName)
  if (index < 0) return null
  const tag = result.cellMeta?.[rowIndex]?.[index] ?? null
  return wireFromResultCell(result.rows[rowIndex]?.[index], tag, column, kind)
}

export function canEditExistingCell(result, rowIndex, editMeta, columnsMeta, columnName, kind = 'mysql') {
  const column = (columnsMeta || []).find((entry) => entry.name === columnName)
  if (!editMeta?.supported || !editMeta?.canUpdate) return { ok: false, reasonKey: editMeta?.reasonCode || 'editUnsupported' }
  if (!column) return { ok: false, reasonKey: 'editUnknownColumn' }
  if (column.generated === true) return { ok: false, reasonKey: 'editGeneratedColumn' }
  if (column.primaryKey === true) return { ok: false, reasonKey: 'editPrimaryKeyReadOnly' }
  const identity = rowIdentity(result, rowIndex, editMeta, columnsMeta, kind)
  if (!identity.ok) return identity
  const tag = result.cellMeta?.[rowIndex]?.[result.columns.findIndex((entry) => entry.name === columnName)] ?? null
  if (!isLosslessCellTag(tag)) return { ok: false, reasonKey: 'editLossyCell' }
  const originalWire = cellOriginalWire(result, rowIndex, editMeta, columnsMeta, columnName, kind)
  if (!originalWire) return { ok: false, reasonKey: 'editLossyCell' }
  return { ok: true, identity, originalWire, column }
}

function tableEditClone(edit) {
  return edit ? cloneTableEdit(edit) : emptyTableEdit()
}

export function applyLocalCellEdit(edit, identity, columnName, originalWire, newWire) {
  const next = tableEditClone(edit)
  const value = normalizeWire(newWire)
  if (!value) return next
  const base = normalizeWire(originalWire)
  const draft = next.updates[identity.token] || { key: copyRecord(identity.key), changes: safeRecord(), original: safeRecord() }
  // The first captured original for a cell is its concurrency baseline. A
  // later refresh must not replace it or silently drop the existing draft.
  const effectiveBase = Object.hasOwn(draft.original, columnName) ? normalizeWire(draft.original[columnName]) : base
  if (effectiveBase && wireEqual(effectiveBase, value)) {
    delete draft.changes[columnName]
    delete draft.original[columnName]
  } else {
    if (!Object.hasOwn(draft.original, columnName)) draft.original[columnName] = effectiveBase || base
    draft.changes[columnName] = value
  }
  if (Object.keys(draft.changes).length === 0) delete next.updates[identity.token]
  else next.updates[identity.token] = draft
  return next
}

export function stageRowDelete(edit, identity, original) {
  const next = tableEditClone(edit)
  next.deletes[identity.token] = { key: copyRecord(identity.key), original: copyRecord(original) }
  return next
}

export function undoRowDelete(edit, token) {
  const next = tableEditClone(edit)
  delete next.deletes[token]
  return next
}

export function stageRowInsert(edit, id) {
  const next = tableEditClone(edit)
  if (!next.inserts.some((entry) => entry.id === id)) next.inserts.push({ id, values: safeRecord() })
  return next
}

export function setInsertCell(edit, id, columnName, wire) {
  const next = tableEditClone(edit)
  const draft = next.inserts.find((entry) => entry.id === id)
  if (!draft) return next
  const value = normalizeWire(wire)
  if (!value || value.kind === 'default') delete draft.values[columnName]
  else draft.values[columnName] = value
  return next
}

export function removeInsertRow(edit, id) {
  const next = tableEditClone(edit)
  next.inserts = next.inserts.filter((entry) => entry.id !== id)
  return next
}

export function undoCell(edit, rowRef, columnName) {
  const next = tableEditClone(edit)
  if (rowRef.kind === 'insert') return setInsertCell(next, rowRef.id, columnName, WIRE_DEFAULT)
  if (next.deletes[rowRef.token]) {
    delete next.deletes[rowRef.token]
    return next
  }
  const draft = next.updates[rowRef.token]
  if (draft) {
    delete draft.changes[columnName]
    delete draft.original[columnName]
    if (Object.keys(draft.changes).length === 0) delete next.updates[rowRef.token]
  }
  return next
}

export function undoRow(edit, rowRef) {
  const next = tableEditClone(edit)
  if (rowRef.kind === 'insert') return removeInsertRow(next, rowRef.id)
  if (next.deletes[rowRef.token]) {
    delete next.deletes[rowRef.token]
    delete next.updates[rowRef.token]
    return next
  }
  delete next.updates[rowRef.token]
  return next
}

export function clearTableEdit() {
  return emptyTableEdit()
}

export function markCommitUnknown(edit, unknown = true) {
  const next = tableEditClone(edit)
  next.unknown = Boolean(unknown)
  return next
}

export function pendingSummary(edit) {
  const source = edit || emptyTableEdit()
  const deleteTokens = new Set(Object.keys(source.deletes || {}))
  let updates = 0
  for (const token of Object.keys(source.updates || {})) {
    if (!deleteTokens.has(token)) updates++
  }
  const deletes = deleteTokens.size
  const inserts = source.inserts?.length || 0
  return { updates, inserts, deletes, pending: updates + inserts + deletes }
}

export function toMutationOperations(edit) {
  const source = edit || emptyTableEdit()
  const operations = []
  // Deletes precede inserts so replacing a just-deleted row (including its
  // unique/PK values) works in one transaction. Deletes also precede updates
  // so a unique value freed by deletion can be reused in the same batch.
  for (const draft of Object.values(source.deletes || {})) {
    operations.push({ op: 'delete', key: copyRecord(draft.key), original: copyRecord(draft.original) })
  }
  for (const [token, draft] of Object.entries(source.updates || {})) {
    if (source.deletes?.[token]) continue
    if (!draft || Object.keys(draft.changes || {}).length === 0) continue
    operations.push({ op: 'update', key: copyRecord(draft.key), changes: copyRecord(draft.changes), original: copyRecord(draft.original) })
  }
  for (const insert of source.inserts || []) {
    operations.push({ op: 'insert', values: copyRecord(insert.values) })
  }
  return operations
}

/** Whether the table has unsaved edits in any workspace table bucket. */
export function totalPendingWorkspace(editsByTable) {
  let total = 0
  for (const edit of Object.values(editsByTable || {})) total += pendingSummary(edit).pending
  return total
}
