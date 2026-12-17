// Reproducible browser bundle: CodeMirror/Lezer are compiled into client.js so
// the DSH prebuilt loader needs no CDN, bundler or runtime node_modules. React
// stays external through DSH's hostRequire call.
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
process.chdir(root)

const result = await build({
  absWorkingDir: root,
  entryPoints: ['src/client.js'],
  outfile: 'client.js',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome110'],
  charset: 'utf8',
  legalComments: 'none',
  minify: false,
  sourcemap: false,
  metafile: true,
  logLevel: 'info',
})

const packages = new Map()
for (const input of Object.keys(result.metafile.inputs)) {
  const normalized = '/' + input.replaceAll('\\', '/')
  const marker = normalized.lastIndexOf('/node_modules/')
  if (marker === -1) continue
  // The last marker handles nested dependencies and pnpm's virtual store:
  // /node_modules/.pnpm/pkg@ver/node_modules/pkg/dist/... -> pkg.
  const parts = normalized.slice(marker + '/node_modules/'.length).split('/')
  const packageName = parts[0].startsWith('@') ? parts[0] + '/' + parts[1] : parts[0]
  if (!packages.has(packageName)) {
    const before = normalized.slice(1, marker + 1)
    packages.set(packageName, before ? resolve(root, before, packageName) : join(root, 'node_modules', packageName))
  }
}

const noticeParts = [
  '# Third-party notices for bundled client code',
  '',
  'The prebuilt `client.js` distributed in this package bundles the following third-party packages. They are not external runtime dependencies and require no CDN or network access. Each package remains under its own license; the license texts shipped in the package distribution are reproduced below.',
  '',
]
const manifest = []
for (const [packageName, packageRoot] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
  if (!existsSync(packageRoot)) throw new Error(`Cannot locate bundled package ${packageName} at ${packageRoot}`)
  const metadata = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'))
  const licenseLabel = typeof metadata.license === 'string' ? metadata.license : JSON.stringify(metadata.license ?? 'UNKNOWN')
  const licenseFiles = readdirSync(packageRoot)
    .filter((name) => /^(?:licen[cs]e|copying|notice)(?:[.-].*)?$/i.test(name))
    .sort((a, b) => a.localeCompare(b))
  if (licenseFiles.length === 0) throw new Error(`Bundled package ${packageName} has no root license file; refusing to ship without attribution`)
  manifest.push(`${packageName}@${metadata.version} (${licenseLabel}): ${licenseFiles.join(', ')}`)
  noticeParts.push(`## ${packageName} ${metadata.version} — ${licenseLabel}`, '')
  for (const name of licenseFiles) {
    noticeParts.push(`### ${name}`, '', readFileSync(join(packageRoot, name), 'utf8').trimEnd(), '')
  }
}
writeFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), noticeParts.join('\n'), 'utf8')

const output = readFileSync(join(root, 'client.js'))
const sha256 = createHash('sha256').update(output).digest('hex')
mkdirSync(join(root, '.tmp'), { recursive: true })
writeFileSync(join(root, '.tmp', 'client-build-manifest.json'), JSON.stringify({
  bytes: output.length, sha256, bundledPackages: manifest,
}, null, 2) + '\n', 'utf8')
console.log(`Built client.js (${output.length} bytes, sha256 ${sha256}) with ${manifest.length} bundled packages`)
for (const line of manifest) console.log('  ' + line)
