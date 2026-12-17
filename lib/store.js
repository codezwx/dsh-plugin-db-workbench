import { randomBytes } from 'node:crypto'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { WorkbenchError } from './errors.js'

const STORE_VERSION = 1
const STORE_FILE = 'connections.json'
export const MAX_STORED_CONNECTIONS = 500

function storageError(message) {
  return new WorkbenchError('STORAGE_ERROR', message, { status: 500 })
}

/**
 * Small atomic JSON store in the plugin's own profile data directory. It only
 * receives non-secret connection metadata and never accepts a browser path.
 */
export class ConnectionStore {
  constructor(directory) {
    if (typeof directory !== 'string' || directory.length === 0) throw new TypeError('ConnectionStore requires a directory.')
    this.directory = directory
    this.file = join(directory, STORE_FILE)
  }

  async readState() {
    let text
    try {
      text = await readFile(this.file, 'utf8')
    } catch (error) {
      if (error && error.code === 'ENOENT') return { connections: [], encryptedCredentials: {} }
      throw storageError('Could not read the saved connection store.')
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      throw storageError('The saved connection store is not valid JSON.')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== STORE_VERSION || !Array.isArray(parsed.connections)) {
      throw storageError('The saved connection store has an unsupported format.')
    }
    if (parsed.connections.length > MAX_STORED_CONNECTIONS) throw storageError('The saved connection store is too large.')
    const encryptedCredentials = parsed.encryptedCredentials && typeof parsed.encryptedCredentials === 'object'
      && !Array.isArray(parsed.encryptedCredentials) ? parsed.encryptedCredentials : {}
    return { connections: parsed.connections, encryptedCredentials }
  }

  async read() {
    return (await this.readState()).connections
  }

  async writeState(connections, encryptedCredentials = {}) {
    if (!Array.isArray(connections)) throw new TypeError('connections must be an array.')
    if (connections.length > MAX_STORED_CONNECTIONS) {
      // Share the read-side bound so a write can never create a store that
      // would be rejected on restart. Refuse before touching the existing file.
      throw new WorkbenchError('CONNECTION_LIMIT', 'The connection store has reached its limit of 500 connections.', { status: 409 })
    }
    const document = { version: STORE_VERSION, connections }
    const entries = encryptedCredentials instanceof Map
      ? [...encryptedCredentials.entries()]
      : (encryptedCredentials && typeof encryptedCredentials === 'object' && !Array.isArray(encryptedCredentials))
        ? Object.entries(encryptedCredentials)
        : []
    if (entries.length > MAX_STORED_CONNECTIONS) throw storageError('The saved credential envelope map is too large.')
    if (entries.length > 0) {
      const map = Object.create(null)
      for (const [id, envelope] of entries) {
        if (typeof id !== 'string' || id.length === 0 || id.length > 128 || ['__proto__', 'constructor', 'prototype'].includes(id)) {
          throw storageError('A saved credential envelope key is invalid.')
        }
        map[id] = envelope
      }
      document.encryptedCredentials = map
    }
    const body = JSON.stringify(document, null, 2) + '\n'
    const temp = join(this.directory, `.${STORE_FILE}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`)
    let handle
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      handle = await open(temp, 'wx', 0o600)
      await handle.writeFile(body, 'utf8')
      await handle.sync()
      await handle.close()
      handle = undefined
      await rename(temp, this.file)
    } catch {
      try { if (handle) await handle.close() } catch {}
      try { await rm(temp, { force: true }) } catch {}
      throw storageError('Could not atomically save the connection store.')
    }
  }

  async write(connections) {
    return this.writeState(connections, {})
  }
}
