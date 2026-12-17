import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const files = ['host.js', 'client.js']
for (const directory of ['lib', 'scripts', 'src']) {
  for (const name of readdirSync(join(root, directory)).sort()) {
    if (name.endsWith('.js') || name.endsWith('.mjs')) files.push(`${directory}/${name}`)
  }
}
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', join(root, file)], { encoding: 'utf8' })
  if (result.status !== 0) {
    process.stderr.write(`${file}: syntax check failed\n${result.stderr || result.stdout || ''}`)
    process.exit(1)
  }
}
process.stdout.write(`Syntax OK (${files.length} files)\n`)
