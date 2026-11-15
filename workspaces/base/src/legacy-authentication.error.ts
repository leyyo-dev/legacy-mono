import { BaseError, ErrorDef } from '@leyyo/core';

/**
 * The legacy system refused the credentials or the rights of the connection (a permission denied
 * on one operation too): a problem of the setup (500), not of the connection, so it never marks
 * the connection down.
 */
@ErrorDef({
  message: 'Legacy system {{connection}} refused the credentials or the rights ({{op}})',
  fqn: 'leyyo.legacy.LegacyAuthenticationError',
})
export class LegacyAuthenticationError extends BaseError {}
