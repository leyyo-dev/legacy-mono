import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, logger, testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { LegacyHost, LegacyUnavailableError, legacies } from '@leyyo/legacy';
import { FakeLegacy, fakeLibraryError } from './fake.ts';

afterEach(async () => {
  connections.$testReset();
  legacies.$testReset();
  config.$testReset();
  // Unplugs the recorder of the core contracts (healthChecks, metricFactory, drainNeeds).
  await testResets.$testRun();
});

describe('a legacy connection opened on its first operation', () => {
  test('[legacy-t207] eager: true and LEGACY_EAGER open the connection at start; LEGACY_EAGER wins', async () => {
    config.load({ sources: [testTool.source()] });
    const eager = FakeLegacy.create('eager').configure({ eager: true }).attach();
    const lazy = FakeLegacy.create('lazy').configure({}).attach();
    const host = new LegacyHost();
    await host.connect();
    assert.equal(eager.isConnected, true);
    assert.equal(connections.find('legacy', 'eager')?.isEager, true);
    assert.equal(lazy.isConnected, false);
    // An eager connection that cannot open stops the start, as every connection did before.
    await host.close();
    connections.$testReset();
    legacies.$testReset();
    config.$testReset();
    const broken = FakeLegacy.create('broken').configure({ eager: true }).attach();
    broken.failOpen = fakeLibraryError('unavailable', 'refused');
    config.load({ sources: [testTool.source({ CONNECTIONS_START_TRIES: 1 })] });
    await assert.rejects(new LegacyHost().connect(), LegacyUnavailableError);
    connections.$testReset();
    legacies.$testReset();
    config.$testReset();
    config.load({ sources: [testTool.source({ LEGACY_EAGER: 'true' })] });
    const forced = FakeLegacy.create('forced').configure({ eager: false }).attach();
    assert.equal(forced.$leyyo.isEager(), true);
    const again = new LegacyHost();
    await again.connect();
    assert.equal(forced.isConnected, true);
    await again.close();
    connections.$testReset();
    legacies.$testReset();
    config.$testReset();
    config.load({ sources: [testTool.source({ LEGACY_EAGER: 'false' })] });
    const held = FakeLegacy.create('held').configure({ eager: true }).attach();
    const third = new LegacyHost();
    await third.connect();
    assert.equal(held.isConnected, false);
    await third.close();
  });

  test('[legacy-t209] the stop leaves an idle connection unopened, and no operation opens it after', async () => {
    config.load({ sources: [testTool.source()] });
    const idle = FakeLegacy.create('idle').configure({}).attach();
    const host = new LegacyHost();
    await host.connect();
    await host.close();
    assert.equal(idle.isConnected, false);
    assert.equal(idle.openedClients.length, 0);
    // The area stopped: its connections never open again.
    await assert.rejects(idle.echo('a'), LegacyUnavailableError);
    assert.equal(idle.openedClients.length, 0);
  });

  test('[legacy-t230] the start logs a connection left for its first use once, and its first open once', async () => {
    const lines = logger.$testCapture();
    try {
      config.load({ sources: [testTool.source()] });
      const ftp = FakeLegacy.create('ftp').configure({}).attach();
      const mail = FakeLegacy.create('mail').configure({}).attach();
      const host = new LegacyHost();
      await host.connect();
      const left = lines.filter((l) => l.message === 'connection left for its first use');
      testMatch.same(
        left.map((l) => l.fields?.['connection']),
        ['ftp', 'mail'],
      );
      await Promise.all([ftp.echo('a'), ftp.echo('b')]);
      await ftp.echo('c');
      await mail.echo('d');
      const opened = lines.filter((l) => l.message === 'connection opened on its first use');
      testMatch.same(
        opened.map((l) => l.fields?.['connection']),
        ['ftp', 'mail'],
      );
      await host.close();
    } finally {
      logger.$testReset();
    }
  });
});
