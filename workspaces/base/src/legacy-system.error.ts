import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { LEGACY_INTERNAL_PARAMS } from './internal-params.ts';

/** Any other failure of the legacy system or of its library. */
@ErrorDef(FQN, {
  message: 'Legacy system {{connection}} failed ({{op}})',
  internalParams: LEGACY_INTERNAL_PARAMS,
})
export class LegacySystemError extends BaseError {}
