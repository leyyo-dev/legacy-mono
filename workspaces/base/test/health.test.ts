import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, connections, Injectable } from '@leyyo/core';
import '@leyyo/app-infra';
import { health } from '@leyyo/app-infra';
import {
  InjectLegacy,
  LegacyHost,
  LegacyUnavailableError,
  legacies,
  type LegacyBase,
} from '@leyyo/legacy';
import { FakeLegacy, FakeLibraryError } from './fake.ts';

afterEach(() => {
  vi.useRealTimers();
  connections.$testReset();
  legacies.$testReset();
  health.$testReset();
  config.$testReset();
});

describe('[5.1] health checks', () => {
  it('[5.1.1] every connection gets a non-critical check once @leyyo/app-infra is loaded', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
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
  it('[5.1.3] an optional connection that cannot open lets the start go on, fails fast and comes back', async () => {
    vi.useFakeTimers();
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const ftp = FakeLegacy.create('ftp').configure({}).optional().attach();
    ftp.failOpen = new FakeLibraryError('unavailable', 'refused');
    const host = new LegacyHost();
    await host.connect();
    expect((await health.check()).components['legacy-ftp']).toMatchObject({
      status: 'DOWN',
      critical: false,
      required: false,
    });
    await expect(ftp.echo('hi')).rejects.toBeInstanceOf(LegacyUnavailableError);
    ftp.failOpen = undefined;
    await vi.advanceTimersByTimeAsync(1000);
    expect(connections.find('legacy', 'ftp')?.isUp).toBe(true);
    expect(await ftp.echo('hi')).toBe('hi');
    await host.close();
  });

  it('[5.1.4] a required connection that cannot open stops the start', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const main = FakeLegacy.create('required').configure({}).attach();
    main.failOpen = new FakeLibraryError('unavailable', 'refused');
    await expect(new LegacyHost().connect()).rejects.toBeInstanceOf(LegacyUnavailableError);
  });

  it('[5.1.5] the classes that inject a connection are its users', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    FakeLegacy.create('reports').configure({}).attach();
    @Injectable()
    class ReportImporter {
      @InjectLegacy('reports') accessor legacy!: LegacyBase;
    }
    const host = new LegacyHost();
    await host.connect();
    expect(new ReportImporter().legacy.name).toBe('reports');
    expect((await health.check()).components['legacy-reports']).toMatchObject({
      required: true,
      usedBy: ['ReportImporter'],
    });
    await host.close();
  });
});
