import assert from 'node:assert/strict'
import test from 'node:test'
import {
  WIRE_NULL, WIRE_DEFAULT, emptyTableEdit, wireFromResultCell, wireFromInput, normalizeNumericString,
  numberToPlainString, rowIdentity, captureRowOriginal, canEditExistingCell, applyLocalCellEdit,
  stageRowDelete, stageRowInsert, setInsertCell, removeInsertRow, undoCell, undoRow, pendingSummary,
  toMutationOperations, markCommitUnknown, isLosslessCellTag, keyToken,
} from '../src/table-editor.js'

const makeTable = () => {
  const columns = [
    { name: 'tenant', type: 'bigint', nullable: false, primaryKey: true, generated: false },
    { name: 'id', type: 'bigint', nullable: false, primaryKey: true, generated: false },
    { name: 'name', type: 'varchar(100)', nullable: false, primaryKey: false, generated: false },
    { name: 'note', type: 'text', nullable: true, primaryKey: false, generated: false },
    { name: 'amount', type: 'numeric(30,4)', nullable: true, primaryKey: false, generated: false },
    { name: 'flag', type: 'boolean', nullable: true, primaryKey: false, generated: false },
    { name: 'lower_name', type: 'text', nullable: true, primaryKey: false, generated: true },
    { name: 'blob_col', type: 'blob', nullable: true, primaryKey: false, generated: false },
  ]
  const edit = { supported: true, tableType: 'table', transactional: true, canInsert: true, canUpdate: true, canDelete: true, primaryKey: ['tenant', 'id'], columns }
  const result = {
    columns: columns.map((column) => ({ name: column.name })),
    rows: [
      ['9007199254740993001', '9007199254740993999', 'Alice', '', '1234567890123456789012345678.9000', true, 'alice', '0x00 [BLOB 1 bytes]'],
      ['9007199254740993001', '9007199254740993002', null, null, '1.0000', false, null, null],
    ],
    cellMeta: [
      ['b', 'b', 's', 's', 's', 'o', 's', 'a'],
      ['b', 'b', null, null, 's', 'o', null, null],
    ],
    truncatedCells: 0,
  }
  return { edit, result, columns }
}

test('wire values preserve exact decimal/bigint/null/empty/default and typed input validation', () => {
  assert.equal(normalizeNumericString('+00012.34000'), '12.34')
  assert.equal(normalizeNumericString('-000.00'), '0')
  assert.equal(normalizeNumericString('1e5'), null)
  assert.equal(numberToPlainString(1e-7), '0.0000001')
  assert.equal(numberToPlainString(1e21), '1000000000000000000000')
  assert.equal(numberToPlainString(-1.25e-6), '-0.00000125')
  const { columns, result } = makeTable()
  assert.deepEqual(wireFromResultCell('9007199254740993999', 'b', columns[1], 'postgres'), { kind: 'number', value: '9007199254740993999' })
  assert.deepEqual(wireFromResultCell('1234567890123456789012345678.9000', 's', columns[4], 'mysql'), { kind: 'number', value: '1234567890123456789012345678.9' })
  assert.deepEqual(wireFromResultCell('', 's', columns[3], 'postgres'), { kind: 'text', value: '' })
  assert.deepEqual(wireFromResultCell(null, null, columns[3], 'postgres'), WIRE_NULL)
  assert.deepEqual(wireFromResultCell(true, 'o', columns[5], 'postgres'), { kind: 'boolean', value: true })
  assert.equal(wireFromResultCell('12:00:00.123456', 'd', columns[3], 'postgres'), null)
  assert.equal(isLosslessCellTag('d'), false)
  assert.equal(isLosslessCellTag('j'), false)
  assert.deepEqual(wireFromInput(columns[4], '99999999999999999999999999999.00010', 'mysql').wire, { kind: 'number', value: '99999999999999999999999999999.0001' })
  assert.equal(wireFromInput(columns[4], '1e4', 'mysql').ok, false)
  assert.equal(wireFromInput(columns[4], '', 'mysql', { forInsert: true }).wire, WIRE_DEFAULT)
  assert.deepEqual(wireFromInput(columns[5], 'TRUE', 'postgres').wire, { kind: 'boolean', value: true })
  assert.equal(wireFromInput(columns[5], '1', 'postgres').ok, false)
  assert.deepEqual(wireFromInput(columns[3], '', 'mysql', { forInsert: true }).wire, { kind: 'text', value: '' })
  assert.deepEqual(wireFromInput(columns[3], '', 'mysql').wire, { kind: 'text', value: '' })
  result.rows[0][3]
})

test('row identity uses complete composite primary key and rejects hidden/null/lossy keys and lossy edit cells', () => {
  const { edit, result, columns } = makeTable()
  const identity = rowIdentity(result, 0, edit, columns, 'mysql')
  assert.equal(identity.ok, true)
  assert.deepEqual(JSON.parse(JSON.stringify(identity.key)), { tenant: { kind: 'number', value: '9007199254740993001' }, id: { kind: 'number', value: '9007199254740993999' } })
  assert.equal(identity.token, keyToken(edit.primaryKey, identity.key))
  assert.equal(rowIdentity(result, 1, { ...edit, primaryKey: ['tenant', 'missing'] }, columns, 'mysql').reasonKey, 'editHiddenPrimaryKey')
  assert.equal(rowIdentity(result, 1, { ...edit, primaryKey: ['tenant', 'note'] }, columns, 'mysql').reasonKey, 'editNullPrimaryKey')
  const lossyKey = { ...result, cellMeta: result.cellMeta.map((row) => [...row]) }
  lossyKey.cellMeta[0][1] = 'a'
  assert.equal(rowIdentity(lossyKey, 0, edit, columns, 'mysql').reasonKey, 'editLossyPrimaryKey')
  const note = canEditExistingCell(result, 0, edit, columns, 'name', 'mysql')
  assert.equal(note.ok, true)
  assert.equal(note.originalWire.value, 'Alice')
  assert.equal(canEditExistingCell(result, 0, edit, columns, 'lower_name', 'mysql').reasonKey, 'editGeneratedColumn')
  assert.equal(canEditExistingCell(result, 0, edit, columns, 'id', 'mysql').reasonKey, 'editPrimaryKeyReadOnly')
  assert.equal(canEditExistingCell(result, 0, edit, columns, 'blob_col', 'mysql').reasonKey, 'editLossyCell')
  assert.equal(canEditExistingCell(result, 0, { ...edit, supported: false, reasonCode: 'EDIT_VIEW_READ_ONLY', canUpdate: false }, columns, 'name', 'mysql').ok, false)
  const capture = captureRowOriginal(result, 0, edit, columns, 'mysql')
  assert.equal(capture.ok, false) // BLOB preview prevents full-row delete protection
  assert.equal(capture.reasonKey, 'editLossyCell')
  const losslessColumns = columns.filter((column) => column.name !== 'blob_col')
  const capture2 = captureRowOriginal(result, 1, edit, losslessColumns, 'postgres')
  assert.equal(capture2.ok, true)
  assert.deepEqual(capture2.original.note, WIRE_NULL)
  assert.deepEqual(capture2.original.flag, { kind: 'boolean', value: false })
  assert.equal(Object.hasOwn(capture2.original, 'lower_name'), false)
  const hiddenProjection = {
    ...result,
    columns: result.columns.filter((column) => column.name !== 'name'),
    rows: result.rows.map((row) => row.filter((_, index) => columns[index].name !== 'name')),
    cellMeta: result.cellMeta.map((row) => row.filter((_, index) => columns[index].name !== 'name')),
  }
  assert.equal(captureRowOriginal(hiddenProjection, 1, edit, columns, 'mysql').reasonKey, 'editHiddenColumn')
})

test('staging merges cells, is immutable, keeps first concurrency baseline and treats dangerous column names safely', () => {
  const { edit, result, columns } = makeTable()
  const identity = rowIdentity(result, 0, edit, columns, 'mysql')
  const base = emptyTableEdit()
  const originalName = { kind: 'text', value: 'Alice' }
  const first = applyLocalCellEdit(base, identity, 'name', originalName, { kind: 'text', value: 'Bob' })
  assert.equal(pendingSummary(base).pending, 0)
  assert.equal(pendingSummary(first).updates, 1)
  const snapshotFirst = first.updates[identity.token]
  const second = applyLocalCellEdit(first, identity, 'name', originalName, { kind: 'text', value: 'Carol' })
  assert.equal(snapshotFirst.changes.name.value, 'Bob', 'earlier snapshot must not be mutated')
  assert.equal(second.updates[identity.token].changes.name.value, 'Carol')
  assert.equal(second.updates[identity.token].original.name.value, 'Alice')
  // Refresh showed a new current value (Dave), but the first captured baseline remains Alice.
  const third = applyLocalCellEdit(second, identity, 'name', { kind: 'text', value: 'Dave' }, { kind: 'text', value: 'Dave' })
  assert.equal(Object.hasOwn(third.updates[identity.token].changes, 'name'), true)
  assert.equal(third.updates[identity.token].changes.name.value, 'Dave')
  assert.equal(third.updates[identity.token].original.name.value, 'Alice')
  const fourth = applyLocalCellEdit(third, identity, 'name', { kind: 'text', value: 'Dave' }, { kind: 'text', value: 'Carol' })
  assert.equal(fourth.updates[identity.token].original.name.value, 'Alice')
  const reverted = applyLocalCellEdit(fourth, identity, 'name', { kind: 'text', value: 'Dave' }, { kind: 'text', value: 'Alice' })
  assert.equal(Object.hasOwn(reverted.updates, identity.token), false)
  const dangerous = applyLocalCellEdit(base, identity, '__proto__', { kind: 'text', value: 'old' }, { kind: 'text', value: 'new' })
  assert.equal(Object.hasOwn(dangerous.updates[identity.token].changes, '__proto__'), true)
  assert.equal(dangerous.updates[identity.token].changes.__proto__.value, 'new')
  assert.equal(({}).polluted, undefined)
  const ctor = applyLocalCellEdit(dangerous, identity, 'constructor', { kind: 'text', value: 'a' }, { kind: 'text', value: 'b' })
  assert.equal(Object.hasOwn(ctor.updates[identity.token].changes, 'constructor'), true)
})

test('inserts distinguish default/null/empty, cancel on delete, and mutations serialize deletes before updates and inserts', () => {
  const { edit, result, columns } = makeTable()
  const identity = rowIdentity(result, 0, edit, columns, 'mysql')
  let state = emptyTableEdit()
  state = stageRowInsert(state, 'new-1')
  state = setInsertCell(state, 'new-1', 'name', { kind: 'text', value: 'Dana' })
  state = setInsertCell(state, 'new-1', 'note', WIRE_NULL)
  state = setInsertCell(state, 'new-1', 'amount', { kind: 'text', value: '' })
  state = setInsertCell(state, 'new-1', 'flag', { kind: 'text', value: '' })
  state = setInsertCell(state, 'new-1', 'name', WIRE_DEFAULT)
  assert.deepEqual(Object.keys(state.inserts[0].values).sort(), ['amount', 'flag', 'note'])
  assert.deepEqual(state.inserts[0].values.note, WIRE_NULL)
  let removed = removeInsertRow(state, 'new-1')
  assert.equal(pendingSummary(removed).pending, 0)
  assert.equal(toMutationOperations(state)[0].op, 'insert')
  // Delete old row, update another row and add a new row in the same unit of work.
  const identity2 = rowIdentity(result, 1, edit, columns.filter((column) => column.name !== 'blob_col'), 'mysql')
  let mixed = applyLocalCellEdit(emptyTableEdit(), { token: identity2.token, key: identity2.key }, 'amount', { kind: 'number', value: '1' }, { kind: 'number', value: '2' })
  mixed = stageRowInsert(mixed, 'new-2')
  mixed = setInsertCell(mixed, 'new-2', 'name', { kind: 'text', value: 'Eve' })
  mixed = stageRowDelete(mixed, identity, { name: { kind: 'text', value: 'Alice' } })
  assert.deepEqual(pendingSummary(mixed), { updates: 1, inserts: 1, deletes: 1, pending: 3 })
  const ops = toMutationOperations(mixed)
  assert.deepEqual(ops.map((op) => op.op), ['delete', 'update', 'insert'])
  assert.deepEqual(Object.keys(ops[1].changes), ['amount'])
  assert.equal(ops[2].values.name.value, 'Eve')
})

test('undo selected semantics: delete preserves earlier edits, cell restores row, full-row undo removes all', () => {
  const { edit, result, columns } = makeTable()
  const identity = rowIdentity(result, 0, edit, columns.filter((column) => column.name !== 'blob_col'), 'mysql')
  const rowRef = { kind: 'existing', token: identity.token, key: identity.key }
  let state = applyLocalCellEdit(emptyTableEdit(), rowRef, 'name', { kind: 'text', value: 'Alice' }, { kind: 'text', value: 'Bob' })
  state = applyLocalCellEdit(state, rowRef, 'note', { kind: 'text', value: '' }, { kind: 'text', value: 'hello' })
  state = stageRowDelete(state, identity, { name: { kind: 'text', value: 'Alice' } })
  let afterCellUndo = undoCell(state, rowRef, 'name')
  assert.equal(Object.hasOwn(afterCellUndo.deletes, identity.token), false)
  assert.equal(Object.keys(afterCellUndo.updates[identity.token].changes).length, 2)
  afterCellUndo = undoCell(afterCellUndo, rowRef, 'name')
  assert.equal(Object.hasOwn(afterCellUndo.updates[identity.token].changes, 'name'), false)
  afterCellUndo = undoCell(afterCellUndo, rowRef, 'note')
  assert.equal(Object.hasOwn(afterCellUndo.updates, identity.token), false)
  const restoredAll = undoRow(state, rowRef)
  assert.equal(pendingSummary(restoredAll).pending, 0)
  let inserted = setInsertCell(stageRowInsert(emptyTableEdit(), 'n'), 'n', 'name', { kind: 'text', value: 'x' })
  inserted = undoCell(inserted, { kind: 'insert', id: 'n' }, 'name')
  assert.equal(Object.keys(inserted.inserts[0].values).length, 0)
  inserted = setInsertCell(inserted, 'n', 'name', { kind: 'text', value: 'x' })
  inserted = undoRow(inserted, { kind: 'insert', id: 'n' })
  assert.equal(inserted.inserts.length, 0)
  assert.equal(markCommitUnknown(stageRowInsert(emptyTableEdit(), 'u'), true).unknown, true)
})
