import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/legacy-ssh', () => import('@leyyo/legacy-ssh'));
