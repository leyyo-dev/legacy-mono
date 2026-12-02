/**
 * The ldapts library the driver uses, the only one of the process, for applications that need it
 * (filters, `escapeFilter`, `Change`, `Attribute`): `import { ldapts } from
 * '@leyyo/legacy-ldap/sdk'`. Kept out of the main entry, so importing the driver loads no library;
 * the driver loads it when its connection opens.
 */
export * as ldapts from 'ldapts';
