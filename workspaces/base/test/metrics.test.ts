import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, testResets } from '@leyyo/core';
import { testTool, type RecordingInfra } from '@leyyo/core/testing';
import { legacyMetrics, legacies } from '@leyyo/legacy';
import { FakeLegacy, fakeLibraryError } from './fake.ts';

afterEach(async () => {
  legacyMetrics.$testReset();
  legacies.$testReset();
  config.$testReset();
  // Unplugs the recorder of the core contracts (healthChecks, metricFactory, drainNeeds).
  await testResets.$testRun();
});

/**
 * The measurements of the recorder as lines of the Prometheus text format, `name{labels} value`;
 * a histogram counts its observations as `name_count`.
 */
function render(infra: RecordingInfra): string {
  const values = new Map<string, number>();
  for (const metric of infra.metrics.values()) {
    const name = metric.kind === 'histogram' ? `${metric.spec.name}_count` : metric.spec.name;
    for (const call of metric.calls) {
      const text = Object.entries(call.labels)
        .map(([k, v]) => `${k}="${v}"`)
        .join(',');
      const key = `${name}{${text}}`;
      values.set(key, (values.get(key) ?? 0) + (call.op === 'observe' ? 1 : call.value));
    }
  }
  return [...values].map(([key, value]) => `${key} ${String(value)}`).join('\n');
}

describe('[7.1] metrics', () => {
  test('[7.1.1] operations are counted by result and timed, labelled by connection and op', async () => {
    config.load({ sources: [testTool.source()] });
    const infra = testTool.infra();
    const db = FakeLegacy.create('main').configure({}).attach();
    await db.connect();
    await db.echo('/secret/path');
    db.native.next = fakeLibraryError('missing');
    await assert.rejects(db.echo('/secret/path'));
    db.native.next = fakeLibraryError('exists');
    await assert.rejects(db.echo('/secret/path'));
    db.native.next = fakeLibraryError('other');
    await assert.rejects(db.echo('/secret/path'));
    await db.ping();
    const text = render(infra);
    const cases: [string, string][] = [
      ['connect', 'ok'],
      ['ping', 'ok'],
      ['echo', 'ok'],
      ['echo', 'not-found'],
      ['echo', 'conflict'],
      ['echo', 'error'],
    ];
    for (const [op, result] of cases) {
      assert.ok(
        text.includes(`legacy_operations_total{connection="main",op="${op}",result="${result}"} 1`),
      );
    }
    assert.ok(
      text.includes('legacy_operation_duration_seconds_count{connection="main",op="echo"} 4'),
    );
    // Never a path, a command or a filter (inf.4.3).
    assert.ok(!text.includes('secret'));
    await db.close();
  });
});
