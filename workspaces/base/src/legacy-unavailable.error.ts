import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from './namespace.ts';

/**
 * The legacy system cannot be reached: a refused or dropped connection, a connect that timed out.
 * The only class that marks an optional connection down (503).
 */
@ErrorDef(FQN, {
  message: 'Legacy system {{connection}} is unavailable ({{op}})',
})
export class LegacyUnavailableError extends ServiceUnavailableError {}
