import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { LEGACY_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * The legacy system cannot be reached: a refused or dropped connection, a connect that timed out.
 * The only class that marks an optional connection down (503).
 */
@ErrorDef(FQN, {
  message: 'Legacy system {{connection}} is unavailable ({{op}})',
  internalParams: LEGACY_INTERNAL_PARAMS,
})
export class LegacyUnavailableError extends ServiceUnavailableError {}
