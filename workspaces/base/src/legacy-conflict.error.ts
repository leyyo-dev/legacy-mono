import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from './namespace.ts';

/** What the operation creates exists already, or the item is in use. */
@ErrorDef(FQN, {
  message:
    'Legacy system {{connection}} refused the operation: the item exists or is in use ({{op}})',
})
export class LegacyConflictError extends ConflictError {}
