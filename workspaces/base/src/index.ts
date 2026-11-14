import './guard.ts';
import './literals.ts';

export {
  LEGACY_DEFAULT_NAME,
  LegacyBase,
  type LegacyBaseLeyyo,
  type LegacyOptions,
  type LegacySettings,
} from './base.ts';
export {
  LegacyAuthenticationError,
  LegacyConflictError,
  LegacyNotFoundError,
  LegacyQuotaError,
  LegacyRequestError,
  LegacySystemError,
  LegacyTimeoutError,
  LegacyUnavailableError,
  type LegacyErrorClass,
} from './errors.ts';
export type { LegacyFileBody, LegacyFileEntry, LegacyFiles, LegacyWriteOptions } from './files.ts';
export { LegacyHost } from './host.ts';
export type { LegacyHook } from './hooks.ts';
export { InjectLegacy } from './inject.ts';
export {
  legacyMetrics,
  type LegacyMetrics,
  type LegacyOperation,
  type MetricFactory,
  type OperationResult,
} from './metrics.ts';
export { LegacyFileTypeItems, type LegacyFileType } from './legacy-file-type.ts';
export { legacies, type LegacyBaseClass, type LegacyPool } from './pool.ts';
export { LegacySetup, type LegacyFactory, type LegacySetupLeyyo } from './setup.ts';
