/**
 * The imapflow library the driver uses, the only one of the process, for applications that need
 * it: `import { imapflow } from '@leyyo/legacy-imap/sdk'`. Kept out of the main entry, so importing
 * the driver loads no library; the driver loads it when its connection opens.
 */
export * as imapflow from 'imapflow';
