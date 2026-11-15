import { BadRequestError, ErrorDef } from '@leyyo/core';

/**
 * The legacy system refused the request itself: a wrong command, filter or argument, a SOAP fault
 * of the client.
 */
@ErrorDef({
  message: 'Legacy system {{connection}} refused the request ({{op}})',
  fqn: 'leyyo.legacy.LegacyRequestError',
})
export class LegacyRequestError extends BadRequestError {}
