import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from './namespace.ts';

/**
 * The legacy system refused the request itself: a wrong command, filter or argument, a SOAP fault
 * of the client.
 */
@ErrorDef(FQN, {
  message: 'Legacy system {{connection}} refused the request ({{op}})',
})
export class LegacyRequestError extends BadRequestError {}
