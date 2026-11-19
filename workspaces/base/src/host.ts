import {
  connections,
  healthChecks,
  Injectable,
  logger,
  type Connection,
  OnBootstrap,
  OnShutdown,
} from '@leyyo/core';
import { LegacyUnavailableError } from './legacy-unavailable.error.ts';
import { legacies, type LegacyPoolImpl } from './pool.ts';

// The pool with the methods the package uses itself.
const connectionPool = legacies as LegacyPoolImpl;

const log = logger.named('leyyo.legacy.LegacyHost');

/**
 * Puts the legacy connections into the lifecycle: they open at bootstrap and close at shutdown.
 * Every connection gets a non-critical health check, `legacy-<name>`, in `healthChecks` of
 * `@leyyo/core`, and `legacyMetrics` measures the operations through `metricFactory`; both report
 * once the application plugs in its infra package. Joins the application when the package is
 * imported; never call it yourself.
 */
@Injectable()
export class LegacyHost {
  /**
   * Attaches the setups left without `.attach()`, then opens every connection; a required one that
   * fails stops the start, an optional one (`.optional()`) is tried again in the background.
   */
  @OnBootstrap()
  async connect(): Promise<void> {
    connectionPool.verify();
    await Promise.all(
      connectionPool.list().map((d) =>
        connections.open({
          area: 'legacy',
          name: d.name,
          open: () => d.connect(),
          probe: () => (d.isConnected ? d.ping() : d.connect()),
          unavailable: () => new LegacyUnavailableError({ connection: d.name, op: 'down' }),
        }),
      ),
    );
    this._registerChecks();
  }

  /**
   * Closes every connection; one that fails to close is logged as a warning and does not keep the
   * others open.
   */
  @OnShutdown()
  async close(): Promise<void> {
    connections.stop('legacy');
    await Promise.all(
      connectionPool.list().map(async (d) => {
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
    for (const connection of connectionPool.list()) {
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

  /** The state of a connection for its health check, once it was opened. */
  private _connectionOf(name: string): { connection?: Connection } {
    const connection = connections.find('legacy', name);
    return connection === undefined ? {} : { connection };
  }
}
