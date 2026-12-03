import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Logger, ServiceUnavailableError, sourceHooks, type SourceOpened } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { legacies } from '@leyyo/legacy';
import { FakeLegacy } from './fake.ts';

// The hooks of the area and of one connection are in the contract suite (contract.test.ts);
// this is what a legacy connection reports.

afterEach(() => {
  vi.restoreAllMocks();
  legacies.$testReset();
  sourceHooks.$testReset();
});

describe('hooks (docs/hooks.md)', () => {
  test('[legacy-t38] a hook object and a transport get opened and closed', async () => {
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

  test('[legacy-t229] hooks are never awaited by connect or close; a failing one is logged and dropped', async () => {
    const warn = vi.fn();
    vi.spyOn(Logger.prototype as unknown as Record<'warn', unknown>, 'warn', 'get').mockReturnValue(
      warn,
    );
    // A hook that never settles: connect and close still end.
    legacies.hook({ opened: () => new Promise<void>(() => undefined), closed: () => undefined });
    const failure = new ServiceUnavailableError();
    legacies.hook({
      opened: () => {
        throw failure;
      },
      closed: () => Promise.reject(failure),
    });
    const db = FakeLegacy.create('hooked').configure({}).attach();
    await db.connect();
    assert.equal(db.isConnected, true);
    await db.close();
    assert.equal(db.isConnected, false);
    await testTool.settle();
    assert.ok(warn.mock.calls.length >= 2);
    for (const call of warn.mock.calls) {
      assert.equal(call[0], 'a hook failed');
    }
  });
});
