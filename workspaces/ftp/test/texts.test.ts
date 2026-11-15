import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { LegacyFtpSecurityItems } from '@leyyo/legacy-ftp';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every literal has an en text (the leyyo `txt` rule); the package has no error classes.
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[4.1] en texts', () => {
  test('[4.1.1] every security mode has a text', () => {
    const modes = texts['leyyo.legacy.ftp.LegacyFtpSecurity'] ?? {};
    testMatch.same(Object.keys(modes).sort(), [...LegacyFtpSecurityItems].sort());
  });
});
