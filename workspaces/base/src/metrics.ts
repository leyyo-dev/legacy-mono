import { testResets } from '@leyyo/core';

/** A counter of `@leyyo/app-infra`, as far as the legacy base uses it. */
interface MetricCounter {
  inc(labels: Readonly<Record<string, string>>, value?: number): void;
}

/** A histogram of `@leyyo/app-infra`, as far as the legacy base uses it. */
interface MetricHistogram {
  observe(labels: Readonly<Record<string, string>>, value: number): void;
}

/** The part of `metrics` of `@leyyo/app-infra` the legacy base needs. */
export interface MetricFactory {
  createCounter(config: {
    name: string;
    help: string;
    labelNames: readonly string[];
  }): MetricCounter;
  createHistogram(config: {
    name: string;
    help: string;
    labelNames: readonly string[];
  }): MetricHistogram;
}

/**
 * An operation of a legacy connection: `connect`, `ping` and the driver's own, a fixed kebab-case
 * word (`upload`, `exec`, `search`, `call`, `fetch`), never a path, a command or a filter.
 */
export type LegacyOperation = string;

/** How an operation ended: `not-found` and `conflict` by the error classes of the package. */
export type OperationResult = 'ok' | 'not-found' | 'conflict' | 'error';

/**
 * The Prometheus metrics of the legacy connections. Nothing is measured until the host
 * attaches them, which it does only when the application has imported `@leyyo/app-infra`.
 */
export interface LegacyMetrics {
  /** Creates the metrics once; later calls do nothing. */
  attach(factory: MetricFactory): void;
  /** Counts an operation by how it ended and records how long it took. */
  measured(connection: string, op: LegacyOperation, result: OperationResult, seconds: number): void;
  /** Only for tests: forgets the metrics, so another factory can be attached. */
  $testReset(): void;
}

class LegacyMetricsImpl implements LegacyMetrics {
  private _operations: MetricCounter | undefined;
  private _duration: MetricHistogram | undefined;

  attach(factory: MetricFactory): void {
    if (this._operations !== undefined) {
      return;
    }
    this._operations = factory.createCounter({
      name: 'legacy_operations_total',
      help: 'Operations of a legacy connection, by how they ended',
      labelNames: ['connection', 'op', 'result'],
    });
    this._duration = factory.createHistogram({
      name: 'legacy_operation_duration_seconds',
      help: 'How long an operation of a legacy connection took',
      labelNames: ['connection', 'op'],
    });
  }

  measured(
    connection: string,
    op: LegacyOperation,
    result: OperationResult,
    seconds: number,
  ): void {
    this._operations?.inc({ connection, op, result });
    this._duration?.observe({ connection, op }, seconds);
  }

  $testReset(): void {
    this._operations = undefined;
    this._duration = undefined;
  }
}

/** The metrics of the legacy connections of the process. */
export const legacyMetrics: LegacyMetrics = new LegacyMetricsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.legacy.metrics', () => {
  legacyMetrics.$testReset();
});
