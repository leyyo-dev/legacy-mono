import './guard.ts';
import './literals.ts';

export {
  LEGACY_SOAP_CONFIG,
  LegacySoapConfig,
  type LegacySoapConf,
  type LegacySoapHeader,
  type LegacySoapOptions,
} from './config/soap.config.ts';
export {
  LegacySoapPasswordTypeItems,
  type LegacySoapPasswordType,
} from './legacy-soap-password-type.ts';
export { LegacySoapSecurityItems, type LegacySoapSecurity } from './legacy-soap-security.ts';
export {
  LegacySoap,
  LegacySoapSetup,
  type LegacySoapCallOptions,
  type LegacySoapNative,
  type LegacySoapOperation,
  type LegacySoapResult,
  type LegacySoapTls,
} from './soap.ts';
// The only soap library of the process; applications import it from here.
export * as soap from 'soap';
