import { ErrorDef, GatewayTimeoutError } from '@leyyo/core';

/**
 * One operation ran out of time, or the legacy system refused it for now (an FTP 450 or 451, an
 * IMAP `UNAVAILABLE` answer); retrying later may help (504). The connection stays up.
 */
@ErrorDef({
  message: 'Legacy system {{connection}} did not finish the operation in time ({{op}})',
  fqn: 'leyyo.legacy.LegacyTimeoutError',
})
export class LegacyTimeoutError extends GatewayTimeoutError {}
