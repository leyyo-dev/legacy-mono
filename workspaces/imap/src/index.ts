import './guard.ts';

export {
  LEGACY_IMAP_CONFIG,
  LegacyImapConfig,
  type LegacyImapOptions,
} from './config/imap.config.ts';
export {
  LegacyImap,
  LegacyImapSetup,
  type LegacyImapFetchQuery,
  type LegacyImapMailbox,
  type LegacyImapMessage,
  type LegacyImapNative,
  type LegacyImapQuery,
} from './imap.ts';
// The only imapflow of the process; applications import it from here.
export * as imapflow from 'imapflow';
