import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

function loadClient() {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  let definition = null
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
    TextEncoder,
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.equal(definition.id, 'dsh-plugin-db-workbench')
  const React = {
    Fragment: Symbol.for('react.fragment'),
    createElement(type, props, ...children) { return { type, props: props || {}, children } },
    useEffect() {},
    useId() { return ':r0:' },
    useRef(value) { return { current: value } },
    useState(value) { return [value, () => {}] },
    useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
    useMemo(fn) { return fn() },
    useCallback(fn) { return fn },
  }
  const plugin = definition.factory((name) => {
    assert.equal(name, 'react')
    return React
  })
  return { plugin, source }
}

test('client registers left main plus optional official rightbar tab and no synthetic session action', () => {
  const { plugin } = loadClient()
  assert.deepEqual(Array.from(plugin.inject), ['slots', 'locale', 'layout'])
  assert.equal(JSON.stringify(plugin.meta()), JSON.stringify({ stylesheets: {} }))
  const registrations = []
  const dictionaries = []
  const rightTabs = []
  let rightDependencies = null
  const ctx = {}
  ctx.effect = (fn) => { fn() }
  ctx.locale = {
    register(namespace, value) { dictionaries.push({ namespace, value }); return () => {} },
    bind(namespace) { return (key) => dictionaries.find((entry) => entry.namespace === namespace).value.zh[key] ?? key },
  }
  ctx.slots = {
    inject(name, callback) { callback() },
    register(options, component) { registrations.push({ options, component }); return () => {} },
  }
  ctx.inject = (deps, callback) => {
    rightDependencies = Array.from(deps)
    callback({
      ...ctx,
      sidebarRightTabs: { register(definition) { rightTabs.push(definition); return () => {} } },
    })
  }
  plugin.apply(ctx)
  assert.equal(dictionaries.length, 1)
  assert.equal(dictionaries[0].namespace, 'dbWorkbench')
  assert.deepEqual(rightDependencies, ['sidebarRightTabs'])
  assert.deepEqual(registrations.map((entry) => entry.options.name), ['main', 'sidebar.panellist', 'sidebar.right.pane.tab'])
  const [main, panel, rightBody] = registrations
  assert.equal(JSON.stringify(main.options), JSON.stringify({ name: 'main', key: 'db-workbench', locale: 'dbWorkbench' }))
  assert.equal(typeof main.component, 'function')
  assert.equal(panel.options.id, 'db-workbench')
  assert.equal(panel.options.order, 21)
  assert.equal(panel.options.label(), '数据库工作台')
  const panelIcon = panel.component()
  assert.equal(panelIcon.type, 'span')
  assert.equal(panelIcon.props['aria-hidden'], 'true')
  assert.equal(rightBody.options.name, 'sidebar.right.pane.tab')
  assert.equal(rightBody.options.key, 'dsh-plugin-db-workbench/rightbar')
  assert.equal(rightBody.options.locale, 'dbWorkbench')
  assert.equal(typeof rightBody.component, 'function')
  assert.equal(rightTabs.length, 1)
  const definition = rightTabs[0]
  assert.equal(definition.id, 'dsh-plugin-db-workbench/rightbar')
  assert.equal(definition.kind, 'db-workbench')
  assert.equal(definition.title(), '数据库工作台')
  assert.equal(definition.priority, 'extension')
  assert.equal(definition.multiple, false)
  assert.equal(definition.guide.length, 1)
  assert.equal(definition.guide[0].id, 'db-workbench-guide')
  assert.equal(definition.guide[0].order, 40)
  assert.equal(definition.guide[0].title(), '数据库工作台')
  assert.equal(definition.guide[0].description(), dictionaries[0].value.zh.rightbarDescription)
  assert.equal(typeof definition.guide[0].icon, 'function')
  assert.equal(registrations.some((entry) => entry.options.name === 'sidebar.session.action'), false)

  // A shell without the right service (or with a pending ctx.inject) still
  // receives the native left navigation and keyed main panel.
  const fallback = []
  const plain = {
    effect(fn) { fn() },
    locale: ctx.locale,
    slots: { inject(name, callback) { callback() }, register(options) { fallback.push(options.name); return () => {} } },
    inject() { /* service pending indefinitely */ },
  }
  plugin.apply(plain)
  assert.deepEqual(fallback, ['main', 'sidebar.panellist'])
})

test('client dictionaries have exact key parity, interpolate safely, and include required dialog hints', () => {
  const { plugin, source } = loadClient()
  const { zh, en } = plugin.__test
  assert.equal(typeof zh, 'object')
  assert.deepEqual(Array.from(Object.keys(zh)), Array.from(Object.keys(en)))
  assert.ok(Object.keys(zh).length >= 200)
  for (const key of Object.keys(zh)) {
    assert.equal(typeof zh[key], 'string', key)
    assert.equal(typeof en[key], 'string', key)
    assert.ok(zh[key].length > 0 && en[key].length > 0, key)
    assert.equal((zh[key].match(/\{\w+\}/g) || []).sort().join(','), (en[key].match(/\{\w+\}/g) || []).sort().join(','), `placeholder parity ${key}`)
  }
  for (const key of [
    'credentialRebindHint', 'catalogIdle', 'fieldClearPassword', 'testSuccess', 'exportCsv', 'copy', 'truncatedCells',
    'rightbarDescription', 'fieldInitialDatabase', 'fieldGuideDatabase', 'initialDatabaseHint', 'guideDatabaseHint',
    'databasesLoading', 'databasesFailed', 'searchDatabases', 'databasePageSummary', 'objectsLoading', 'columnsLoading',
    'sqlContext', 'completionError', 'editorCompletionHint', 'error.DB_NO_DATABASE_SELECTED',
  ]) assert.ok(key in zh, key)
  assert.equal('readOnly' in zh, false)
  assert.equal('readOnlyBoundaryNote' in zh, false)
  assert.equal('error.READ_ONLY_DENIED' in zh, false)
  assert.match(zh.executionNote, /自动提交/)
  assert.match(en.executionNote, /autocommit/i)
  assert.equal('quickOpen' in zh, false)
  assert.equal('quickLabel' in zh, false)
  const clientSource = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8')
  const editorSource = readFileSync(new URL('../src/editor.js', import.meta.url), 'utf8')
  assert.equal(clientSource.includes('sameCredentialScope'), true)
  assert.equal(clientSource.includes("connection.kind !== 'sqlite'"), true)
  assert.equal(clientSource.includes('_stable'), true)
  assert.equal(clientSource.includes('restoreCanceledShared'), true)
  assert.equal(/dbw-quick-entry|dbw-quick-rail|sidebar\.session\.action|QuickEntry|function QuickWithLocale/.test(clientSource), false)
  assert.equal(/function MainPage\(|function SourceTree\(/.test(clientSource), false)
  assert.equal(/dbw-readonly-badge|READ_ONLY_DENIED|只读查询|只读 SQL|readOnlyBoundaryNote/.test(clientSource), false)
  // No DOM injection or hardcoded color literals in our authored modules.
  for (const authored of [clientSource, editorSource]) {
    assert.equal(/dangerouslySetInnerHTML|insertAdjacentHTML|document\.write/.test(authored), false)
    assert.equal(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/.test(authored), false)
  }
  const cssVars = [...new Set([...clientSource.matchAll(/var\((--[a-z0-9-]+)/g)].map((match) => match[1]))]
  const allowedDsh = new Set([
    '--dsw-alias-border-l2', '--dsw-alias-bg-layer-1', '--dsw-alias-label-primary', '--dsw-alias-brand-primary',
    '--dsw-alias-bg-base', '--dsw-alias-bg-layer-2', '--dsw-alias-border-l1', '--dsw-alias-label-secondary',
    '--dsw-alias-state-error-primary', '--dsw-alias-state-success-primary', '--dsw-alias-state-warn-primary',
    '--dsh-frame-top-clearance',
  ])
  for (const name of cssVars) assert.ok(allowedDsh.has(name) || name.startsWith('--dbw-'), `unexpected color/token variable ${name}`)
  assert.match(clientSource, /\.dbw-root,\s*\.dbw-modal-backdrop,\s*\.dbw-menu-layer\s*\{/)
  for (const action of [
    'actionNewConsole', 'actionOpenSqlFile', 'actionRefreshConnection', 'actionRefreshDatabase', 'actionRefreshSchema',
    'actionViewDdl', 'actionCopyDdl', 'actionCopyQualifiedName', 'actionGenerateSelect', 'actionGenerateCreateTable',
    'actionGenerateCreateView', 'actionGenerateDropTable', 'onOpenRoutine', 'onContextMenu: buildContextMenu',
  ]) assert.ok(clientSource.includes(action), action)
  // Regression: left-clicking a table/view expands it and requests its columns
  // through the shared identity-keyed cache; idle never masquerades as loading.
  const openTableSource = clientSource.slice(clientSource.indexOf('function openTable('), clientSource.indexOf('function retryMeta('))
  assert.match(openTableSource, /ensureColumnsShared\(wsId, connection\.id, database, schemaName, table\.name\)/)
  assert.match(openTableSource, /bottomNow\.status === 'loading'/)
  const idleSource = clientSource.slice(clientSource.indexOf('const renderMetaState ='), clientSource.indexOf('const renderObjectGroups ='))
  const idleBlock = idleSource.slice(0, idleSource.indexOf("if (entry.status === 'loading')"))
  assert.ok(idleBlock.includes("entry.status === 'idle'"))
  assert.equal(idleBlock.includes('dbw-spin'), false)
})

test('CSV/TSV exports guard spreadsheet formulas for database strings but not real numeric types', () => {
  const { plugin } = loadClient()
  const { buildCsv, buildTsv, csvField, tsvField, zh, en, cellText, countNulls, limitGridRows, safeFilenamePart, connectionSummary, catalogTableCount } = plugin.__test
  for (const value of ['=1+1', '+cmd', '-2+1', '@SUM(A1)', '\tlead', '\rlead']) {
    const expectedCsv = value.includes('\r') ? '"' + "'" + value + '"' : "'" + value
    assert.equal(csvField(value), expectedCsv, `CSV formula guard ${JSON.stringify(value)}`)
    assert.equal(tsvField(value).startsWith("'"), true, `TSV formula guard ${JSON.stringify(value)}`)
  }
  assert.equal(csvField(-42), '-42')
  assert.equal(csvField(0), '0')
  assert.equal(csvField(1.25), '1.25')
  assert.equal(csvField(null), '')
  assert.equal(csvField(undefined), '')
  assert.equal(csvField(''), '')
  assert.equal(csvField('a,b'), '"a,b"')
  assert.equal(csvField('a"b'), '"a""b"')
  assert.equal(csvField('a\nb'), '"a\nb"')
  assert.equal(csvField(true), 'true')
  assert.equal(csvField(false), 'false')
  assert.equal(tsvField('a\tb\nc\rd'), 'a b c d')
  assert.equal(tsvField('=SUM(A1)\tmore'), "'=SUM(A1) more")
  assert.equal(tsvField(null), '')
  assert.equal(tsvField(7), '7')

  const columns = ['=header', 'n', 'empty', 'text']
  const columnDefs = columns.map((name) => ({ name }))
  const rows = [['=1+1', -3, null, 'a\tb'], ['+cmd', 0, '', 'line1\nline2']]
  const csv = buildCsv(columnDefs, rows)
  assert.equal(csv.charCodeAt(0), 0xfeff)
  const lines = csv.slice(1).split('\r\n')
  assert.deepEqual(lines, [
    "'=header,n,empty,text",
    "'=1+1,-3,,a\tb",
    "'+cmd,0,,\"line1\nline2\"",
    '',
  ])
  assert.equal(lines[1].startsWith('='), false)
  const tsv = buildTsv(columnDefs, rows)
  const tsvLines = tsv.split('\n')
  assert.deepEqual(tsvLines, [
    "'=header\tn\tempty\ttext",
    "'=1+1\t-3\t\ta b",
    "'+cmd\t0\t\tline1 line2",
  ])
})

test('client result helpers retain NULLs, cap rendering, and format cells without markup', () => {
  const { plugin } = loadClient()
  const { cellText, countNulls, limitGridRows, safeFilenamePart, connectionSummary, catalogTableCount } = plugin.__test
  assert.equal(cellText(null), 'NULL')
  assert.equal(cellText(42), '42')
  assert.equal(cellText('x'), 'x')
  assert.equal(countNulls([[null, 1], [undefined, null]]), 2)
  const result = { rows: Array.from({ length: 12 }, (_, i) => [i, 'x'.repeat(50)]), columns: [{ name: 'a' }, { name: 'b' }] }
  const limited = limitGridRows(result, 5)
  assert.equal(limited.rows.length, 2)
  assert.equal(limited.hidden, 10)
  assert.equal(limited.cells, 4)
  assert.equal(limitGridRows(result).rows.length, 12)
  assert.equal(limitGridRows({ rows: [], columns: [] }).hidden, 0)
  const safe = safeFilenamePart('  bad/:*?"<>|\\.db  ')
  assert.equal(/[/\\:*?"<>|]/.test(safe), false)
  assert.ok(safeFilenamePart('x'.repeat(200)).length <= 80)
  assert.equal(typeof connectionSummary({ kind: 'sqlite', sqlitePath: 'data/a.db' }), 'string')
  assert.equal(typeof connectionSummary({ kind: 'postgres', host: 'localhost', port: 5432, database: 'app', username: 'reader' }), 'string')
  assert.equal(catalogTableCount({ schemas: [{ tables: [{}, {}] }, { tables: [{}] }] }), 3)
  assert.equal(catalogTableCount(null), 0)
})

test('extractors share range and format state, guard CSV formulas, preserve null/empty/newlines, duplicates and exact JSON', () => {
  const { plugin } = loadClient()
  const { formatExtraction, extractionRange, EXTRACT_FORMATS } = plugin.__test
  assert.deepEqual(Array.from(EXTRACT_FORMATS), ['csv', 'tsv', 'pipe', 'semicolon', 'json', 'markdown', 'sqlInsert', 'sqlUpdate', 'sqlWhere'])
  const result = {
    columns: [{ name: 'code' }, { name: 'dup' }, { name: 'dup' }, { name: 'big' }, { name: 'note' }],
    rows: [
      ['=CMD()', null, '', '9007199254740993', 'line1\nline2, "quoted"'],
      ['+1', 'a|b;c', 'x', 7, 'tail'],
    ],
    cellMeta: [['s', null, 's', 'b', 's'], ['s', 's', 's', 'n', 's']],
    truncatedCells: 0,
  }
  const page = extractionRange(result, null)
  assert.deepEqual(Array.from(page.rowIndices), [0, 1])
  assert.deepEqual(Array.from(page.colIndices), [0, 1, 2, 3, 4])
  const cell = extractionRange(result, { mode: 'cell', anchor: { row: 0, col: 1 }, focus: { row: 0, col: 1 } })
  assert.deepEqual(Array.from(cell.rowIndices), [0])
  assert.deepEqual(Array.from(cell.colIndices), [1])
  const rect = extractionRange(result, { mode: 'rect', anchor: { row: 1, col: 2 }, focus: { row: 0, col: 1 } })
  assert.deepEqual(Array.from(rect.rowIndices), [0, 1])
  assert.deepEqual(Array.from(rect.colIndices), [1, 2])
  const row = extractionRange(result, { mode: 'row', anchor: { row: 1, col: 0 }, focus: { row: 1, col: 4 } })
  assert.deepEqual(Array.from(row.rowIndices), [1])
  assert.equal(row.colIndices.length, 5)

  const csv = formatExtraction(result, 'csv', page, { header: true }).text
  assert.match(csv, /^code,dup,dup,big,note\r\n/)
  assert.match(csv, /^'=CMD\(\),,"",9007199254740993,"line1\nline2, ""quoted"""$/m)
  assert.match(csv, /^'\+1,a\|b;c,x,7,tail$/m)
  assert.match(formatExtraction(result, 'tsv', page, { header: true }).text, /"line1\nline2, ""quoted"""/)
  assert.match(formatExtraction(result, 'pipe', cell, { header: false }).text, /^\r\n$/)
  const noHeader = formatExtraction(result, 'csv', rect, { header: false }).text.trim().split(/\r?\n/)
  assert.equal(noHeader[0], ',""') // NULL is an empty unquoted field; empty string is explicitly quoted
  assert.equal(noHeader[1], 'a|b;c,x')
  const json = JSON.parse(formatExtraction(result, 'json', page, {}).text)
  assert.deepEqual(json.columns, ['code', 'dup', 'dup', 'big', 'note'])
  assert.deepEqual(json.rows[0], ['=CMD()', null, '', '9007199254740993', 'line1\nline2, "quoted"'])
  assert.equal(typeof json.rows[0][3], 'string')
  const md = formatExtraction(result, 'markdown', cell, { header: false }).text
  assert.match(md, /^\|  \|/m)
})

test('SQL extractors quote dialects, skip generated columns, require complete non-null primary keys and reject lossy values or missing metadata', () => {
  const { plugin } = loadClient()
  const { formatExtraction, extractionFormatAvailable, extractionRange } = plugin.__test
  const result = {
    columns: [{ name: 'id' }, { name: 'id2' }, { name: 'name' }, { name: 'label' }, { name: 'double' }, { name: 'stored' }, { name: 'bin' }],
    rows: [
      [1, 2, 'O\'Brien\\shadow\nnext', '', 'doubled', 'computed', '0x00ff [BLOB 2 bytes]'],
      [3, null, null, 'plain', 'x', 'y', null],
    ],
    cellMeta: [['n', 'n', 's', 's', 's', 's', 'a'], ['n', null, null, 's', 's', 's', null]],
    truncatedCells: 0,
  }
  const cols = [{ name: 'id', primaryKey: true }, { name: 'id2', primaryKey: true }, { name: 'name' }, { name: 'label' }, { name: 'double', generated: true }, { name: 'stored', generated: true }, { name: 'bin' }]
  const range = (row, col, endCol = col, endRow = row) => extractionRange(result, { mode: 'rect', anchor: { row, col }, focus: { row: endRow, col: endCol } })
  const allCols = range(0, 0, 6, 1)
  const base = { kind: 'postgres', database: 'db', schema: 'public', table: 't', tableType: 'table', columnsMeta: cols }
  assert.equal(extractionFormatAvailable(result, 'sqlInsert', allCols, base).ok, false)
  const insertAvailable = extractionFormatAvailable(result, 'sqlInsert', allCols, { ...base, columnsMeta: cols })
  assert.equal(insertAvailable.reasonKey, 'extractLossy') // BLOB selected for insert is forbidden
  const writable = range(0, 0, 3, 1)
  assert.equal(extractionFormatAvailable(result, 'sqlInsert', writable, base).ok, true)
  const pgInsert = formatExtraction(result, 'sqlInsert', writable, base).text
  assert.match(pgInsert, /^INSERT INTO "public"\."t" \("id", "id2", "name", "label"\) VALUES/)
  assert.match(pgInsert, /O''Brien\\shadow\nnext/) // standard PG string keeps backslash and newline literally
  assert.match(pgInsert, /\(1, 2, 'O''Brien\\shadow\nnext', ''\)/) // empty string distinct from NULL
  assert.match(pgInsert, /\(3, NULL, NULL, 'plain'\);/)
  const mysqlInsert = formatExtraction(result, 'sqlInsert', writable, { ...base, kind: 'mysql', schema: 'db' }).text
  assert.match(mysqlInsert, /^INSERT INTO `db`\.`t`/)
  assert.match(mysqlInsert, /CONVERT\(X'4f27427269656e5c736861646f770a6e657874' USING utf8mb4\)/)
  const sqlite = formatExtraction(result, 'sqlWhere', range(0, 0, 0), { ...base, kind: 'sqlite', schema: 'main' }).text
  assert.equal(sqlite, '"id" = 1 AND "id2" = 2\n')
  // Generated columns are skipped from INSERT even when visible/selected.
  const withGen = formatExtraction(result, 'sqlInsert', range(0, 0, 5, 1), base).text
  assert.match(withGen, /^INSERT INTO "public"\."t" \("id", "id2", "name", "label"\)/)
  assert.doesNotMatch(withGen, /"double"|"stored"|computed/)
  assert.equal(extractionFormatAvailable(result, 'sqlInsert', range(0, 4, 5, 1), base).reasonKey, 'extractGeneratedColumn')
  // UPDATE needs one row, a complete PK, and never assigns generated columns.
  const updateRange = extractionRange(result, { mode: 'row', anchor: { row: 0, col: 0 }, focus: { row: 0, col: 6 } })
  assert.equal(extractionFormatAvailable(result, 'sqlUpdate', updateRange, base).ok, false) // BLOB non-key selected
  const updateOk = formatExtraction(result, 'sqlUpdate', range(0, 0, 4), base).text
  assert.match(updateOk, /^UPDATE "public"\."t" SET\n  "name" = 'O''Brien\\shadow\nnext',\n  "label" = ''\nWHERE "id" = 1 AND "id2" = 2;\n$/)
  // Missing or NULL key values disable UPDATE/WHERE; no unconditional UPDATE is emitted.
  const rowWithNullKey = extractionRange(result, { mode: 'row', anchor: { row: 1, col: 0 }, focus: { row: 1, col: 6 } })
  assert.equal(extractionFormatAvailable(result, 'sqlWhere', rowWithNullKey, base).reasonKey, 'extractKeyNull')
  assert.throws(() => formatExtraction(result, 'sqlUpdate', rowWithNullKey, base), (error) => error.reasonKey === 'extractKeyNull')
  const noPk = cols.map((column) => ({ ...column, primaryKey: false }))
  assert.equal(extractionFormatAvailable(result, 'sqlUpdate', range(0, 0, 3), { ...base, columnsMeta: noPk }).reasonKey, 'extractMissingKey')
  const missingMeta = extractionFormatAvailable(result, 'sqlInsert', range(0, 0, 3), { ...base, columnsMeta: [] })
  assert.equal(missingMeta.reasonKey, 'extractNoColumnMeta')
  const hiddenPkResult = { ...result, columns: result.columns.slice(1), rows: result.rows.map((row) => row.slice(1)), cellMeta: result.cellMeta.map((row) => row.slice(1)) }
  assert.equal(extractionFormatAvailable(hiddenPkResult, 'sqlWhere', extractionRange(hiddenPkResult, null), base).reasonKey, 'extractKeyHidden')
  assert.equal(extractionFormatAvailable(result, 'sqlInsert', range(0, 0, 3), { ...base, tableType: 'view' }).reasonKey, 'extractNeedBaseTable')
})
