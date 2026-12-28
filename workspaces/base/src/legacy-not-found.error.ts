import { ErrorDef, NotFoundError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { LEGACY_INTERNAL_PARAMS } from './internal-params.ts';

/** What the operation names does not exist: a file, a folder, an entry, a mailbox, a message. */
@ErrorDef(FQN, {
  message: 'Legacy system {{connection}} has no such item ({{op}})',
  internalParams: LEGACY_INTERNAL_PARAMS,
})
export class LegacyNotFoundError extends NotFoundError {}
