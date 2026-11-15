import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { LegacyLdapScopeItems } from '@leyyo/legacy-ldap';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every literal has an en text (the leyyo `txt` rule); the package has no error classes.
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[4.1] en texts', () => {
  test('[4.1.1] every scope has a text', () => {
    const scopes = texts['leyyo.legacy.ldap.LegacyLdapScope'] ?? {};
    testMatch.same(Object.keys(scopes).sort(), [...LegacyLdapScopeItems].sort());
  });
});
