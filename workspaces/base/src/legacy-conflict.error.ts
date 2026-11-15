import { ConflictError, ErrorDef } from '@leyyo/core';

/** What the operation creates exists already, or the item is in use. */
@ErrorDef({
  message:
    'Legacy system {{connection}} refused the operation: the item exists or is in use ({{op}})',
  fqn: 'leyyo.legacy.LegacyConflictError',
})
export class LegacyConflictError extends ConflictError {}
