import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';

/**
 * The legacy system cannot be reached: a refused or dropped connection, a connect that timed out.
 * The only class that marks an optional connection down (503).
 */
@ErrorDef({
  message: 'Legacy system {{connection}} is unavailable ({{op}})',
  fqn: 'leyyo.legacy.LegacyUnavailableError',
})
export class LegacyUnavailableError extends ServiceUnavailableError {}
