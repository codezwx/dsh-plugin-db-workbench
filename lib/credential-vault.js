import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolve, win32 as win32Path } from 'node:path'
import { WorkbenchError } from './errors.js'

export const CREDENTIAL_STORAGE_DPAPI = 'windows-dpapi'
export const CREDENTIAL_STORAGE_UNAVAILABLE = 'unavailable'
export const CREDENTIAL_SCHEME = 'windows-dpapi-currentuser'
export const WINDOWS_POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'

/** Use only the trusted system root, never PATH, to locate Windows PowerShell 5.1. */
export function windowsPowershellPath(env = process.env) {
  const root = typeof env.SystemRoot === 'string' && win32Path.isAbsolute(env.SystemRoot) && !env.SystemRoot.includes('\0')
    ? env.SystemRoot
    : 'C:\\Windows'
  return win32Path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

const SEAL_VERSION = 1
const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/
const SEALED_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/
const MAX_SEALED_CHARS = 24 * 1024
const MAX_HELPER_STDOUT = 48 * 1024
const MAX_HELPER_STDERR = 4 * 1024
const HELPER_TIMEOUT_MS = 15_000
const BINDING_DOMAIN = 'dsh-plugin-db-workbench/credential-envelope/v1'
const ENTROPY_DOMAIN = 'dsh-plugin-db-workbench/dpapi-entropy/v1'

// Fixed PowerShell 5.1 script. It has no interpolated values: request data is
// read only from the private stdin pipe and only the sealed bytes leave on
// stdout. Diagnostics never echo request data.
const POWERSHELL_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Security',
  '[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)',
  '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
  '$wire = [Console]::In.ReadToEnd()',
  '$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($wire.Trim())) | ConvertFrom-Json',
  '$data = [Convert]::FromBase64String([string]$request.data)',
  '$entropy = [Convert]::FromBase64String([string]$request.entropy)',
  "$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser",
  "if ($request.op -eq 'protect') {",
  '  $result = [Security.Cryptography.ProtectedData]::Protect($data, $entropy, $scope)',
  "} elseif ($request.op -eq 'unprotect') {",
  '  $result = [Security.Cryptography.ProtectedData]::Unprotect($data, $entropy, $scope)',
  "} else { throw 'unsupported operation' }",
  '$reply = @{ ok = $true; data = [Convert]::ToBase64String($result) } | ConvertTo-Json -Compress',
  '[Console]::Out.Write($reply)',
].join('\n')

function unavailableError() {
  return new WorkbenchError(
    'CREDENTIAL_STORAGE_UNAVAILABLE',
    'Secure local credential storage is unavailable on this platform; the password can be kept only for this Host session.',
    { status: 409 },
  )
}

function storageError() {
  return new WorkbenchError(
    'CREDENTIAL_STORAGE_ERROR',
    'The operating system could not securely store the password; nothing was saved.',
    { status: 503 },
  )
}

function unreadableError() {
  return new WorkbenchError(
    'CREDENTIAL_UNREADABLE',
    'The locally remembered credential could not be decrypted; enter the password again or clear the remembered credential.',
    { status: 409 },
  )
}

export function resolveCredentialCapability({ platform = process.platform, powershellPath = windowsPowershellPath(), exists = existsSync } = {}) {
  return platform === 'win32' && exists(powershellPath) ? CREDENTIAL_STORAGE_DPAPI : CREDENTIAL_STORAGE_UNAVAILABLE
}

function bindingMaterial(dataDirectory, { workspaceId, connectionId, record }) {
  const profile = resolve(dataDirectory)
  return JSON.stringify([
    BINDING_DOMAIN,
    process.platform === 'win32' ? profile.toLowerCase() : profile,
    workspaceId,
    connectionId,
    record.kind,
    record.host,
    record.port,
    record.username,
    record.sslMode,
  ])
}

export function credentialFingerprint(dataDirectory, input) {
  return createHash('sha256').update(bindingMaterial(dataDirectory, input), 'utf8').digest('hex')
}

function dpapiEntropy(dataDirectory, input) {
  return createHash('sha256')
    .update(ENTROPY_DOMAIN + '\0' + bindingMaterial(dataDirectory, input), 'utf8')
    .digest()
}

/**
 * Call the fixed system PowerShell helper without a shell or a command line
 * secret. Both directions use base64 only inside private pipes. Stdout is
 * strictly bounded; stderr is discarded rather than copied into diagnostics.
 */
export function runWindowsDpapi(request, {
  platform = process.platform,
  powershellPath = windowsPowershellPath(),
  spawnImpl = spawn,
  timeoutMs = HELPER_TIMEOUT_MS,
} = {}) {
  if (platform !== 'win32' || !existsSync(powershellPath)) {
    return Promise.reject(unavailableError())
  }
  const wire = Buffer.from(JSON.stringify(request), 'utf8').toString('base64')
  if (wire.length > 64 * 1024) return Promise.reject(storageError())
  const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
  const safeEnvironment = {}
  for (const name of ['SystemRoot', 'windir', 'SystemDrive', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH']) {
    const value = name === 'SystemRoot' ? systemRoot : process.env[name]
    if (typeof value === 'string' && value.length > 0 && value.length <= 1024) safeEnvironment[name] = value
  }
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false
    let stdout = ''
    let stdoutBytes = 0
    let stderrBytes = 0
    let child
    let timer = null
    const operationError = () => request.op === 'protect' ? storageError() : unreadableError()
    const finish = (error, value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (error) rejectPromise(error)
      else resolvePromise(value)
    }
    try {
      child = spawnImpl(powershellPath, [
        '-NoLogo', '-NoProfile', '-NonInteractive',
        '-Command', POWERSHELL_SCRIPT,
      ], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: safeEnvironment,
        shell: false,
      })
    } catch {
      finish(storageError())
      return
    }
    timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      finish(storageError())
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      if (settled) return
      stdoutBytes += chunk.length
      if (stdoutBytes > MAX_HELPER_STDOUT) {
        try { child.kill('SIGKILL') } catch {}
        finish(storageError())
        return
      }
      stdout += chunk.toString('utf8')
    })
    // Never retain or surface stderr: an OS error could be arbitrary text.
    child.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length
      if (stderrBytes > MAX_HELPER_STDERR) {
        try { child.kill('SIGKILL') } catch {}
      }
    })
    child.on('error', () => finish(storageError()))
    child.on('close', (code) => {
      if (settled) return
      if (code !== 0) {
        finish(operationError())
        return
      }
      let reply
      try {
        reply = JSON.parse(stdout.trim())
      } catch {
        finish(operationError())
        return
      }
      if (!reply || reply.ok !== true || typeof reply.data !== 'string'
        || reply.data.length === 0 || reply.data.length > MAX_SEALED_CHARS * 2
        || !SEALED_PATTERN.test(reply.data)) {
        finish(operationError())
        return
      }
      finish(null, Buffer.from(reply.data, 'base64'))
    })
    child.stdin.on('error', () => {})
    try {
      child.stdin.end(wire, 'utf8')
    } catch {
      finish(storageError())
    }
  })
}

/**
 * Versioned envelope validator. Malformed envelopes are represented by an
 * invalid sentinel instead of throwing: one damaged record must never make the
 * connection list or other credentials unreadable.
 */
export function normalizeCredentialEnvelope(value, { workspaceId, connectionId } = {}) {
  if (value === undefined || value === null) return undefined
  const invalid = Object.freeze({
    version: SEAL_VERSION, scheme: CREDENTIAL_SCHEME, invalid: true,
    ...(typeof workspaceId === 'string' ? { workspaceId } : {}),
    ...(typeof connectionId === 'string' ? { connectionId } : {}),
  })
  if (typeof value !== 'object' || Array.isArray(value)) return invalid
  if (value.version !== SEAL_VERSION || value.scheme !== CREDENTIAL_SCHEME
    || typeof value.workspaceId !== 'string' || typeof value.connectionId !== 'string') {
    return invalid
  }
  if (workspaceId !== undefined && value.workspaceId !== workspaceId) return invalid
  if (connectionId !== undefined && value.connectionId !== connectionId) return invalid
  // A preference-only entry records "remember on this computer" when there is
  // no non-empty password to seal yet (for example after switching targets).
  if (value.sealed === undefined && value.fingerprint === undefined) {
    return Object.freeze({
      version: SEAL_VERSION,
      scheme: CREDENTIAL_SCHEME,
      workspaceId: value.workspaceId,
      connectionId: value.connectionId,
    })
  }
  if (typeof value.fingerprint !== 'string' || !FINGERPRINT_PATTERN.test(value.fingerprint)
    || typeof value.sealed !== 'string' || value.sealed.length === 0
    || value.sealed.length > MAX_SEALED_CHARS || !SEALED_PATTERN.test(value.sealed)) {
    return invalid
  }
  return Object.freeze({
    version: SEAL_VERSION,
    scheme: CREDENTIAL_SCHEME,
    workspaceId: value.workspaceId,
    connectionId: value.connectionId,
    fingerprint: value.fingerprint,
    sealed: value.sealed,
  })
}

export function credentialEnvelopeSignature(envelope) {
  if (!envelope) return null
  if (envelope.invalid) return 'invalid'
  if (envelope.sealed === undefined) return 'preference'
  return envelope.fingerprint + ':' + envelope.sealed
}

export function createCredentialVault(dataDirectory, {
  platform = process.platform,
  powershellPath = windowsPowershellPath(),
  exists = existsSync,
  runDpapi = runWindowsDpapi,
} = {}) {
  if (typeof dataDirectory !== 'string' || dataDirectory.length === 0) {
    throw new TypeError('createCredentialVault requires a profile data directory.')
  }
  const capability = resolveCredentialCapability({ platform, powershellPath, exists })
  const available = capability === CREDENTIAL_STORAGE_DPAPI

  async function call(op, bytes, entropy) {
    let result
    try {
      result = await runDpapi({
        op,
        data: Buffer.from(bytes).toString('base64'),
        entropy: Buffer.from(entropy).toString('base64'),
      }, { platform, powershellPath, exists })
    } catch (error) {
      if (error instanceof WorkbenchError) throw error
      throw op === 'protect' ? storageError() : unreadableError()
    }
    if (!Buffer.isBuffer(result) && !(result instanceof Uint8Array)) {
      throw op === 'protect' ? storageError() : unreadableError()
    }
    return Buffer.from(result)
  }

  return {
    capability,
    available,
    async seal({ workspaceId, connectionId, record, password }) {
      if (!available) throw unavailableError()
      if (typeof password !== 'string' || password.length === 0) throw new TypeError('A non-empty password is required for sealing.')
      const binding = { workspaceId, connectionId, record }
      const entropy = dpapiEntropy(dataDirectory, binding)
      let sealed
      try {
        sealed = await call('protect', Buffer.from(password, 'utf8'), entropy)
      } catch (error) {
        if (error instanceof WorkbenchError && error.code === 'CREDENTIAL_STORAGE_UNAVAILABLE') throw error
        throw storageError()
      }
      if (sealed.length === 0 || sealed.length > 16 * 1024) throw storageError()
      return Object.freeze({
        version: SEAL_VERSION,
        scheme: CREDENTIAL_SCHEME,
        workspaceId,
        connectionId,
        fingerprint: credentialFingerprint(dataDirectory, binding),
        sealed: sealed.toString('base64'),
      })
    },
    async open({ workspaceId, connectionId, record, envelope }) {
      if (!available) throw unavailableError()
      const canonical = normalizeCredentialEnvelope(envelope, { workspaceId, connectionId })
      if (!canonical || canonical.invalid) throw unreadableError()
      const binding = { workspaceId, connectionId, record }
      const expected = credentialFingerprint(dataDirectory, binding)
      if (canonical.fingerprint !== expected) throw unreadableError()
      const encrypted = Buffer.from(canonical.sealed, 'base64')
      let plain
      try {
        plain = await call('unprotect', encrypted, dpapiEntropy(dataDirectory, binding))
      } catch (error) {
        if (error instanceof WorkbenchError && error.code === 'CREDENTIAL_STORAGE_UNAVAILABLE') throw error
        throw unreadableError()
      }
      if (plain.length === 0) throw unreadableError()
      return plain.toString('utf8')
    },
    unavailableError,
    storageError,
    unreadableError,
  }
}
