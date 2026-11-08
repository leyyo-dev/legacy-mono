import { afterEach, describe, expect, it } from 'vitest';
import { config } from '@leyyo/core';
import { MetricsService } from '@leyyo/app-infra';
import { legacyMetrics, legacies } from '@leyyo/legacy';
import { FakeLegacy, FakeLibraryError } from './fake.ts';

afterEach(() => {
  legacyMetrics.$testReset();
  legacies.$testReset();
  config.$testReset();
});

describe('[7.1] metrics', () => {
  it('[7.1.1] operations are counted by result and timed, labelled by connection and op', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const service = new MetricsService();
    legacyMetrics.attach(service);
    legacyMetrics.attach(service);
    const db = FakeLegacy.create('main').configure({}).attach();
    await db.connect();
    await db.echo('/secret/path');
    db.native.next = new FakeLibraryError('missing');
    await expect(db.echo('/secret/path')).rejects.toThrow();
    db.native.next = new FakeLibraryError('exists');
    await expect(db.echo('/secret/path')).rejects.toThrow();
    db.native.next = new FakeLibraryError('other');
    await expect(db.echo('/secret/path')).rejects.toThrow();
    await db.ping();
    const text = await service.render();
    const cases: [string, string][] = [
      ['connect', 'ok'],
      ['ping', 'ok'],
      ['echo', 'ok'],
      ['echo', 'not-found'],
      ['echo', 'conflict'],
      ['echo', 'error'],
    ];
    for (const [op, result] of cases) {
      expect(text).toContain(
        `legacy_operations_total{connection="main",op="${op}",result="${result}"} 1`,
      );
    }
    expect(text).toContain(
      'legacy_operation_duration_seconds_count{connection="main",op="echo"} 4',
    );
    // Never a path, a command or a filter (inf.4.3).
    expect(text).not.toContain('secret');
    await db.close();
  });

  it('[7.1.2] nothing is measured before the metrics are attached', async () => {
    const db = FakeLegacy.create('quiet').configure({}).attach();
    await db.connect();
    await db.ping();
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const service = new MetricsService();
    legacyMetrics.attach(service);
    expect(await service.render()).not.toContain('connection="quiet"');
    await db.close();
  });
});
