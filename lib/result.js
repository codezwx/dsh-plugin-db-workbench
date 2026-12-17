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
 * Convert one driver value into a JSON-safe grid cell. NULL stays JavaScript
 * null so the client can distinguish it from the literal string "NULL".
 */
export function normalizeCell(value, scratch = { truncated: 0 }, limit = MAX_CELL_CHARS) {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') {
    const result = clip(value, limit)
    if (result.truncated) scratch.truncated++
    return result.text
  }
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
  if (typeof value === 'bigint') {
    // node:sqlite with setReadBigInts(true) returns every INTEGER as bigint.
    // Keep safe integers as JSON numbers; preserve wider identifiers losslessly.
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : value.toString()
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString()
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    const preview = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      .subarray(0, 64).toString('hex')
    return `0x${preview}${value.byteLength > 64 ? '…' : ''} [BLOB ${value.byteLength} bytes]`
  }
  try {
    const json = JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item)
    const result = clip(json === undefined ? String(value) : json, Math.min(limit, MAX_OBJECT_CHARS))
    if (result.truncated) scratch.truncated++
    return result.text
  } catch {
    return '[unprintable value]'
  }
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
    let bytes
    let rowScratch
    for (;;) {
      rowScratch = { truncated: 0 }
      normalized = rawRow.map((value) => normalizeCell(value, rowScratch, cellLimit))
      bytes = byteLength(normalized) + 1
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
    usedBytes += bytes
  }

  const computed = {
    columns,
    rows,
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
