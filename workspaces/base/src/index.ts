import './leyyo/guard.ts';
import './literals.ts';

export {
  LEGACY_DEFAULT_NAME,
  LegacyBase,
  type LegacyBaseLeyyo,
  type LegacyOptions,
  type LegacySettings,
} from './base.ts';
export { LEGACY_CONFIG, LegacyConfig } from './config/legacy.config.ts';
export { LegacyAuthenticationError } from './legacy-authentication.error.ts';
export { LegacyConflictError } from './legacy-conflict.error.ts';
export { LegacyNotFoundError } from './legacy-not-found.error.ts';
export { LegacyQuotaError } from './legacy-quota.error.ts';
export { LegacyRequestError } from './legacy-request.error.ts';
export { LegacySystemError } from './legacy-system.error.ts';
export { LegacyTimeoutError } from './legacy-timeout.error.ts';
export { LegacyUnavailableError } from './legacy-unavailable.error.ts';
export type { LegacyErrorClass } from './base.ts';
export type { LegacyFileBody, LegacyFileEntry, LegacyFiles, LegacyWriteOptions } from './files.ts';
export {
  LEGACY_DOWNLOAD_IDLE_TIMEOUT_MS,
  legacyDownloadGuard,
  type LegacyDownloadGuard,
  type LegacyDownloadGuardOptions,
} from './download-guard.ts';
export { LegacyHost } from './host.ts';
export { LegacyLibrary } from './library.ts';
export type { LegacyHook } from './hooks.ts';
export { InjectLegacy } from './inject.ts';
export {
  legacyMetrics,
  type LegacyMetrics,
  type LegacyOperation,
  type OperationResult,
} from './metrics.ts';
export { LegacyFileTypeItems, type LegacyFileType } from './legacy-file-type.ts';
export { legacies, type LegacyBaseClass, type LegacyPool } from './pool.ts';
export { LegacySetup, type LegacyFactory, type LegacySetupLeyyo } from './setup.ts';
