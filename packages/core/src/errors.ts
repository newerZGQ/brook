export class AppError extends Error {
  constructor(
    readonly code:
      | 'bad_request'
      | 'not_found'
      | 'state_conflict'
      | 'revision_conflict'
      | 'business_precondition'
      | 'runtime_unavailable'
      | 'internal_error',
    message: string,
    readonly details?: Record<string, unknown>,
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function notFound(message: string): AppError {
  return new AppError('not_found', message, undefined, 404);
}

export function badRequest(message: string, details?: Record<string, unknown>): AppError {
  return new AppError('bad_request', message, details, 400);
}

export function stateConflict(message: string, details?: Record<string, unknown>): AppError {
  return new AppError('state_conflict', message, details, 409);
}

export function revisionConflict(message: string, details?: Record<string, unknown>): AppError {
  return new AppError('revision_conflict', message, details, 409);
}

export function preconditionFailed(message: string, details?: Record<string, unknown>): AppError {
  return new AppError('business_precondition', message, details, 422);
}

export function runtimeUnavailable(message: string, details?: Record<string, unknown>): AppError {
  return new AppError('runtime_unavailable', message, details, 503);
}
