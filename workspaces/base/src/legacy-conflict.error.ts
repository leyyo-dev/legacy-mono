import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { LEGACY_INTERNAL_PARAMS } from './internal-params.ts';

/** What the operation creates exists already, or the item is in use. */
@ErrorDef(FQN, {
  message:
    'Legacy system {{connection}} refused the operation: the item exists or is in use ({{op}})',
  internalParams: LEGACY_INTERNAL_PARAMS,
})
export class LegacyConflictError extends ConflictError {}
