import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/legacy-soap', () => import('@leyyo/legacy-soap'));
