import { ErrorDef, NotFoundError } from '@leyyo/core';
import { FQN } from './namespace.ts';

/** What the operation names does not exist: a file, a folder, an entry, a mailbox, a message. */
@ErrorDef(FQN, {
  message: 'Legacy system {{connection}} has no such item ({{op}})',
})
export class LegacyNotFoundError extends NotFoundError {}
