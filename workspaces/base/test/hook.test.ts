import { afterEach, describe, expect, it } from 'vitest';
import type { HookTransport, SourceClosed, SourceOpened } from '@leyyo/core';
import { legacies, type LegacyOptions } from '@leyyo/legacy';
import { FakeLegacy } from './fake.ts';

/** Waits until the hooks' calls, which are not awaited, ran. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** A transport that keeps what it is sent. */
function fakeTransport(sent: { channel: string; data: object }[]): HookTransport {
  return {
    send: (channel, data) => {
      sent.push({ channel, data });
      return Promise.resolve();
    },
    request: () => Promise.reject(new Error('no request')),
    consume: () => Promise.resolve(() => Promise.resolve()),
  };
}

afterEach(() => {
  legacies.$testReset();
});

describe('[8.1] hooks (docs/hooks.md)', () => {
  it('[8.1.1] a hook object and a transport get opened and closed', async () => {
    const opened: SourceOpened[] = [];
    const closed: SourceClosed[] = [];
    const sent: { channel: string; data: object }[] = [];
    legacies.hook({ opened: (e) => void opened.push(e), closed: (e) => void closed.push(e) });
    legacies.hook(fakeTransport(sent));
    const db = FakeLegacy.create('files').configure({ timeoutMs: 500 }).attach();
    await db.connect();
    await settle();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      area: 'legacy',
      tech: 'fake',
      name: 'files',
      driver: 'FakeLegacy',
      given: 'options',
      fields: { timeoutMs: 500 },
      omitted: [],
      hasNative: false,
    });
    expect(opened[0]?.sharedWith).toBeUndefined();
    expect(Number.isNaN(Date.parse(opened[0]?.openedAt ?? ''))).toBe(false);
    await db.close();
    await settle();
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ area: 'legacy', tech: 'fake', name: 'files' });
    expect(closed[0]?.openMs).toBeGreaterThanOrEqual(0);
    expect(sent.map((s) => s.channel)).toEqual(['legacy.opened', 'legacy.closed']);
    expect(sent[0]?.data).toEqual(opened[0]);
  });

  it('[8.1.2] without a hook nothing is built', async () => {
    let reads = 0;
    // A field only the hook's event reads, counting its reads.
    const probe = {
      get probe(): string {
        reads += 1;
        return 'probe';
      },
    };
    const db = FakeLegacy.create()
      .configure(probe as LegacyOptions)
      .attach();
    await db.connect();
    await db.close();
    await settle();
    expect(reads).toBe(0);
    legacies.hook({});
    await db.connect();
    await settle();
    expect(reads).toBeGreaterThan(0);
  });

  it('[8.1.3] a failing hook does not fail connect or close', async () => {
    legacies.hook({
      opened: () => {
        throw new Error('sync');
      },
      closed: () => Promise.reject(new Error('down')),
    });
    legacies.hook({ opened: () => Promise.reject(new Error('down')) });
    const db = FakeLegacy.create().configure({}).attach();
    await expect(db.connect()).resolves.toBeUndefined();
    expect(db.isConnected).toBe(true);
    await expect(db.close()).resolves.toBeUndefined();
    await settle();
  });

  it('[8.1.4] $testReset forgets the hooks', async () => {
    const opened: SourceOpened[] = [];
    legacies.hook({ opened: (e) => void opened.push(e) });
    legacies.$testReset();
    const db = FakeLegacy.create().configure({}).attach();
    await db.connect();
    await settle();
    expect(opened).toHaveLength(0);
  });
});
