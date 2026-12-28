import { ErrorDef, TooManyRequestsError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { LEGACY_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * The legacy system refused the operation: a limit of connections, size or rate, or it was too
 * busy or throttled the client (429, the user's decision of 2026-11-15: throttling and quotas of a
 * dependency are 429 in every leyyo package, never 504 or 503). The connection stays up.
 */
@ErrorDef(FQN, {
  message: 'Legacy system {{connection}} refused the operation: a limit was reached ({{op}})',
  internalParams: LEGACY_INTERNAL_PARAMS,
})
export class LegacyQuotaError extends TooManyRequestsError {}
