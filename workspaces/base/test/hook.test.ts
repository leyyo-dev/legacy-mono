import { afterEach, describe, test } from 'vitest';
import { sourceHooks, type SourceOpened } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { legacies } from '@leyyo/legacy';
import { FakeLegacy } from './fake.ts';

// The hooks of the area and of one connection are in the contract suite (contract.test.ts, [9.7]
// and [9.8]); this is what a legacy connection reports.

afterEach(() => {
  legacies.$testReset();
  sourceHooks.$testReset();
});

describe('[8.1] hooks (docs/hooks.md)', () => {
  test('[8.1.1] a hook object and a transport get opened and closed', async () => {
    const opened: SourceOpened[] = [];
    const transport = testTool.transport();
    legacies.hook({ opened: (e) => void opened.push(e) });
    legacies.hook(transport);
    const db = FakeLegacy.create('files').configure({ timeoutMs: 500 }).attach();
    await db.connect();
    await db.close();
    await testTool.settle();
    testMatch.like(opened[0], {
      area: 'legacy',
      tech: 'fake',
      name: 'files',
      driver: 'FakeLegacy',
      given: 'options',
      fields: { timeoutMs: 500 },
      omitted: [],
      hasNative: false,
    });
    testMatch.same(
      transport.sent.map((s) => s.channel),
      ['legacy.opened', 'legacy.closed'],
    );
    testMatch.same(transport.sent[0]?.data, opened[0]);
  });
});
