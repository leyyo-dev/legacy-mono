import { describe, expect, it } from 'vitest';
import {
  LegacyAuthenticationError,
  LegacyConflictError,
  LegacyNotFoundError,
  LegacyQuotaError,
  LegacyRequestError,
  LegacySystemError,
  LegacyFileTypeItems,
  LegacyTimeoutError,
  LegacyUnavailableError,
} from '@leyyo/legacy';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported error class and every literal has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[2.1] en texts', () => {
  it('[2.1.1] every error class has a text', () => {
    const errors = texts['leyyo.legacy.error'] ?? {};
    const classes = [
      LegacyAuthenticationError,
      LegacyConflictError,
      LegacyNotFoundError,
      LegacyQuotaError,
      LegacyRequestError,
      LegacySystemError,
      LegacyTimeoutError,
      LegacyUnavailableError,
    ];
    for (const cls of classes) {
      expect(errors[cls.name], cls.name).toBeTypeOf('string');
    }
    expect(Object.keys(errors).sort()).toEqual(classes.map((c) => c.name).sort());
  });

  it('[2.1.2] every file type has a text', () => {
    const types = texts['leyyo.legacy.LegacyFileType'] ?? {};
    expect(Object.keys(types).sort()).toEqual([...LegacyFileTypeItems].sort());
  });
});
