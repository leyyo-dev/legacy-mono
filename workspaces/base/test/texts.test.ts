import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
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

describe('en texts', () => {
  test('[legacy-t42] every error class has a text', () => {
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
      assert.equal(typeof errors[cls.name], 'string', cls.name);
    }
    testMatch.same(Object.keys(errors).sort(), classes.map((c) => c.name).sort());
  });

  test('[legacy-t43] every file type has a text', () => {
    const types = texts['leyyo.legacy.LegacyFileType'] ?? {};
    testMatch.same(Object.keys(types).sort(), [...LegacyFileTypeItems].sort());
  });
});
