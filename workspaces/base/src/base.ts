import {
  BaseError,
  config,
  connections,
  DeveloperError,
  logger,
  networkErrors,
  sourceHookTool,
  sourceSettings,
  type HookSet,
  type ConnectionDirection,
  type SourceSettings,
} from '@leyyo/core';
import { LegacyConfig } from './config/legacy.config.ts';
import { LegacyAuthenticationError } from './legacy-authentication.error.ts';
import { LegacyConflictError } from './legacy-conflict.error.ts';
import { LegacyNotFoundError } from './legacy-not-found.error.ts';
import { LegacyQuotaError } from './legacy-quota.error.ts';
import { LegacyRequestError } from './legacy-request.error.ts';
import { LegacySystemError } from './legacy-system.error.ts';
import { LegacyTimeoutError } from './legacy-timeout.error.ts';
import { LegacyUnavailableError } from './legacy-unavailable.error.ts';
import { legacyHooks, type LegacyHook } from './hooks.ts';
import { legacyMetrics, type LegacyOperation, type OperationResult } from './metrics.ts';
import { FQN } from './leyyo/namespace.ts';

/** One of the error classes of the package. */
export type LegacyErrorClass =
  | typeof LegacyUnavailableError
  | typeof LegacyAuthenticationError
  | typeof LegacyTimeoutError
  | typeof LegacyNotFoundError
  | typeof LegacyConflictError
  | typeof LegacyQuotaError
  | typeof LegacyRequestError
  | typeof LegacySystemError;

const log = logger.named(FQN.of('LegacyBase'));

/** The error classes of the package: the answers of a legacy system, or its absence. */
const OWN_CLASSES: readonly LegacyErrorClass[] = [
  LegacyUnavailableError,
  LegacyAuthenticationError,
  LegacyTimeoutError,
  LegacyNotFoundError,
  LegacyConflictError,
  LegacyQuotaError,
  LegacyRequestError,
  LegacySystemError,
];

/** The name of a legacy connection created without one. */
export const LEGACY_DEFAULT_NAME = 'main';

/**
 * The options every driver shares; a driver's options extend them. Every timeout has a default of
 * the driver (its README lists them): a generous ceiling that only stops waiting forever on a
 * system that went silent, never one that cuts normal work short. `0` turns a limit off.
 */
export interface LegacyOptions {
  /** How long connecting may take; the driver's default when missing, `0` for no limit. */
  readonly connectTimeoutMs?: number | undefined;
  /** How long one operation may take; the driver's default when missing, `0` for no limit. */
  readonly timeoutMs?: number | undefined;
  /**
   * Whether the connection opens at start. Off by default (on for the memory doubles): a legacy
   * connection opens on its first operation, so its driver loads its library and connects only
   * then, and a server that is down or a wrong secret shows there. Its config is still read and
   * checked at start. `LEGACY_EAGER` wins over it.
   */
  readonly eager?: boolean | undefined;
}

/**
 * Where a connection takes its settings from, given by its setup: the options themselves, or the
 * config section to read them from at bootstrap (`SourceSettings` of `@leyyo/core`).
 */
export type LegacySettings<O extends object, C extends object> = SourceSettings<O, C>;

/**
 * What only the packages of leyyo use of a connection (`nam.1.6`).
 * @internal
 */
export interface LegacyBaseLeyyo<O> {
  /** The options of the connection, read from its config on the first call (after the load). */
  options(): O;
  /** What `.native(...)` gave the driver; `undefined` without it. */
  readonly library: unknown;
  /**
   * Whether the connection opens at start: `LEGACY_EAGER`, else its own `eager`, else the default
   * of its driver (`defaultEager`). Reads its options (after the config load).
   */
  isEager(): boolean;
}

const NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/**
 * A named connection to a legacy system: an SSH or SFTP server, an FTP server, a directory, a
 * SOAP service, a mailbox, a Windows share. Drivers extend it with their own operations, which
 * they run through `measure` and `getOpenNative`; the base gives every driver the same setup,
 * lifecycle, health check, metrics and error mapping. The lifecycle reads its config at
 * bootstrap and opens it there when it is eager; any other connection opens on its first
 * operation. It closes at shutdown.
 */
export abstract class LegacyBase<
  N = unknown,
  O extends LegacyOptions = LegacyOptions,
  C extends object = O,
> {
  /**
   * The setup of the connection `main`, configured: `{Driver}.configure({ ... })`. The steps after
   * it (`.native(...)`, `.hook(...)`) chain; `.attach()` is optional: it builds the connection there
   * and returns it, else the connection is built when the application starts.
   */
  static configure<S extends { configure(value: never): S }>(
    this: { create(name?: string): S },
    value: Parameters<S['configure']>[0],
  ): S {
    return this.create().configure(value);
  }

  /** The setup of a connection with a name, configured next: `{Driver}.named('reports').configure({ ... })`. */
  static named<S extends { configure(value: never): S }>(
    this: { create(name?: string): S },
    name: string,
  ): Pick<S, 'configure'> {
    const setup = this.create(name);
    return { configure: (value) => setup.configure(value) };
  }

  /**
   * What the driver does with its server: `outbound` for a legacy system (it only sends requests),
   * so a connection opens on its first operation unless it is eager. Read by `LegacyHost` to decide
   * when the connection opens (`connections.start` of `@leyyo/core`).
   */
  static direction: ConnectionDirection = 'outbound';

  /**
   * Whether a connection of the driver opens at start when neither its own `eager` (option or key)
   * nor `LEGACY_EAGER` says: off, so it opens on its first operation. The memory doubles say
   * `true`: they open nothing real, so their `native` reads right after the start.
   */
  static defaultEager = false;

  /** The name of the connection, unique among the legacy connections of the process. */
  readonly name: string;
  /** The driver, e.g. `sftp`. */
  readonly tech: string;
  /** The errors that `keepUp` was called for. */
  private readonly _leavingUp = new WeakSet<LegacyUnavailableError>();
  private readonly _legacySettings: LegacySettings<O, C>;
  private readonly _legacyLibrary: unknown;
  /** The connection's own hooks, from `.hook(...)` of its setup. */
  private readonly _legacyHooks: HookSet<LegacyHook> | undefined;
  private _legacyResolved: O | undefined;
  private _legacyLeyyo: LegacyBaseLeyyo<O> | undefined;
  private _native: N | undefined;
  /** The connect on its way: a second `connect` joins it, `close` waits for it. */
  private _legacyConnecting: Promise<void> | undefined;
  /** When the connection opened, epoch milliseconds, for the `closed` hook. */
  private _legacyOpenedAt = 0;

  /**
   * Takes the driver, the name, where the settings come from and what `.native(...)` gave,
   * and the hooks `.hook(...)` gave.
   * @throws {DeveloperError} `leyyo.legacy.invalid-name`.
   */
  protected constructor(
    tech: string,
    name: string | undefined,
    settings: LegacySettings<O, C>,
    library?: unknown,
    hooks?: HookSet<LegacyHook>,
  ) {
    const given = name ?? LEGACY_DEFAULT_NAME;
    if (!NAME.test(given)) {
      throw new DeveloperError(
        'leyyo.legacy.invalid-name',
        'A legacy connection name is kebab-case',
        {
          name: given,
          hint: 'The name keys the connection in the pool, its config prefix and its metrics; it is lowercase kebab-case.',
          fix: "Give a kebab-case name: LegacyFtp.named('reports').configure({ ... }), or leave it out for 'main'.",
        },
      );
    }
    this.tech = tech;
    this.name = given;
    this._legacySettings = settings;
    this._legacyLibrary = library;
    this._legacyHooks = hooks;
  }

  /**
   * The view of the connection for the packages of leyyo.
   * @internal
   */
  get $leyyo(): LegacyBaseLeyyo<O> {
    this._legacyLeyyo ??= {
      options: () => this.resolved(),
      library: this._legacyLibrary,
      isEager: () =>
        this._legacyAreaEager() ??
        (this.resolved().eager ?? (this.constructor as { defaultEager?: boolean }).defaultEager) ===
          true,
    };
    return this._legacyLeyyo;
  }

  /** What the driver does with its server: the `static direction` of its class. */
  get direction(): ConnectionDirection {
    return (this.constructor as { direction?: ConnectionDirection }).direction ?? 'outbound';
  }

  /**
   * The client of the driver's library, for what Leyyo does not offer.
   * @throws {DeveloperError} `leyyo.legacy.not-open` before `connect`.
   */
  get native(): N {
    if (this._native === undefined) {
      throw new DeveloperError(
        'leyyo.legacy.not-open',
        'The native client exists once the connection is open',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'The client of the library is made when the connection opens: at bootstrap when it is eager, else on its first operation, or by connect().',
          fix: 'Read native after the first operation of the connection, or await connection.connect() first; eager: true (or LEGACY_EAGER=true) opens it at bootstrap.',
        },
      );
    }
    return this._native;
  }

  /** Whether the connection is open. */
  get isConnected(): boolean {
    return this._native !== undefined;
  }

  /**
   * Opens the connection: `LegacyHost` calls it at bootstrap for an eager connection, else its first
   * operation does, after the config is loaded. Does nothing when it is open; a call while one
   * opens waits for that one.
   * @throws {LegacyUnavailableError} and the other error classes, mapped from the library's error.
   * @param signal aborts the open (the deadline of a shared first open, `CONNECTIONS_OPEN_TIMEOUT_MS`
   * of `@leyyo/core`): it fails at once, so the next call opens again, and a client that opens
   * anyway is closed.
   */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this._native !== undefined) {
      return;
    }
    // A missing or wrong config is the config's error, never one of the legacy system.
    this.resolved();
    // One open at a time: concurrent calls share it, so the driver never opens two clients.
    const connecting = (this._legacyConnecting ??= this._legacyConnect(signal));
    try {
      await connecting;
    } finally {
      if (this._legacyConnecting === connecting) {
        this._legacyConnecting = undefined;
      }
    }
  }

  /** Opens the client and reports it; the work of one `connect`, however many wait for it. */
  private async _legacyConnect(signal: AbortSignal | undefined): Promise<void> {
    await this.measure('connect', async () => {
      try {
        this._native = await this._legacyOpen(signal);
      } catch (e) {
        throw this.mapError(e, 'connect');
      }
    });
    this._legacyOpenedAt = Date.now();
    sourceHookTool.opened(legacyHooks, {
      area: 'legacy',
      tech: this.tech,
      name: this.name,
      driver: this,
      settings: this._legacySettings,
      options: this.resolved(),
      library: this._legacyLibrary,
      own: this._legacyHooks,
    });
  }

  /**
   * The client of `open`, or a `LegacyUnavailableError` as soon as `signal` aborts; a client that
   * arrives after it is closed, and its failure dropped.
   */
  private async _legacyOpen(signal: AbortSignal | undefined): Promise<N> {
    if (signal === undefined) {
      return this.open();
    }
    const unavailable = (): LegacyUnavailableError =>
      new LegacyUnavailableError({ connection: this.name, driver: this.tech, op: 'connect' });
    if (signal.aborted) {
      throw unavailable();
    }
    const aborted = Promise.withResolvers<never>();
    const onAbort = (): void => {
      aborted.reject(unavailable());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const opening = this.open(signal);
    try {
      return await Promise.race([opening, aborted.promise]);
    } catch (e) {
      this._closeLate(opening, signal);
      throw e;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  /** Closes the client of an open that `signal` gave up, when it still arrives. */
  private _closeLate(opening: Promise<N>, signal: AbortSignal): void {
    if (!signal.aborted) {
      return;
    }
    opening
      .then((late) => this.shut(late))
      .catch((e: unknown) => {
        log.debug('A legacy connection given up while it opened ended with an error', {
          connection: this.name,
          driver: this.tech,
          error: e,
        });
      });
  }

  /**
   * Closes the connection; the lifecycle calls it at shutdown. Does nothing when it is closed. A
   * connect on its way is waited for, and the client it opened is closed.
   * @throws {LegacySystemError} and the other error classes, mapped from the library's error.
   */
  async close(): Promise<void> {
    // A connect on its way ends first, so the client it opens is closed here, never left open.
    await this._legacyConnecting?.catch(() => undefined);
    const native = this._native;
    if (native === undefined) {
      return;
    }
    this._native = undefined;
    try {
      await this.shut(native);
    } catch (e) {
      throw this.mapError(e, 'close');
    } finally {
      sourceHookTool.closed(legacyHooks, {
        area: 'legacy',
        tech: this.tech,
        name: this.name,
        openedAt: this._legacyOpenedAt,
        own: this._legacyHooks,
      });
    }
  }

  /**
   * The health check: the driver's cheapest call that proves the system answers. A connection left
   * for its first operation opens first.
   * @throws {LegacyUnavailableError} when the connection is not open, and the other error classes,
   * mapped from the library's error.
   */
  async ping(): Promise<void> {
    await this.measure('ping', async () => {
      const native = await this.ensureNative('ping');
      try {
        await this.check(native);
      } catch (e) {
        throw this.mapError(e, 'ping');
      }
    });
  }

  /**
   * Turns an error of the library into an error class of the package, the original as its cause;
   * for errors of the native client. An error of the platform comes back as it is.
   */
  mapError(e: unknown, op = 'native'): BaseError {
    if (e instanceof BaseError) {
      return e;
    }
    const cls = this.errorClassOf(e) ?? LegacySystemError;
    return cls.from(e, { connection: this.name, driver: this.tech, op });
  }

  /**
   * The options, resolved once: those given in code, or the values of the config, read after the
   * config is loaded. Drivers read them when they open, never in their constructor.
   * @throws {ConfigLoadError}, {DeveloperError} `leyyo.core.config.wrong-config`.
   */
  protected resolved(): O {
    if (this._legacyResolved === undefined) {
      const read = sourceSettings.read(this._legacySettings, { area: 'legacy', name: this.name });
      this._legacyResolved = 'options' in read ? read.options : this.toOptions(read.config);
    }
    return this._legacyResolved;
  }

  /**
   * The options of a config: the config itself by default, since the config class implements the
   * options interface (`C` = `O`). A driver whose config differs (`dsr.3.5`) turns it here.
   */
  protected toOptions(values: C): O {
    return values as unknown as O;
  }

  /** Whether `code` is one of Node's codes for a server that cannot be reached (`networkErrors`). */
  protected isNetworkCode(code: unknown): boolean {
    return typeof code === 'string' && networkErrors.codes.has(code);
  }

  /**
   * Warns once per key that the driver sets these settings itself, over what `.native(...)` gave.
   * @param native the settings given to `.native(...)`.
   * @param owned the keys the driver sets.
   */
  protected warnOwned(native: object, owned: readonly string[]): void {
    const given = native as Readonly<Record<string, unknown>>;
    for (const key of owned) {
      if (given[key] !== undefined) {
        log.warn('an option of .native(...) is overridden by the options', {
          option: key,
          connection: this.name,
          driver: this.tech,
        });
      }
    }
  }

  /** What `.native(...)` gave the driver; `undefined` without it. */
  protected get library(): unknown {
    return this._legacyLibrary;
  }

  /**
   * The native client for an operation, opening a connection left for its first operation
   * (`ensureOpen` of its `connections` entry): concurrent first operations share one open, a failed
   * open fails the operation and the next one tries again. A connection its host never started (no
   * `connections` entry) or whose area stopped is not opened here.
   * @throws {LegacyUnavailableError} when the connection is not open, and the error of its open.
   */
  protected async ensureNative(op: string): Promise<N> {
    if (this._native === undefined) {
      await connections.find('legacy', this.name)?.ensureOpen();
    }
    return this.getOpenNative(op);
  }

  /**
   * The native client of an open connection, for the driver's own operations.
   * @throws {LegacyUnavailableError} when the connection is not open.
   */
  protected getOpenNative(op: string): N {
    if (this._native === undefined) {
      throw new LegacyUnavailableError({ connection: this.name, driver: this.tech, op });
    }
    return this._native;
  }

  /**
   * Runs one operation of the driver: on the open native client, with the library's errors
   * mapped and the operation measured for `legacyMetrics`. Every public operation of a driver
   * goes through it. A connection left for its first operation opens first (`ensureNative`). The
   * labels are the connection and `op`, never a path, a command or a filter.
   * @throws {LegacyUnavailableError} when the connection is not open, and the other error classes,
   * mapped from the library's error.
   */
  protected run<T>(op: LegacyOperation, work: (native: N) => Promise<T>): Promise<T> {
    return this.measure(op, async () => {
      const native = await this.ensureNative(op);
      try {
        return await work(native);
      } catch (e) {
        throw this.mapError(e, op);
      }
    });
  }

  /**
   * Measures an operation for `legacyMetrics`: its count by result and its duration. `run` uses
   * it; a driver calls it directly only for work that does not need the open client. While an
   * optional connection is known to be down it fails at once, and it tells the connection the
   * result: only an error of the package's own classes, never one that reached it from elsewhere
   * (a stream or a callback of the caller), so a `ServiceUnavailableError` of another service
   * never marks this connection down.
   */
  protected async measure<T>(op: LegacyOperation, work: () => Promise<T>): Promise<T> {
    // The state of an optional connection: down, its operations fail at once (not the ping, which
    // tells whether it is back, nor the open of the host).
    const connection = op === 'connect' ? undefined : connections.find('legacy', this.name);
    if (op !== 'ping') {
      connection?.assertUp();
    }
    const startedAt = performance.now();
    try {
      const result = await work();
      legacyMetrics.measured(this.name, op, 'ok', (performance.now() - startedAt) / 1000);
      connection?.report();
      return result;
    } catch (e) {
      if (OWN_CLASSES.some((c) => e instanceof c) && !this.leavesUp(e)) {
        connection?.report(e);
      }
      legacyMetrics.measured(
        this.name,
        op,
        this._resultOf(e),
        (performance.now() - startedAt) / 1000,
      );
      throw e;
    }
  }

  /**
   * Creates the client of the library and connects; reads the options. Once `signal` aborted, the
   * open is given up and another may run: a driver that keeps state of its own beside the client
   * writes none then.
   */
  protected abstract open(signal?: AbortSignal): Promise<N>;
  /** Closes the client of the library. */
  protected abstract shut(native: N): Promise<void>;
  /** The cheapest call that proves the system answers, for `ping`. */
  protected abstract check(native: N): Promise<void>;
  /** The error class of a library error; `undefined` for `LegacySystemError`. */
  protected abstract errorClassOf(e: unknown): LegacyErrorClass | undefined;

  /**
   * Makes an unavailable error leave the connection up: it is of one operation alone, on a
   * connection that works.
   */
  protected keepUp(e: LegacyUnavailableError): void {
    this._leavingUp.add(e);
  }

  /** Whether `keepUp` was called for an error. */
  protected leavesUp(e: unknown): boolean {
    return e instanceof LegacyUnavailableError && this._leavingUp.has(e);
  }

  /** `LEGACY_EAGER`, once the config is loaded. */
  private _legacyAreaEager(): boolean | undefined {
    return config.isLoaded ? config.get(LegacyConfig).eager : undefined;
  }

  /** The result label of a failed operation. */
  private _resultOf(e: unknown): OperationResult {
    if (e instanceof LegacyNotFoundError) {
      return 'not-found';
    }
    return e instanceof LegacyConflictError ? 'conflict' : 'error';
  }
}
