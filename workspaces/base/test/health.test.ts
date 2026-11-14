import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, connections, ServiceUnavailableError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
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
  it('[5.1.1] every connection gets a non-critical check once @leyyo/app-infra is loaded', async () => {
    config.load({ sources: [testTool.source()] });
    const main = FakeLegacy.create('main').configure({}).attach();
    const host = new LegacyHost();
    await host.connect();
    expect((await health.check()).components['legacy-main']).toMatchObject({
      status: 'UP',
      critical: false,
    });
    expect(main.native.calls).toContain('check');
    await main.close();
    await host.close();
  });

  it('[5.1.2] ping fails on a closed connection', async () => {
    const db = FakeLegacy.create('closed').configure({}).attach();
    await expect(db.ping()).rejects.toThrow(LegacyUnavailableError);
  });
  it('[5.1.6] a refused right or a timed-out operation fails that call only; the connection stays up', async () => {
    config.load({ sources: [testTool.source()] });
    const ftp = FakeLegacy.create('ftp').configure({}).optional().attach();
    const host = new LegacyHost();
    await host.connect();
    ftp.native.next = fakeLibraryError('auth', 'permission denied');
    const denied = await testTool.rejectionOf(ftp.echo('hi'));
    expect(denied).toBeInstanceOf(LegacyAuthenticationError);
    expect(denied).not.toBeInstanceOf(ServiceUnavailableError);
    expect((denied as LegacyAuthenticationError).params['$status']).toBeUndefined();
    ftp.native.next = fakeLibraryError('timeout', 'timed out');
    const late = await testTool.rejectionOf(ftp.echo('hi'));
    expect(late).toBeInstanceOf(LegacyTimeoutError);
    expect((late as LegacyTimeoutError).params['$status']).toBe(504);
    expect(connections.find('legacy', 'ftp')?.isUp).toBe(true);
    expect(await ftp.echo('hi')).toBe('hi');
    await host.close();
  });

  it('[5.1.7] an unavailable error that is not the system of the connection leaves the connection up', async () => {
    config.load({ sources: [testTool.source()] });
    const ftp = FakeLegacy.create('ftp').configure({}).optional().attach();
    const host = new LegacyHost();
    await host.connect();
    // As a stream of the caller would fail inside a transfer: another service is down.
    const foreign = new ServiceUnavailableError();
    ftp.native.next = foreign;
    expect(await testTool.rejectionOf(ftp.echo('hi'))).toBe(foreign);
    expect(connections.find('legacy', 'ftp')?.isUp).toBe(true);
    ftp.native.next = fakeLibraryError('unavailable', 'reset');
    await expect(ftp.echo('hi')).rejects.toBeInstanceOf(LegacyUnavailableError);
    expect(connections.find('legacy', 'ftp')?.isUp).toBe(false);
    await host.close();
  });
});
