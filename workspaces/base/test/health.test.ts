import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, ServiceUnavailableError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import '@leyyo/app-infra';
import { health } from '@leyyo/app-infra';
import {
  LegacyAuthenticationError,
  LegacyHost,
  LegacyTimeoutError,
  LegacyUnavailableError,
  legacies,
} from '@leyyo/legacy';
import { FakeLegacy, fakeLibraryError } from './fake.ts';

afterEach(() => {
  vi.useRealTimers();
  connections.$testReset();
  legacies.$testReset();
  health.$testReset();
  config.$testReset();
});

describe('[5.1] health checks', () => {
  test('[5.1.1] every connection gets a non-critical check once @leyyo/app-infra is loaded', async () => {
    config.load({ sources: [testTool.source()] });
    const main = FakeLegacy.create('main').configure({}).attach();
    const host = new LegacyHost();
    await host.connect();
    testMatch.like((await health.check()).components['legacy-main'], {
      status: 'UP',
      critical: false,
    });
    assert.ok(main.native.calls.includes('check'));
    await main.close();
    await host.close();
  });

  test('[5.1.2] ping fails on a closed connection', async () => {
    const db = FakeLegacy.create('closed').configure({}).attach();
    await assert.rejects(db.ping(), LegacyUnavailableError);
  });
  test('[5.1.6] a refused right or a timed-out operation fails that call only; the connection stays up', async () => {
    config.load({ sources: [testTool.source()] });
    const ftp = FakeLegacy.create('ftp').configure({}).optional().attach();
    const host = new LegacyHost();
    await host.connect();
    ftp.native.next = fakeLibraryError('auth', 'permission denied');
    const denied = await testTool.rejectionOf(ftp.echo('hi'));
    assert.ok(denied instanceof LegacyAuthenticationError);
    assert.ok(!(denied instanceof ServiceUnavailableError));
    assert.equal(denied.params['$status'], undefined);
    ftp.native.next = fakeLibraryError('timeout', 'timed out');
    const late = await testTool.rejectionOf(ftp.echo('hi'));
    assert.ok(late instanceof LegacyTimeoutError);
    assert.equal(late.params['$status'], 504);
    assert.equal(connections.find('legacy', 'ftp')?.isUp, true);
    assert.equal(await ftp.echo('hi'), 'hi');
    await host.close();
  });

  test('[5.1.7] an unavailable error that is not the system of the connection leaves the connection up', async () => {
    config.load({ sources: [testTool.source()] });
    const ftp = FakeLegacy.create('ftp').configure({}).optional().attach();
    const host = new LegacyHost();
    await host.connect();
    // As a stream of the caller would fail inside a transfer: another service is down.
    const foreign = new ServiceUnavailableError();
    ftp.native.next = foreign;
    assert.equal(await testTool.rejectionOf(ftp.echo('hi')), foreign);
    assert.equal(connections.find('legacy', 'ftp')?.isUp, true);
    ftp.native.next = fakeLibraryError('unavailable', 'reset');
    await assert.rejects(ftp.echo('hi'), LegacyUnavailableError);
    assert.equal(connections.find('legacy', 'ftp')?.isUp, false);
    await host.close();
  });
});
