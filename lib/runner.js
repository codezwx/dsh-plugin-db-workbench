import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { WorkbenchError } from './errors.js'
import { MAX_IPC_MESSAGE_BYTES } from './result.js'

const WORKER_PATH = fileURLToPath(new URL('./query-worker.js', import.meta.url))

export const TIMEOUTS = Object.freeze({
  queryMs: 10_000,
  connectMs: 6_000,
  catalogMs: 10_000,
})

function childEnv(source) {
  const env = {}
  for (const [key, value] of Object.entries(source)) {
    // Do not let ambient database client defaults (PG*, MYSQL*) or Node
    // preload options alter the worker. Connection fields are always explicit.
    if (/^(?:PG|MYSQL)/i.test(key)) continue
    if (key.toUpperCase() === 'NODE_OPTIONS' || key.toUpperCase() === 'NODE_PATH') continue
    env[key] = value
  }
  env.ELECTRON_RUN_AS_NODE = '1'
  env.DSH_DB_WORKBENCH_WORKER = '1'
  return env
}

/**
 * One operation per hard-killable child process. The timeout covers process
 * startup, connect, server execution, response serialization and exit. On
 * timeout the child is terminated and the promise resolves only after exit.
 */
export function runWorkerOperation(operation, { timeoutMs, signal } = {}) {
  const budget = Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : TIMEOUTS.queryMs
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
      reject(new WorkbenchError('WORKER_START_FAILED', 'Could not start the isolated database worker.', { status: 500 }))
      return
    }

    let settled = false
    let timedOut = false
    let aborted = false
    let exited = false
    let exitCode = null
    let response = null
    let protocolFailure = null
    const started = Date.now()

    const cleanup = () => {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
    }
    const tryFinish = () => {
      if (settled || !exited) return
      settled = true
      cleanup()
      if (timedOut) {
        reject(new WorkbenchError('QUERY_TIMEOUT', 'The operation exceeded its time limit and its worker was terminated.', {
          status: 504,
          details: { timeoutMs: budget },
        }))
        return
      }
      if (aborted) {
        reject(new WorkbenchError('OPERATION_ABORTED', 'The operation was cancelled.', { status: 499 }))
        return
      }
      if (protocolFailure) {
        reject(protocolFailure)
        return
      }
      if (!response || typeof response !== 'object') {
        reject(new WorkbenchError('WORKER_PROTOCOL_ERROR', 'The database worker returned no usable response.', { status: 500 }))
        return
      }
      if (response.ok === true) {
        resolve(response.data)
        return
      }
      const code = typeof response.error?.code === 'string' ? response.error.code : 'DATABASE_ERROR'
      const message = typeof response.error?.message === 'string' ? response.error.message : 'The database operation failed.'
      const status = Number.isInteger(response.error?.status) ? response.error.status : 400
      reject(new WorkbenchError(code, message, { status }))
    }
    const terminate = () => {
      try { child.kill('SIGKILL') } catch {}
    }
    const onAbort = () => {
      if (settled) return
      aborted = true
      terminate()
    }

    const timer = setTimeout(() => {
      if (settled) return
      timedOut = true
      terminate()
    }, budget)

    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }

    child.once('error', () => {
      if (settled) return
      if (!exited) {
        exited = true
        exitCode = null
      }
      protocolFailure = new WorkbenchError('WORKER_START_FAILED', 'Could not start the isolated database worker.', { status: 500 })
      tryFinish()
    })
    child.on('message', (message) => {
      if (settled) return
      if (response !== null) {
        protocolFailure = new WorkbenchError('WORKER_PROTOCOL_ERROR', 'The database worker sent more than one response.', { status: 500 })
        terminate()
        return
      }
      try {
        const bytes = Buffer.byteLength(JSON.stringify(message), 'utf8')
        if (bytes > MAX_IPC_MESSAGE_BYTES) {
          protocolFailure = new WorkbenchError('RESULT_TOO_LARGE', 'The operation response exceeds the transfer budget.', { status: 413 })
          terminate()
          return
        }
      } catch {
        protocolFailure = new WorkbenchError('WORKER_PROTOCOL_ERROR', 'The database worker returned an unusable response.', { status: 500 })
        terminate()
        return
      }
      response = message
    })
    child.once('exit', (code) => {
      exited = true
      exitCode = code
      tryFinish()
    })

    try {
      child.send(operation, (error) => {
        if (error && !settled && !exited) {
          protocolFailure = new WorkbenchError('WORKER_START_FAILED', 'Could not send the operation to the database worker.', { status: 500 })
          terminate()
        }
      })
    } catch {
      protocolFailure = new WorkbenchError('WORKER_START_FAILED', 'Could not start the isolated database worker.', { status: 500 })
      terminate()
    }
  })
}
