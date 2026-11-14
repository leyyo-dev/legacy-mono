import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/legacy', () => import('@leyyo/legacy'));
