import {
  connections,
  healthChecks,
  Injectable,
  logger,
  type Connection,
  type ConnectionSpec,
  OnBootstrap,
  OnShutdown,
  OnReady,
  OnVerify,
  type HookCall,
} from '@leyyo/core';
import type { LegacyBase } from './base.ts';
import { LegacyUnavailableError } from './legacy-unavailable.error.ts';
import { legacies } from './pool.ts';
import { FQN } from './leyyo/namespace.ts';

// The pool with the methods the package uses itself.

const log = logger.named(FQN.of('LegacyHost'));
/** The watch of the pool (`@leyyo/core`): tells of a late attach and keeps the work it began. */
const watch = legacies.$leyyo.watch;

/**
 * Puts the legacy connections into the lifecycle: an eager connection opens at bootstrap, any
 * other on its first operation; all close at shutdown.
 * Every connection gets a non-critical health check, `legacy-<name>`, in `healthChecks` of
 * `@leyyo/core`, and `legacyMetrics` measures the operations through `metricFactory`; both report
 * once the application plugs in its infra package. A connection attached after `connect` ran
 * (inside a bootstrap hook that runs after it, or while the application runs) joins the same way
 * as it is attached. Joins the application when the package is imported; never call it yourself.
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
    // From here on a connection joins as it is attached (record-39).
    watch.begin();
    watch.watch(this._startLate);
    // Read and checked at start, also for a connection that opens later.
    list.forEach((d) => d.$leyyo.options());
    const specs = list.map((d) => this._specOf(d));
    specs.forEach((s) => connections.register(s));
    await connections.startAll(specs);
    this._registerChecks();
  }

  /**
   * Waits for the connections attached after `connect` (inside a bootstrap or a ready hook): the
   * config of each was read as it was attached, and an eager one opens then. A wrong config or an
   * eager required connection that cannot open stops the start here, as in `connect`. Runs at
   * `ready` and again at `verify`, after every ready hook; one attached later still opens on its
   * first operation (an eager one at once, its failure logged as an error).
   * @throws {ConfigLoadError} and the errors of an eager connection's open.
   */
  @OnReady()
  @OnVerify()
  async connectLate(call?: HookCall): Promise<void> {
    // The start ends at `verify` (and on a direct call): a late one logs its failure from then on.
    await watch.settle(call?.stage !== 'ready');
  }

  /**
   * Brings a connection attached after `connect` into the lifecycle: known to `connections` at
   * once, so its first operation opens it; its config read and an eager one opened in the background,
   * waited for by `connectLate` during the start and logged as an error after it. A field, so the
   * same function is watched once however often `connect` runs.
   */
  private readonly _startLate = (connection: LegacyBase): void => {
    const spec = this._specOf(connection, false);
    connections.register(spec);
    this._registerChecks([connection]);
    const starting = Promise.resolve().then(() => {
      connection.$leyyo.options();
      return connections.start(this._specOf(connection));
    });
    watch.late(starting, (e) => {
      log.error('A legacy connection attached after the start failed', e, {
        connection: connection.name,
        driver: connection.tech,
      });
    });
  };

  /** How `connections` opens a connection, and when (its direction, whether it is eager). */
  private _specOf(connection: LegacyBase, isEager = connection.$leyyo.isEager()): ConnectionSpec {
    return {
      area: 'legacy',
      name: connection.name,
      open: (signal?: AbortSignal) => connection.connect(signal),
      probe: () => connections.probe(connection),
      unavailable: () =>
        new LegacyUnavailableError({
          connection: connection.name,
          driver: connection.tech,
          op: 'down',
        }),
      direction: connection.direction,
      isEager,
    };
  }

  /**
   * Closes every connection; one that fails to close is logged as a warning and does not keep the
   * others open.
   */
  @OnShutdown()
  async close(): Promise<void> {
    watch.unwatch();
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
  private _registerChecks(list: readonly LegacyBase[] = legacies.list()): void {
    for (const connection of list) {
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
