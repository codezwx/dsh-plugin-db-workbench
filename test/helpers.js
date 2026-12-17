import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createWorkbenchService } from '../lib/service.js'

export async function makeTemp(t, prefix = 'db-workbench-test-') {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  t.after(async () => { await rm(directory, { recursive: true, force: true }) })
  return directory
}

export function registryFor(workspaces) {
  const map = new Map(workspaces.map((workspace) => [workspace.id, workspace]))
  return { get: (id) => map.get(id), map }
}

export async function makeWorkspace(t, directory, name) {
  const path = join(directory, name)
  await mkdir(path, { recursive: true })
  return { id: `ws-${name}`, title: `Synthetic ${name}`, path }
}

export function newService(workspaceRegistry, dataDirectory) {
  return createWorkbenchService({ workspaceRegistry, dataDirectory })
}

export function createSqliteFixture(file) {
  const db = new DatabaseSync(file)
  try {
    db.exec(`
      PRAGMA journal_mode=DELETE;
      CREATE TABLE items(
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        note TEXT,
        big INTEGER,
        ratio REAL,
        payload BLOB,
        active INTEGER
      );
      CREATE TABLE empty_table(id INTEGER PRIMARY KEY, label TEXT);
      CREATE VIEW item_names AS SELECT id, name FROM items;
      INSERT INTO items(id, name, note, big, ratio, payload, active) VALUES
        (1, 'alpha', NULL, 42, 1.5, X'00FF10', 1),
        (2, 'beta', 'first line
second line', 9007199254740993, 0.25, NULL, 0),
        (3, 'gamma, quoted', 'comma "and" quote', -7, NULL, X'616263', 1),
        (4, 'delta', '', 9007199254740991, 2.0, X'', NULL);
    `)
  } finally {
    db.close()
  }
}

export async function hashFile(file) {
  return createHash('sha256').update(await readFile(file)).digest('hex')
}
