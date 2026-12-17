export const MAX_CELL_CHARS = 32_768
export const MAX_RESULT_COLUMNS = 512
export const MAX_RESULT_BYTES = 4 * 1024 * 1024
export const MAX_IPC_MESSAGE_BYTES = 5 * 1024 * 1024
const MAX_COLUMN_NAME_CHARS = 512
const MAX_OBJECT_CHARS = 4_096
const RESULT_OVERHEAD_BYTES = 16 * 1024

function clip(value, limit) {
  if (value.length <= limit) return { text: value, truncated: false }
  return { text: value.slice(0, limit) + '…', truncated: true }
}

/**
 * Convert one driver value into a JSON-safe grid cell and a compact cell-kind
 * tag. Tags describe the *delivered* cell (rows[r][c]) without changing its
 * display value:
 *   's' unmodified string                  't' clipped string (lossy)
 *   'n' finite number                      'b' bigint rendered as string
 *   'o' boolean                            'd' Date rendered as ISO string
 *   'a' bytes rendered as a BLOB preview   'j' object/array rendered as JSON text
 *   'x' unprintable/non-finite placeholder (or null in cellMeta for a SQL NULL)
 * BLOB previews and 'j' text can be lossy at the transport bounds; extractors
 * that need exact values should refuse lossy cells rather than guessing.
 */
function normalizeCellWithMeta(value, scratch = { truncated: 0 }, limit = MAX_CELL_CHARS) {
  if (value === null || value === undefined) return { value: null, tag: null }
  if (typeof value === 'string') {
    if (value.length <= limit) return { value, tag: 's' }
    scratch.truncated++
    return { value: value.slice(0, limit) + '…', tag: 't' }
  }
  if (typeof value === 'boolean') return { value, tag: 'o' }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? { value, tag: 'n' } : { value: String(value), tag: 'x' }
  }
  if (typeof value === 'bigint') {
    // node:sqlite with setReadBigInts(true) returns every INTEGER as bigint.
    // Keep safe integers as JSON numbers; preserve wider identifiers losslessly.
    if (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return { value: Number(value), tag: 'n' }
    }
    return { value: value.toString(), tag: 'b' }
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? { value: 'Invalid Date', tag: 'x' }
      : { value: value.toISOString(), tag: 'd' }
  }
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    const preview = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      .subarray(0, 64).toString('hex')
    return {
      value: `0x${preview}${value.byteLength > 64 ? '…' : ''} [BLOB ${value.byteLength} bytes]`,
      tag: 'a',
    }
  }
  try {
    const json = JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item)
    if (json === undefined) return { value: String(value), tag: 'x' }
    const clipLimit = Math.min(limit, MAX_OBJECT_CHARS)
    if (json.length <= clipLimit) return { value: json, tag: 'j' }
    scratch.truncated++
    return { value: json.slice(0, clipLimit) + '…', tag: 'j' }
  } catch {
    return { value: '[unprintable value]', tag: 'x' }
  }
}

/**
 * Convert one driver value into a JSON-safe grid cell. NULL stays JavaScript
 * null so the client can distinguish it from the literal string "NULL".
 */
export function normalizeCell(value, scratch = { truncated: 0 }, limit = MAX_CELL_CHARS) {
  return normalizeCellWithMeta(value, scratch, limit).value
}

export function columnsFromNames(names) {
  if (!Array.isArray(names)) throw new TypeError('Column names must be an array.')
  if (names.length > MAX_RESULT_COLUMNS) {
    throw Object.assign(new Error(`Result has more than ${MAX_RESULT_COLUMNS} columns.`), { code: 'RESULT_TOO_WIDE' })
  }
  return names.map((raw, index) => {
    const name = typeof raw === 'string' && raw !== '' ? raw : `column_${index + 1}`
    return { name: name.length > MAX_COLUMN_NAME_CHARS ? name.slice(0, MAX_COLUMN_NAME_CHARS) + '…' : name }
  })
}

const byteLength = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8')

/**
 * Bound each displayed cell and the complete serialized result. Rows are added
 * in order until the byte budget would be exceeded; a first row that is too
 * wide is re-clipped so at least one useful row fits. `truncated` is true for
 * row-count, byte-budget or cell-clipping limits.
 */
export function resultFromArrays(columnNames, rawRows, { maxRows, durationMs, extra = {} }) {
  const columns = columnsFromNames(columnNames)
  const scratch = { truncated: 0 }
  const rows = []
  const cellMeta = []
  let usedBytes = RESULT_OVERHEAD_BYTES + byteLength(columns)
  let rowOrByteTruncated = false
  let byteBudgetHit = false

  for (const rawRow of rawRows) {
    if (rows.length >= maxRows) {
      rowOrByteTruncated = true
      break
    }
    const available = MAX_RESULT_BYTES - usedBytes
    if (available <= 0) {
      rowOrByteTruncated = true
      byteBudgetHit = true
      break
    }
    let cellLimit = MAX_CELL_CHARS
    let normalized
    let tags
    let bytes
    let rowScratch
    for (;;) {
      rowScratch = { truncated: 0 }
      normalized = new Array(rawRow.length)
      tags = new Array(rawRow.length)
      for (let column = 0; column < rawRow.length; column++) {
        const cell = normalizeCellWithMeta(rawRow[column], rowScratch, cellLimit)
        normalized[column] = cell.value
        tags[column] = cell.tag
      }
      // cellMeta travels with the result over IPC/HTTP too, so count its
      // compact tags in the aggregate byte budget before accepting a row.
      bytes = byteLength(normalized) + byteLength(tags) + 1
      if (bytes <= available || cellLimit <= 64) break
      cellLimit = Math.max(64, Math.floor(cellLimit / 2))
    }
    if (bytes > available) {
      rowOrByteTruncated = true
      byteBudgetHit = true
      break
    }
    scratch.truncated += rowScratch.truncated
    rows.push(normalized)
    cellMeta.push(tags)
    usedBytes += bytes
  }

  const computed = {
    columns,
    rows,
    cellMeta,
    rowCount: rows.length,
    truncated: rowOrByteTruncated || scratch.truncated > 0,
    rowTruncated: rowOrByteTruncated,
    truncatedCells: scratch.truncated,
    byteTruncated: byteBudgetHit,
    durationMs: Math.max(0, Math.round(durationMs)),
    estimatedBytes: usedBytes,
  }
  // Explicit computed fields win; extra may only add descriptive metadata.
  return { ...extra, ...computed }
}
