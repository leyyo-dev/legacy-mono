import { describe, expect, it } from 'vitest';
import { LegacySoapPasswordTypeItems, LegacySoapSecurityItems } from '@leyyo/legacy-soap';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every literal has an en text (the leyyo `txt` rule); the package has no error classes.
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[2.1] en texts', () => {
  it('[2.1.1] every security mode has a text', () => {
    const items = texts['leyyo.legacy.soap.LegacySoapSecurity'] ?? {};
    expect(Object.keys(items).sort()).toEqual([...LegacySoapSecurityItems].sort());
  });

  it('[2.1.2] every password type has a text', () => {
    const items = texts['leyyo.legacy.soap.LegacySoapPasswordType'] ?? {};
    expect(Object.keys(items).sort()).toEqual([...LegacySoapPasswordTypeItems].sort());
  });
});
