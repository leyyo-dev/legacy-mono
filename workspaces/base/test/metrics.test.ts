import { afterEach, describe, expect, it } from 'vitest';
import { config } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { MetricsService } from '@leyyo/app-infra';
import { legacyMetrics, legacies } from '@leyyo/legacy';
import { FakeLegacy, fakeLibraryError } from './fake.ts';

afterEach(() => {
  legacyMetrics.$testReset();
  legacies.$testReset();
  config.$testReset();
});

describe('[7.1] metrics', () => {
  it('[7.1.1] operations are counted by result and timed, labelled by connection and op', async () => {
    config.load({ sources: [testTool.source()] });
    const service = new MetricsService();
    legacyMetrics.attach(service);
    legacyMetrics.attach(service);
    const db = FakeLegacy.create('main').configure({}).attach();
    await db.connect();
    await db.echo('/secret/path');
    db.native.next = fakeLibraryError('missing');
    await expect(db.echo('/secret/path')).rejects.toThrow();
    db.native.next = fakeLibraryError('exists');
    await expect(db.echo('/secret/path')).rejects.toThrow();
    db.native.next = fakeLibraryError('other');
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
});
