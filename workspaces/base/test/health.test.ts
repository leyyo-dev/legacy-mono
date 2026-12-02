import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, ServiceUnavailableError, testResets } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  LegacyAuthenticationError,
  LegacyHost,
  LegacyTimeoutError,
  LegacyUnavailableError,
  legacies,
} from '@leyyo/legacy';
import { FakeLegacy, fakeLibraryError } from './fake.ts';

afterEach(async () => {
  vi.useRealTimers();
  connections.$testReset();
  legacies.$testReset();
  config.$testReset();
  // Unplugs the recorder of the core contracts (healthChecks, metricFactory, drainNeeds).
  await testResets.$testRun();
});

describe('health checks', () => {
  test('[legacy-t34] every connection gets a non-critical check in healthChecks of the core', async () => {
    config.load({ sources: [testTool.source()] });
    const infra = testTool.infra();
    const main = FakeLegacy.create('main').configure({ eager: true }).attach();
    const host = new LegacyHost();
    await host.connect();
    const check = infra.checks.get('legacy-main');
    assert.ok(check !== undefined);
    assert.equal(check.critical, false);
    await check.check(new AbortController().signal);
    assert.ok(main.native.calls.includes('check'));
    await main.close();
    await host.close();
  });

  test('[legacy-t35] ping fails on a closed connection', async () => {
    const db = FakeLegacy.create('closed').configure({}).attach();
    await assert.rejects(db.ping(), LegacyUnavailableError);
  });
  test('[legacy-t36] a refused right or a timed-out operation fails that call only; the connection stays up', async () => {
    config.load({ sources: [testTool.source()] });
    const ftp = FakeLegacy.create('ftp').configure({ eager: true }).optional().attach();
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

  test('[legacy-t37] an unavailable error that is not the system of the connection leaves the connection up', async () => {
    config.load({ sources: [testTool.source()] });
    const ftp = FakeLegacy.create('ftp').configure({ eager: true }).optional().attach();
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
