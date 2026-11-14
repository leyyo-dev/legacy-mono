import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/legacy-imap', () => import('@leyyo/legacy-imap'));
