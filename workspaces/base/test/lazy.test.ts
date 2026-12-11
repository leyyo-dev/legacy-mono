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
  test('[legacy-t204] a connection that is not eager stays idle at start; nothing is opened', async () => {
    config.load({ sources: [testTool.source()] });
    const ftp = FakeLegacy.create('ftp').configure({}).attach();
    assert.equal(ftp.direction, 'outbound');
    assert.equal(ftp.$leyyo.isEager(), false);
    const host = new LegacyHost();
    await host.connect();
    const connection = connections.find('legacy', 'ftp');
    assert.equal(connection?.direction, 'outbound');
    assert.equal(connection.isEager, false);
    assert.equal(connection.isIdle, true);
    assert.equal(ftp.isConnected, false);
    assert.equal(ftp.openedClients.length, 0);
    await host.close();
  });

  test('[legacy-t205] concurrent first operations share one open', async () => {
    config.load({ sources: [testTool.source()] });
    const ftp = FakeLegacy.create('ftp').configure({}).attach();
    const host = new LegacyHost();
    await host.connect();
    let release: () => void = () => undefined;
    ftp.openGate = new Promise((resolve) => {
      release = resolve;
    });
    const calls = Promise.all([ftp.echo('a'), ftp.echo('b'), ftp.echo('c')]);
    release();
    assert.deepEqual(await calls, ['a', 'b', 'c']);
    assert.equal(ftp.openedClients.length, 1);
    assert.equal(connections.find('legacy', 'ftp')?.isIdle, false);
    assert.equal(await ftp.echo('d'), 'd');
    assert.equal(ftp.openedClients.length, 1);
    await host.close();
  });

  test('[legacy-t206] a first open that fails fails the operation; the next operation tries again', async () => {
    config.load({ sources: [testTool.source()] });
    const ftp = FakeLegacy.create('ftp').configure({}).attach();
    const host = new LegacyHost();
    // The server is down: the start no longer fails, the first operation does.
    ftp.failOpen = fakeLibraryError('unavailable', 'refused');
    await host.connect();
    const error = await testTool.rejectionOf(ftp.echo('a'));
    assert.ok(error instanceof LegacyUnavailableError);
    testMatch.like(error.params, { connection: 'ftp', op: 'connect' });
    assert.equal(ftp.isConnected, false);
    ftp.failOpen = undefined;
    assert.equal(await ftp.echo('a'), 'a');
    assert.equal(ftp.isConnected, true);
    assert.equal(ftp.openedClients.length, 1);
    await host.close();
  });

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

  test('[legacy-t208] the health check of an optional connection answers UP (idle) before the first operation, and asks the system after it; a required one is opened by its check', async () => {
    config.load({ sources: [testTool.source()] });
    const infra = testTool.infra();
    const ftp = FakeLegacy.create('ftp').configure({}).optional().attach();
    const needed = FakeLegacy.create('needed').configure({}).attach();
    const host = new LegacyHost();
    await host.connect();
    const check = infra.checks.get('legacy-ftp');
    assert.ok(check !== undefined);
    assert.equal(check.connection, connections.find('legacy', 'ftp'));
    testMatch.same(await check.check(new AbortController().signal), {
      status: 'UP',
      details: { connection: 'idle' },
    });
    // Readiness never opened it.
    assert.equal(ftp.isConnected, false);
    await ftp.echo('a');
    await check.check(new AbortController().signal);
    assert.ok(ftp.native.calls.includes('check'));
    // A required connection left idle is opened by its check, so a system that is down reads DOWN
    // before the first operation.
    assert.equal(needed.openedClients.length, 0);
    await infra.checks.get('legacy-needed')?.check(new AbortController().signal);
    assert.equal(needed.openedClients.length, 1);
    assert.equal(needed.isConnected, true);
    ftp.isDropped = true;
    await assert.rejects(
      Promise.resolve(check.check(new AbortController().signal)),
      LegacyUnavailableError,
    );
    await host.close();
  });

  test('[legacy-t209] the stop closes what opened, leaves an idle connection unopened, and no operation opens it after', async () => {
    config.load({ sources: [testTool.source()] });
    const used = FakeLegacy.create('used').configure({}).attach();
    const idle = FakeLegacy.create('idle').configure({}).attach();
    const host = new LegacyHost();
    await host.connect();
    await used.echo('a');
    const client = used.native;
    await host.close();
    assert.equal(client.isClosed, true);
    assert.equal(used.isConnected, false);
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
