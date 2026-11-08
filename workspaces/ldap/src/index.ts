import './guard.ts';
import './literals.ts';

export {
  LEGACY_LDAP_CONFIG,
  LegacyLdapConfig,
  type LegacyLdapOptions,
} from './config/ldap.config.ts';
export {
  LegacyLdap,
  LegacyLdapSetup,
  type LegacyLdapAttributes,
  type LegacyLdapEntry,
  type LegacyLdapFilter,
  type LegacyLdapNative,
  type LegacyLdapSearchOptions,
} from './ldap.ts';
export { LegacyLdapScopeItems, type LegacyLdapScope } from './legacy-ldap-scope.ts';
// The only ldapts of the process; applications import it from here (filters, `escapeFilter`,
// `Change`, `Attribute`).
export * as ldapts from 'ldapts';
