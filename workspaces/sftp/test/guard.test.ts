import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/legacy-sftp', () => import('@leyyo/legacy-sftp'));
