import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { WorkbenchError } from './errors.js'

const WORKER_PATH = fileURLToPath(new URL('./native-worker.js', import.meta.url))
const CANCEL_GRACE_MS = 8_000
export const NATIVE_TIMEOUT_MS = 31 * 60 * 1000

function childEnv(source) {
  const env = {}
  for (const [key, value] of Object.entries(source)) {
    if (/^(?:PG|MYSQL|PSQL|MYSQL_TEST_LOGIN_FILE)/i.test(key)) continue
    if (/^(?:NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE|DSH_DB_WORKBENCH_WORKER)$/i.test(key)) continue
    env[key] = value
  }
  env.ELECTRON_RUN_AS_NODE = '1'
  env.DSH_DB_WORKBENCH_WORKER = '1'
  return env
}

/**
 * One native transfer per short-lived worker. Cancellation asks the worker to
 * abort its child process and clean temporary files; a hard kill is only the
 * bounded fallback if cooperative cancellation does not settle.
 */
export function runNativeWorker(options, { timeoutMs = NATIVE_TIMEOUT_MS, signal } = {}) {
  const budget = Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : NATIVE_TIMEOUT_MS
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(process.execPath, [WORKER_PATH], {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: childEnv(process.env),
        windowsHide: true,
        serialization: 'json',
      })
    } catch {
      reject(new WorkbenchError('WORKER_START_FAILED', 'Could not start the isolated native transfer worker.', { status: 500 }))
      return
    }
    let settled = false
    let exited = false
    let response = null
    let protocolFailure = null
    let aborted = false
    let timedOut = false
    let killTimer = null
    let timer = null

    const clearTimers = () => {
      if (timer) clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      timer = null
      killTimer = null
      if (signal) signal.removeEventListener('abort', onAbort)
    }
    const terminate = () => { try { child.kill('SIGKILL') } catch {} }
    const requestCancel = () => {
      try {
        if (child.connected) child.send({ type: 'cancel' }, () => {})
      } catch {}
      if (!killTimer) killTimer = setTimeout(terminate, CANCEL_GRACE_MS)
    }
    const onAbort = () => {
      if (settled || aborted) return
      aborted = true
      requestCancel()
    }
    const finishIfExited = () => {
      if (settled || !exited) return
      settled = true
      clearTimers()
      if (aborted) {
        reject(new WorkbenchError('TRANSFER_CANCELLED', 'The native task was cancelled.', { status: 499 }))
        return
      }
      if (timedOut) {
        reject(new WorkbenchError('NATIVE_TRANSFER_TIMEOUT', 'The native transfer exceeded its task timeout.', { status: 504, details: response?.error?.details }))
        return
      }
      if (protocolFailure) { reject(protocolFailure); return }
      if (!response || typeof response !== 'object') {
        reject(new WorkbenchError('WORKER_PROTOCOL_ERROR', 'The native transfer worker returned no usable response.', { status: 500 }))
        return
      }
      if (response.ok === true) { resolve(response.data); return }
      const error = response.error || {}
      reject(new WorkbenchError(
        typeof error.code === 'string' ? error.code : 'NATIVE_TRANSFER_FAILED',
        typeof error.message === 'string' ? error.message : 'The native transfer failed.',
        { status: Number.isInteger(error.status) ? error.status : 500, details: error.details && typeof error.details === 'object' ? error.details : {} },
      ))
    }

    timer = setTimeout(() => {
      if (settled || timedOut) return
      timedOut = true
      requestCancel()
    }, budget)
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    child.once('error', () => {
      if (settled) return
      protocolFailure = new WorkbenchError('WORKER_START_FAILED', 'Could not start the isolated native transfer worker.', { status: 500 })
      if (!exited) { exited = true; finishIfExited() }
    })
    child.on('message', (message) => {
      if (settled || response !== null) return
      response = message
    })
    child.once('exit', () => {
      exited = true
      finishIfExited()
    })
    try {
      child.send({ type: 'run', options }, (error) => {
        if (error && !settled && !exited) {
          protocolFailure = new WorkbenchError('WORKER_START_FAILED', 'Could not send the native task to its worker.', { status: 500 })
          terminate()
        }
      })
    } catch {
      protocolFailure = new WorkbenchError('WORKER_START_FAILED', 'Could not start the native transfer worker.', { status: 500 })
      terminate()
    }
  })
}
