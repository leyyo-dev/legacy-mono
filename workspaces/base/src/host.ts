import {
  connections,
  healthChecks,
  Injectable,
  logger,
  type Connection,
  type ConnectionSpec,
  OnBootstrap,
  OnShutdown,
} from '@leyyo/core';
import type { LegacyBase } from './base.ts';
import { LegacyUnavailableError } from './legacy-unavailable.error.ts';
import { legacies } from './pool.ts';

// The pool with the methods the package uses itself.

const log = logger.named('leyyo.legacy.LegacyHost');

/**
 * Puts the legacy connections into the lifecycle: an eager connection opens at bootstrap, any
 * other on its first operation; all close at shutdown.
 * Every connection gets a non-critical health check, `legacy-<name>`, in `healthChecks` of
 * `@leyyo/core`, and `legacyMetrics` measures the operations through `metricFactory`; both report
 * once the application plugs in its infra package. Joins the application when the package is
 * imported; never call it yourself.
 */
@Injectable()
export class LegacyHost {
  /**
   * Attaches the setups left without `.attach()`, reads the config of every attached connection
   * (a wrong config stops the start, opened or not), then opens the eager ones
   * (`.configure({ eager: true })`, `LEGACY_<DRIVER>_EAGER`, `LEGACY_EAGER`, the memory doubles by
   * default). Any other opens on its first operation (its driver loads its library then), and its
   * health check is `UP` (idle) until then. A required connection that fails to open stops the
   * start, an optional one (`.optional()`) is tried again in the background.
   */
  @OnBootstrap()
  async connect(): Promise<void> {
    legacies.$leyyo.verify();
    const list = legacies.list();
    // Read and checked at start, also for a connection that opens later.
    list.forEach((d) => d.$leyyo.options());
    const specs = list.map((d) => this._specOf(d));
    specs.forEach((s) => connections.register(s));
    await connections.startAll(specs);
    this._registerChecks();
  }

  /** How `connections` opens a connection, and when (its direction, whether it is eager). */
  private _specOf(connection: LegacyBase): ConnectionSpec {
    return {
      area: 'legacy',
      name: connection.name,
      open: () => connection.connect(),
      probe: () => connections.probe(connection),
      unavailable: () =>
        new LegacyUnavailableError({
          connection: connection.name,
          driver: connection.tech,
          op: 'down',
        }),
      direction: connection.direction,
      isEager: connection.$leyyo.isEager(),
    };
  }

  /**
   * Closes every connection; one that fails to close is logged as a warning and does not keep the
   * others open.
   */
  @OnShutdown()
  async close(): Promise<void> {
    connections.stop('legacy');
    // A close builds nothing: a setup left without .attach() was never started.
    await Promise.all(
      legacies.$leyyo.attached().map(async (d) => {
        try {
          await d.close();
        } catch (e) {
          log.warn('A legacy connection failed to close', e, { connection: d.name });
        }
      }),
    );
  }

  /** A check per connection in `healthChecks` of `@leyyo/core`, once per process. */
  private _registerChecks(): void {
    for (const connection of legacies.list()) {
      const name = `legacy-${connection.name}`;
      if (!healthChecks.has(name)) {
        healthChecks.register({
          name,
          critical: false,
          ...this._connectionOf(connection.name),
          check: () => connection.ping(),
        });
      }
    }
  }

  /** The state of a connection for its health check, once it was registered. */
  private _connectionOf(name: string): { connection?: Connection } {
    const connection = connections.find('legacy', name);
    return connection === undefined ? {} : { connection };
  }
}
