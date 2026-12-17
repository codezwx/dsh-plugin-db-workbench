// Short-lived child process for native whole-database transfer. Native tools
// and node:sqlite never run inside the DSH Host event loop. Passwords arrive
// only through the private IPC channel and are not logged here.
import { importDatabase, exportDatabase, runSqlFile } from './native-transfer.js'

let handled = false
let controller = null

const safeError = (error) => {
  const source = error?.details && typeof error.details === 'object' ? error.details : {}
  const details = {}
  for (const key of [
    'id', 'kind', 'operation', 'tool', 'stage', 'exitCode', 'signal', 'startedAt', 'finishedAt', 'durationMs',
    'log', 'logTruncated', 'mayHavePartialEffect', 'targetWasEmpty', 'singleTransaction', 'statements',
    'executed', 'failedStatement', 'failedLine', 'rollbackFailed', 'line', 'command', 'bytes', 'outputPath',
  ]) {
    if (source[key] !== undefined) details[key] = source[key]
  }
  return {
    code: typeof error?.code === 'string' ? error.code : 'NATIVE_TRANSFER_FAILED',
    message: typeof error?.message === 'string' ? error.message.slice(0, 2000) : 'The native transfer failed.',
    status: Number.isInteger(error?.status) ? error.status : 500,
    details,
  }
}

const finish = (response) => {
  if (typeof process.send === 'function') process.send(response, () => process.exit(0))
  else process.exit(1)
}

process.on('disconnect', () => process.exit(0))
process.once('message', async (message) => {
  if (handled || !message || message.type !== 'run') return
  handled = true
  controller = new AbortController()
  process.on('message', (later) => {
    if (later && later.type === 'cancel' && controller) {
      try { controller.abort(new Error('cancelled by client')) } catch {}
    }
  })
  try {
    const options = { ...(message.options || {}), signal: controller.signal }
    const operation = options.operation
    let data
    if (operation === 'export') data = await exportDatabase(options)
    else if (operation === 'import') data = await importDatabase(options)
    else if (operation === 'runSql') data = await runSqlFile(options)
    else throw Object.assign(new Error('Unsupported native operation.'), { code: 'NATIVE_OPERATION_INVALID', status: 400 })
    finish({ ok: true, data })
  } catch (error) {
    finish({ ok: false, error: safeError(error) })
  }
})
