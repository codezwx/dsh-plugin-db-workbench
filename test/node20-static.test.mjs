// Runs on Node.js >= 20 without node:sqlite or other Node 24-only modules.
// The full backend/timeout suite requires the DSH Electron Node >= 24.10.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const output = execFileSync(process.execPath, ['scripts/check-syntax.mjs'], { encoding: 'utf8' })
assert.match(output, /^Syntax OK \(\d+ files\)/)

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
assert.equal(pkg.name, 'dsh-plugin-db-workbench')
  assert.equal(pkg.version, '0.2.0-dev.3')
assert.equal(pkg.license, 'MIT')
assert.equal(pkg.engines.node, '>=24.10.0')
assert.equal(pkg.engines.dsh, '^0.3.0-rc.3')
assert.deepEqual(pkg.dsh.client.inject, [
  '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-ui-layout',
  '@deepseek-ai/dsh-client-ui-sidebar-right',
])

let definition = null
vm.runInNewContext(readFileSync('client.js', 'utf8'), {
  window: { __ModuleLoader__: { load(value) { definition = value } } },
}, { filename: 'client.js' })
assert.equal(definition.id, 'dsh-plugin-db-workbench')
const React = {
  Fragment: Symbol.for('react.fragment'),
  createElement(type, props, ...children) { return { type, props: props || {}, children } },
  useEffect() {}, useId() { return ':r0:' }, useRef(value) { return { current: value } },
  useState(value) { return [value, () => {}] }, useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
  useMemo(fn) { return fn() }, useCallback(fn) { return fn },
}
const plugin = definition.factory(() => React)
const { zh, en, csvField, tsvField, buildCsv, buildTsv } = plugin.__test
assert.deepEqual(Object.keys(zh), Object.keys(en))
assert.equal(csvField('=1+1'), "'=1+1")
assert.equal(csvField(-7), '-7')
assert.equal(tsvField('+SUM(A1)'), "'+SUM(A1)")
assert.equal(buildCsv([{ name: '=h' }], [['=v', -1]]), '\uFEFF\'=h\r\n\'=v,-1\r\n')
assert.equal(buildTsv([{ name: '@h' }], [['@v', -1]]), "'@h\n'@v\t-1")
const registered = []
plugin.apply({
  effect(fn) { fn() },
  locale: { register() { return () => {} }, bind() { return (key) => zh[key] ?? key } },
  layout: { selectPanel() {} },
  slots: {
    inject(_name, callback) { callback() },
    register(options, component) { registered.push({ options, component }); return () => {} },
  },
})
assert.deepEqual(registered.map((entry) => entry.options.name), ['main', 'sidebar.panellist'])
assert.equal(registered[0].options.key, 'db-workbench')
assert.equal(registered[1].options.id, 'db-workbench')
assert.equal('readOnly' in zh, false)
assert.equal('readOnlyBoundaryNote' in zh, false)
assert.match(zh.executionNote, /自动提交/)
assert.ok(zh.actionViewDdl && zh.actionCopyDdl && zh.actionNewConsole)
assert.equal('quickOpen' in zh, false)
assert.equal(/sidebar\.session\.action|QuickEntry/.test(readFileSync('src/client.js', 'utf8')), false)
console.log(`Node ${process.versions.node} static checks passed: ${output.trim()}`)
