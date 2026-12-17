// Dedicated short-lived child process. It receives one operation (including a
// password when required) over the private IPC channel, never via argv/env/logs.
import { runOperation } from './executor.js'
import { MAX_IPC_MESSAGE_BYTES } from './result.js'

let handled = false
const finish = (response) => {
  let safe = response
  try {
    if (Buffer.byteLength(JSON.stringify(response), 'utf8') > MAX_IPC_MESSAGE_BYTES) {
      safe = { ok: false, error: { code: 'RESULT_TOO_LARGE', message: 'The operation response exceeds the transfer budget.', status: 413 } }
    }
  } catch {
    safe = { ok: false, error: { code: 'DATABASE_ERROR', message: 'The database operation failed.', status: 500 } }
  }
  if (typeof process.send === 'function') {
    process.send(safe, () => process.exit(0))
  } else {
    process.exit(1)
  }
}

process.on('disconnect', () => process.exit(0))
process.once('message', async (operation) => {
  if (handled) return
  handled = true
  let response
  try {
    response = await runOperation(operation)
  } catch {
    response = { ok: false, error: { code: 'DATABASE_ERROR', message: 'The database operation failed.', status: 500 } }
  }
  finish(response)
})
