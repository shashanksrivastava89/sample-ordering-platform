/**
 * Error helpers. `expose: true` means the message is safe to show a user verbatim —
 * anything without it surfaces as a generic message and is logged server-side.
 */

export function httpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  Object.assign(err, extra);
  return err;
}

export const badRequest = (msg, extra) => httpError(400, msg, extra);
export const forbidden = (msg = 'You do not have access to this.', extra) => httpError(403, msg, extra);
export const notFound = (msg = 'Not found.', extra) => httpError(404, msg, extra);
export const conflict = (msg, extra) => httpError(409, msg, extra);
export const notImplemented = (msg, extra) => httpError(501, msg, extra);

/** Wrap an async route handler so rejected promises reach the error middleware. */
export function wrap(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}
