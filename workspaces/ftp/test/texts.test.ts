import { describe, expect, it } from 'vitest';
import { LegacyFtpSecurityItems } from '@leyyo/legacy-ftp';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every literal has an en text (the leyyo `txt` rule); the package has no error classes.
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[4.1] en texts', () => {
  it('[4.1.1] every security mode has a text', () => {
    const modes = texts['leyyo.legacy.ftp.LegacyFtpSecurity'] ?? {};
    expect(Object.keys(modes).sort()).toEqual([...LegacyFtpSecurityItems].sort());
  });
});
