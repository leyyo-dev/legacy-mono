import type * as Imapflow from 'imapflow';
import { LegacyLibrary } from '@leyyo/legacy';

/** imapflow, loaded when the first IMAP connection opens (`imapflow` of `/sdk` for applications). */
export const imapflowLibrary = new LegacyLibrary<typeof Imapflow>(() => import('imapflow'));
