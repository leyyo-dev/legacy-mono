import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/legacy-ftp', () => import('@leyyo/legacy-ftp'));
