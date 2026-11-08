import {
  BadRequestError,
  BaseError,
  ConflictError,
  ErrorDef,
  NotFoundError,
  ServiceUnavailableError,
  TooManyRequestsError,
} from '@leyyo/core';

/** The legacy system cannot be reached: a refused or dropped connection, a timeout. */
@ErrorDef({
  message: 'Legacy system {{connection}} is unavailable ({{op}})',
  fqn: 'leyyo.legacy.LegacyUnavailableError',
})
export class LegacyUnavailableError extends ServiceUnavailableError {}

/** The legacy system refused the credentials or the rights of the connection. */
@ErrorDef({
  message: 'Legacy system {{connection}} refused the credentials ({{op}})',
  fqn: 'leyyo.legacy.LegacyAuthenticationError',
})
export class LegacyAuthenticationError extends ServiceUnavailableError {}

/** What the operation names does not exist: a file, a folder, an entry, a mailbox, a message. */
@ErrorDef({
  message: 'Legacy system {{connection}} has no such item ({{op}})',
  fqn: 'leyyo.legacy.LegacyNotFoundError',
})
export class LegacyNotFoundError extends NotFoundError {}

/** What the operation creates exists already, or the item is in use. */
@ErrorDef({
  message:
    'Legacy system {{connection}} refused the operation: the item exists or is in use ({{op}})',
  fqn: 'leyyo.legacy.LegacyConflictError',
})
export class LegacyConflictError extends ConflictError {}

/** The legacy system refused the operation: a limit of connections, size or rate. */
@ErrorDef({
  message: 'Legacy system {{connection}} refused the operation: a limit was reached ({{op}})',
  fqn: 'leyyo.legacy.LegacyQuotaError',
})
export class LegacyQuotaError extends TooManyRequestsError {}

/**
 * The legacy system refused the request itself: a wrong command, filter or argument, a SOAP fault
 * of the client.
 */
@ErrorDef({
  message: 'Legacy system {{connection}} refused the request ({{op}})',
  fqn: 'leyyo.legacy.LegacyRequestError',
})
export class LegacyRequestError extends BadRequestError {}

/** Any other failure of the legacy system or of its library. */
@ErrorDef({
  message: 'Legacy system {{connection}} failed ({{op}})',
  fqn: 'leyyo.legacy.LegacySystemError',
})
export class LegacySystemError extends BaseError {}

/** One of the error classes of the package. */
export type LegacyErrorClass =
  | typeof LegacyUnavailableError
  | typeof LegacyAuthenticationError
  | typeof LegacyNotFoundError
  | typeof LegacyConflictError
  | typeof LegacyQuotaError
  | typeof LegacyRequestError
  | typeof LegacySystemError;
