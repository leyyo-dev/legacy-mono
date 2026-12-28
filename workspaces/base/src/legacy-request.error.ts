import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { LEGACY_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * The legacy system refused the request itself: a wrong command, filter or argument, a SOAP fault
 * of the client.
 */
@ErrorDef(FQN, {
  message: 'Legacy system {{connection}} refused the request ({{op}})',
  internalParams: LEGACY_INTERNAL_PARAMS,
})
export class LegacyRequestError extends BadRequestError {}
