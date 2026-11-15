import { ErrorDef, TooManyRequestsError } from '@leyyo/core';

/**
 * The legacy system refused the operation: a limit of connections, size or rate, or it was too
 * busy or throttled the client (429, the user's decision of 2026-11-15: throttling and quotas of a
 * dependency are 429 in every leyyo package, never 504 or 503). The connection stays up.
 */
@ErrorDef({
  message: 'Legacy system {{connection}} refused the operation: a limit was reached ({{op}})',
  fqn: 'leyyo.legacy.LegacyQuotaError',
})
export class LegacyQuotaError extends TooManyRequestsError {}
