import { ZodError } from 'zod';

// Throw this anywhere: throw new AppError(409, 'ILLEGAL_TRANSITION', '...')
export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function notFound(req, _res, next) {
  next(new AppError(404, 'NOT_FOUND', `No route for ${req.method} ${req.path}`));
}

// Every failure leaves the API in one shape: { error: { code, message, details? } }
// Express knows this is an error handler because it takes four arguments.
export function errorHandler(err, _req, res, _next) {
  let status = 500;
  let code = 'INTERNAL';
  let message = 'Something went wrong';
  let details;

  if (err instanceof AppError) {
    ({ status, code, message, details } = err);
  } else if (err instanceof ZodError) {
    status = 400;
    code = 'VALIDATION_ERROR';
    message = 'Request is not valid';
    details = err.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
  } else if (err.type === 'entity.parse.failed') {
    status = 400;
    code = 'INVALID_JSON';
    message = 'Body is not valid JSON';
  } else if (err.type === 'entity.too.large') {
    status = 413;
    code = 'BODY_TOO_LARGE';
    message = 'Body is too large';
  } else {
    console.error(err); // unexpected: log it here, never show it to the client
  }

  res.status(status).json({ error: { code, message, ...(details && { details }) } });
}
