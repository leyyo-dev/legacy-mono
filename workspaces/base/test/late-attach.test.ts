import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  type BaseError,
  config,
  connections,
  Injectable,
  OnBootstrap,
  testResets,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { LegacyHost, LegacyUnavailableError, legacies } from '@leyyo/legacy';
import { FakeLegacy, fakeLibraryError } from './fake.ts';

afterEach(async () => {
  connections.$testReset();
  legacies.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

/** What the application's bootstrap hook of a test does; set by the test before the start. */
const steps: { bootstrap: () => Promise<void> | void } = {
  bootstrap: () => undefined,
};

/** An application class whose bootstrap hook runs after `LegacyHost` opened the connections. */
@Injectable()
class AppSetup {
  @OnBootstrap({ after: [LegacyHost] })
  async attach(): Promise<void> {
    await steps.bootstrap();
  }
}

function load(env: Record<string, string> = {}): void {
  config.load({ sources: [testTool.source(env, 'env')] });
}

describe('legacy connections attached after the host took its list (record-39)', () => {
  test('[legacy-t245] a connection attached in a bootstrap hook after the host has its health check and opens on its first operation', async () => {
    const infra = testTool.infra();
    load();
    let late: FakeLegacy | undefined;
    steps.bootstrap = () => {
      late = FakeLegacy.create('late').configure({ eager: false }).attach();
    };
    const lifecycle = testTool.lifecycle([LegacyHost, AppSetup]);
    await lifecycle.start();
    try {
      assert.ok(late !== undefined);
      assert.equal(late.isConnected, false);
      assert.equal(connections.find('legacy', 'late')?.isIdle, true);
      assert.ok(infra.checks.has('legacy-late'));
      assert.equal(await late.echo('hi'), 'hi');
      assert.equal(late.isConnected, true);
      assert.equal(late.openedClients.length, 1);
    } finally {
      await lifecycle.stop();
    }
  });

  test('[legacy-t246] an eager connection attached in a bootstrap hook that cannot open fails the start with LegacyUnavailableError', async () => {
    load({ CONNECTIONS_START_TRIES: '1' });
    steps.bootstrap = () => {
      const late = FakeLegacy.create('late').configure({ eager: true }).attach();
      late.failOpen = fakeLibraryError('unavailable', 'refused');
    };
    const lifecycle = testTool.lifecycle([LegacyHost, AppSetup]);
    const error = (await testTool.rejectionOf(lifecycle.start())) as BaseError;
    testMatch.like(error.params, { target: 'LegacyHost', member: 'connectLate' });
    assert.ok(error.$causes[0] instanceof LegacyUnavailableError, String(error.$causes[0]));
    assert.equal(lifecycle.state, 'failed');
  });

  test('[legacy-t247] a connection attached while the application runs opens on its first operation and closes at shutdown', async () => {
    load();
    steps.bootstrap = () => undefined;
    const lifecycle = testTool.lifecycle([LegacyHost, AppSetup]);
    await lifecycle.start();
    const late = FakeLegacy.create('runtime').configure({ eager: false }).attach();
    try {
      assert.equal(await late.echo('hi'), 'hi');
      assert.deepEqual(
        late.openedClients.map((c) => c.isClosed),
        [false],
      );
    } finally {
      await lifecycle.stop();
    }
    assert.equal(late.isConnected, false);
    assert.deepEqual(
      late.openedClients.map((c) => c.isClosed),
      [true],
    );
    // The watch ended with the host: one attached after the shutdown is not opened.
    const after = FakeLegacy.create('after').configure({ eager: true }).attach();
    await testTool.flush();
    assert.equal(after.openedClients.length, 0);
  });
});
