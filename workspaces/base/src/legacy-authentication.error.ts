import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { LEGACY_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * The legacy system refused the credentials or the rights of the connection (a permission denied
 * on one operation too): a problem of the setup (500), not of the connection, so it never marks
 * the connection down.
 */
@ErrorDef(FQN, {
  message: 'Legacy system {{connection}} refused the credentials or the rights ({{op}})',
  internalParams: LEGACY_INTERNAL_PARAMS,
})
export class LegacyAuthenticationError extends BaseError {}
