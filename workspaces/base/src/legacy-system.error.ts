import { BaseError, ErrorDef } from '@leyyo/core';

/** Any other failure of the legacy system or of its library. */
@ErrorDef({
  message: 'Legacy system {{connection}} failed ({{op}})',
  fqn: 'leyyo.legacy.LegacySystemError',
})
export class LegacySystemError extends BaseError {}
