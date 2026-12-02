import type * as Ldapts from 'ldapts';
import { LegacyLibrary } from '@leyyo/legacy';

/** ldapts, loaded when the first LDAP connection opens (`ldapts` of `/sdk` for applications). */
export const ldaptsLibrary = new LegacyLibrary<typeof Ldapts>(() => import('ldapts'));
