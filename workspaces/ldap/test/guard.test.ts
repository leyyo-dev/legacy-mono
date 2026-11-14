import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/legacy-ldap', () => import('@leyyo/legacy-ldap'));
