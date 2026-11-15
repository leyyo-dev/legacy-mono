import { ErrorDef, NotFoundError } from '@leyyo/core';

/** What the operation names does not exist: a file, a folder, an entry, a mailbox, a message. */
@ErrorDef({
  message: 'Legacy system {{connection}} has no such item ({{op}})',
  fqn: 'leyyo.legacy.LegacyNotFoundError',
})
export class LegacyNotFoundError extends NotFoundError {}
