import { ErrorDef, GatewayTimeoutError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { LEGACY_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * One operation ran out of time, or the legacy system refused it for now (an FTP 450 or 451, an
 * IMAP `UNAVAILABLE` answer); retrying later may help (504). The connection stays up.
 */
@ErrorDef(FQN, {
  message: 'Legacy system {{connection}} did not finish the operation in time ({{op}})',
  internalParams: LEGACY_INTERNAL_PARAMS,
})
export class LegacyTimeoutError extends GatewayTimeoutError {}
