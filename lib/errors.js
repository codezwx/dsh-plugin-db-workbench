/** Typed, presentation-safe failures that may cross the Host/Client route. */
export class WorkbenchError extends Error {
  constructor(code, message, { status = 400, details = undefined } = {}) {
    super(message)
    this.name = 'WorkbenchError'
    this.code = code
    this.status = status
    this.details = details
  }
}

export function validationError(message, code = 'VALIDATION') {
  return new WorkbenchError(code, message, { status: 400 })
}

export function notFoundError(message, code = 'NOT_FOUND') {
  return new WorkbenchError(code, message, { status: 404 })
}

export function conflictError(code, message, details = undefined) {
  return new WorkbenchError(code, message, { status: 409, details })
}
