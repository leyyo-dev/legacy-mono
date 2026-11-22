import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { LegacySoapPasswordTypeItems, LegacySoapSecurityItems } from '@leyyo/legacy-soap';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every literal has an en text (the leyyo `txt` rule); the package has no error classes.
const texts = en as Record<string, Record<string, string> | undefined>;

describe('en texts', () => {
  test('[legacy-t170] every security mode has a text', () => {
    const items = texts['leyyo.legacy.soap.LegacySoapSecurity'] ?? {};
    testMatch.same(Object.keys(items).sort(), [...LegacySoapSecurityItems].sort());
  });

  test('[legacy-t171] every password type has a text', () => {
    const items = texts['leyyo.legacy.soap.LegacySoapPasswordType'] ?? {};
    testMatch.same(Object.keys(items).sort(), [...LegacySoapPasswordTypeItems].sort());
  });
});
