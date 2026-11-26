import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './namespace.ts';

/** Any other failure of the legacy system or of its library. */
@ErrorDef(FQN, {
  message: 'Legacy system {{connection}} failed ({{op}})',
})
export class LegacySystemError extends BaseError {}
