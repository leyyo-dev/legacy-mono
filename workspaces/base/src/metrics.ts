import { metricFactory, testResets, type MetricCounter, type MetricHistogram } from '@leyyo/core';

/**
 * An operation of a legacy connection: `connect`, `ping` and the driver's own, a fixed kebab-case
 * word (`upload`, `exec`, `search`, `call`, `fetch`), never a path, a command or a filter.
 */
export type LegacyOperation = string;

/** How an operation ended: `not-found` and `conflict` by the error classes of the package. */
export type OperationResult = 'ok' | 'not-found' | 'conflict' | 'error';

/**
 * The Prometheus metrics of the legacy connections, created through `metricFactory` of
 * `@leyyo/core` at their first use. Nothing is measured until the application plugs a metrics
 * package into the core.
 */
export interface LegacyMetrics {
  /** Counts an operation by how it ended and records how long it took. */
  measured(connection: string, op: LegacyOperation, result: OperationResult, seconds: number): void;
  /** Only for tests: forgets the metrics; they are created again at their first use. */
  $testReset(): void;
}

/** The metrics, once created. */
interface LegacyMetricSet {
  readonly operations: MetricCounter;
  readonly duration: MetricHistogram;
}

class LegacyMetricsImpl implements LegacyMetrics {
  private _metrics: LegacyMetricSet | undefined;

  measured(
    connection: string,
    op: LegacyOperation,
    result: OperationResult,
    seconds: number,
  ): void {
    const metrics = this._create();
    metrics.operations.inc({ connection, op, result });
    metrics.duration.observe({ connection, op }, seconds);
  }

  $testReset(): void {
    this._metrics = undefined;
  }

  /** Creates the metrics in `metricFactory` once. */
  private _create(): LegacyMetricSet {
    this._metrics ??= {
      operations: metricFactory.createCounter({
        name: 'legacy_operations_total',
        help: 'Operations of a legacy connection, by how they ended',
        labelNames: ['connection', 'op', 'result'],
      }),
      duration: metricFactory.createHistogram({
        name: 'legacy_operation_duration_seconds',
        help: 'How long an operation of a legacy connection took',
        labelNames: ['connection', 'op'],
      }),
    };
    return this._metrics;
  }
}

/** The metrics of the legacy connections of the process. */
export const legacyMetrics: LegacyMetrics = new LegacyMetricsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.legacy.metrics', () => {
  legacyMetrics.$testReset();
});
