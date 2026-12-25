import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  DeveloperError,
  developerWarnings,
  logger,
  transportPolicy,
  type HookSet,
} from '@leyyo/core';
import {
  LegacyAuthenticationError,
  LegacyBase,
  LegacyQuotaError,
  LegacyRequestError,
  LegacySetup,
  LegacyTimeoutError,
  LegacyUnavailableError,
  type LegacyErrorClass,
  type LegacySettings,
  type LegacyHook,
} from '@leyyo/legacy';
import type { Client, ClientChannel, ConnectConfig } from 'ssh2';
import { LegacySshConfig, type LegacySshOptions } from './config/ssh.config.ts';
import { ssh2Library } from './library.ts';
import { shellQuote } from './shell-quote.ts';

/**
 * The library's own options of `.native(...)`: ssh2's `ConnectConfig` (algorithms, keepalive, an
 * agent, a socket of its own, `debug`). The server, the credentials, the host check and the connect
 * timeout are the options'.
 */
export type LegacySshNative = Omit<ConnectConfig, (typeof OWN_KEYS)[number]>;

/**
 * The setup of `LegacySsh` and of the drivers over SSH: `.configure(...)`, `.native(...)` with
 * ssh2's `ConnectConfig`, `.attach()`.
 */
export class LegacySshSetup<
  O extends LegacySshOptions = LegacySshOptions,
  D extends LegacySsh<O> = LegacySsh<O>,
> extends LegacySetup<D, O, O, LegacySshNative> {}

/** How `exec` runs a command. */
export interface LegacySshExecOptions {
  /** The folder the command runs in; the login folder when missing. */
  readonly cwd?: string | undefined;
  /** Environment variables of the command, names of letters, digits and `_`. */
  readonly env?: Readonly<Record<string, string>> | undefined;
  /** What the command reads on its standard input; nothing (closed) when missing. */
  readonly stdin?: string | Uint8Array | Readable | undefined;
  /** How long the command may run; the connection's `timeoutMs` when missing, `0` for no limit. */
  readonly timeoutMs?: number | undefined;
  /**
   * How many bytes the command may write to its output and its error output together; 16 MiB
   * when missing. A command that writes more is stopped (its channel is closed) and fails with
   * `LegacyQuotaError`.
   */
  readonly maxOutputBytes?: number | undefined;
}

/** What a command gave back. A non-zero exit code is a result, never an error. */
export interface LegacySshExecResult {
  /** Its standard output, as UTF-8 text. */
  readonly stdout: string;
  /** Its standard error, as UTF-8 text. */
  readonly stderr: string;
  /** Its exit code; `null` when it ended by a signal. */
  readonly code: number | null;
  /** The signal that ended it, named like Node.js names them (`SIGTERM`, `SIGKILL`), when one did. */
  readonly signal?: string | undefined;
}

const log = logger.named('leyyo.legacy.LegacySsh');

/** The keys of ssh2's `ConnectConfig` that the options of the connection set. */
const OWN_KEYS = [
  'host',
  'port',
  'username',
  'password',
  'privateKey',
  'passphrase',
  'hostVerifier',
  'hostHash',
  'readyTimeout',
] as const;

/** How long one operation may take when the options give no `timeoutMs`: 5 minutes. */
const TIMEOUT_MS = 5 * 60 * 1000;

/** How often a keepalive is sent when the options give no `keepaliveIntervalMs`: 15 seconds. */
const KEEPALIVE_INTERVAL_MS = 15 * 1000;

/** How many unanswered keepalives drop the connection when the options give none. */
const KEEPALIVE_COUNT_MAX = 3;

/**
 * What `_kill` reads of a channel of ssh2 beyond its typings. ssh2's own `Channel.signal` sends
 * nothing once the command's stdin ended, and every exec ends it; the protocol's `signal` under
 * it (`channel._client._protocol.signal(remoteChannelId, name)`, ssh2 1.17) has no such check.
 * Every member is optional: a later ssh2 may not have it.
 */
interface SignalChannel {
  readonly outgoing?: { readonly id?: unknown; readonly state?: unknown };
  readonly _client?: {
    readonly _protocol?: { signal?: (channel: number, name: string) => void };
  };
}

/**
 * How long `close` waits for the server to close the connection after saying goodbye: 5 seconds.
 * A server that went silent never does, so the socket is destroyed then.
 */
const CLOSE_GRACE_MS = 5 * 1000;

/** How many bytes of output `exec` collects when its options give no limit: 16 MiB. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/** The name of an environment variable `exec` can set. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The levels of ssh2's errors for a server that cannot be reached or that went away. */
const UNAVAILABLE_LEVELS: ReadonlySet<string> = new Set([
  'client-socket',
  'client-timeout',
  'client-dns',
  'protocol',
]);

/** Messages of ssh2 for a connection that is gone. */
const GONE = /^(Not connected|No response from server|Connection lost before handshake)/;

/** Messages of ssh2 for a private key it cannot use. */
const BAD_KEY = /^(Cannot parse privateKey|Encrypted private key detected)/;

/** `RESOURCE_SHORTAGE` of a refused channel: a limit of sessions of the server. */
const RESOURCE_SHORTAGE = 4;

/**
 * A remote server over SSH, on ssh2: `LegacySsh.create().configure(LEGACY_SSH_CONFIG).attach()`
 * reads `LEGACY_SSH_*`, `.configure({ host, user, password })` takes the options.
 *
 * One SSH connection per instance stays open from bootstrap to shutdown; every command is a
 * channel of it. When it drops, the next operation connects again. `native` is ssh2's `Client`.
 */
export class LegacySsh<O extends LegacySshOptions = LegacySshOptions> extends LegacyBase<
  Client,
  O
> {
  /** The client of the last open; one an aborted open left behind changes no state. */
  private _live: Client | undefined;
  private _isReady = false;
  private _isClosing = false;
  private _connecting: Promise<void> | undefined;
  private _hasWarnedHost = false;
  private _config: ConnectConfig | undefined;

  /** The setup of an SSH connection. */
  static create(name?: string): LegacySshSetup {
    return new LegacySshSetup<LegacySshOptions, LegacySsh>(
      name,
      (settings, n, library, hooks) => new LegacySsh(n, settings, library, hooks),
      LegacySshConfig,
    );
  }

  /** Takes the name, where the settings come from, `.native(...)`, the own hooks and the driver (`ssh`). */
  protected constructor(
    name: string,
    settings: LegacySettings<O, O>,
    library: LegacySshNative | undefined,
    hooks: HookSet<LegacyHook> | undefined,
    tech = 'ssh',
  ) {
    super(tech, name, settings, library, hooks);
  }

  /**
   * Runs a command on the server, through the user's shell, and waits for it to end. `cwd` and
   * `env` are set with a POSIX shell's `cd` and `export` before the command.
   * @throws {LegacyUnavailableError} when the connection is not open or cannot be made again.
   * @throws {LegacyTimeoutError} when the command runs longer than its timeout (its channel is
   * closed); the other error classes, mapped from the library's error.
   * @throws {LegacyQuotaError} when the command writes more than `maxOutputBytes` (its channel is
   * closed).
   * @throws {LegacyRequestError} for an `env` name that is no variable name.
   */
  exec(command: string, options: LegacySshExecOptions = {}): Promise<LegacySshExecResult> {
    return this.run('exec', async (native) => {
      await this.ready(native);
      return this._exec(native, this._command(command, options), options, 'exec');
    });
  }

  /**
   * Connects the client of the library: the options win over `.native(...)`.
   * @throws {DeveloperError} `leyyo.legacy.ssh.missing-host-fingerprint` without `hostFingerprint`;
   * `leyyo.core.transport.refused` for `isHostKeyUnchecked` off loopback without an exception,
   * `leyyo.core.transport.no-reason` for an exception without a reason in `staging` or `production`.
   */
  protected async open(signal?: AbortSignal): Promise<Client> {
    this._isClosing = false;
    this._config = undefined;
    // The library loads with the first open, so importing the driver loads nothing.
    const { Client } = await ssh2Library.load();
    signal?.throwIfAborted();
    const client = new Client();
    // Nothing of an earlier client counts, also of one that is still closing.
    this._live = client;
    this._isReady = false;
    this.reset();
    // An error comes with a close, and the close handler reports the drop. A connect reports its
    // own error, so only an error of a ready connection is logged here (with the error itself,
    // which the drop warning cannot give); a close of ours is no failure.
    client.on('error', (e: unknown) => {
      if (this._isLive(client) && this._isReady && !this._isClosing) {
        log.warn('The SSH connection failed', e, { connection: this.name, driver: this.tech });
      }
    });
    client.on('close', () => {
      if (!this._isLive(client)) {
        return;
      }
      const wasReady = this._isReady;
      this._isReady = false;
      this.reset();
      if (wasReady && !this._isClosing) {
        log.warn('The SSH connection dropped; the next operation connects again', {
          connection: this.name,
          driver: this.tech,
        });
      }
    });
    // A connect that a close overtook (a reconnect still on its way, which the close could not
    // stop) ends as soon as it is ready, so no session stays open after close.
    client.on('ready', () => {
      if (!this._isLive(client)) {
        client.end();
      } else if (this._isClosing) {
        this._isReady = false;
        client.end();
      }
    });
    client.on('keyboard-interactive', (_name, _text, _lang, prompts, finish) => {
      const { password } = this._connectConfig();
      if (password === undefined && prompts.length > 0) {
        // Ends the connect with this error; an empty answer would only look like a wrong password.
        client.emit('error', this._missingPassword());
        return;
      }
      finish(prompts.map(() => password ?? ''));
    });
    const giveUp = (): void => {
      if (this._isLive(client)) {
        this._live = undefined;
        this._isReady = false;
        this.reset();
      }
      this._destroy(client);
    };
    signal?.addEventListener('abort', giveUp, { once: true });
    try {
      await this._connect(client);
    } catch (e) {
      if (this._isLive(client)) {
        this._isClosing = true;
      }
      client.end();
      throw e;
    } finally {
      signal?.removeEventListener('abort', giveUp);
    }
    return client;
  }

  private _missingPassword(): DeveloperError {
    return new DeveloperError(
      'leyyo.legacy.ssh.missing-password',
      'The SSH server asks for a password and the connection has none',
      {
        connection: this.name,
        driver: this.tech,
        hint: 'tryKeyboard of .native(...) lets the server ask (keyboard-interactive), and the driver answers with the password of the connection.',
        fix: 'Set password (LEGACY_SSH_PASSWORD; an empty one only as an option in code), or take tryKeyboard out and log in with privateKey.',
      },
    );
  }

  /** Whether `client` is the connection's own, not one an aborted open left behind. */
  private _isLive(client: Client): boolean {
    return this._live === client;
  }

  protected async shut(native: Client): Promise<void> {
    if (!this._isLive(native)) {
      this._destroy(native);
      return;
    }
    this._isClosing = true;
    if (!this._isReady) {
      native.destroy();
      return;
    }
    await new Promise<void>((resolve) => {
      // A server that went silent never closes its side: the socket is destroyed after a grace.
      const timer = setTimeout(() => {
        log.warn('The SSH server did not close the connection in time; it is destroyed', {
          connection: this.name,
          driver: this.tech,
          graceMs: CLOSE_GRACE_MS,
        });
        this._destroy(native);
      }, CLOSE_GRACE_MS);
      native.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      native.end();
    });
  }

  /**
   * `ping` runs `true` on the server: it proves the connection carries a command, also on a server
   * that never sends an exit status.
   */
  protected async check(native: Client): Promise<void> {
    await this.ready(native);
    try {
      await this._exec(native, 'true', {}, 'ping');
    } catch (e) {
      if (!this.leavesUp(e)) {
        throw e;
      }
    }
  }

  protected errorClassOf(e: unknown): LegacyErrorClass | undefined {
    if (!(e instanceof Error)) {
      return undefined;
    }
    const { level, code, reason } = e as Error & {
      level?: unknown;
      code?: unknown;
      reason?: unknown;
    };
    if (level === 'client-authentication' || BAD_KEY.test(e.message)) {
      return LegacyAuthenticationError;
    }
    if (level === 'handshake') {
      // A host key other than hostFingerprint; any other failed handshake is the system's.
      return e.message.startsWith('Host denied') ? LegacyAuthenticationError : undefined;
    }
    if (typeof level === 'string' && UNAVAILABLE_LEVELS.has(level)) {
      return LegacyUnavailableError;
    }
    if (this.isNetworkCode(code) || GONE.test(e.message)) {
      return LegacyUnavailableError;
    }
    return reason === RESOURCE_SHORTAGE ? LegacyQuotaError : undefined;
  }

  /**
   * Makes sure the connection is up before an operation: connects again when it dropped, once for
   * all the operations waiting for it.
   * @throws {LegacyUnavailableError} when the connection is being closed, and the errors of the
   * library when connecting fails.
   */
  protected async ready(native: Client): Promise<void> {
    if (this._isReady) {
      return;
    }
    if (this._isClosing) {
      throw new LegacyUnavailableError({ connection: this.name, driver: this.tech, op: 'connect' });
    }
    this._connecting ??= this._connect(native).finally(() => {
      this._connecting = undefined;
    });
    await this._connecting;
  }

  /**
   * Forgets what lived on the SSH connection when it closes; a driver over SSH drops its channels
   * here.
   */
  protected reset(): void {
    // Nothing of its own: every command has its own channel.
  }

  /**
   * Runs an operation within the connection's `timeoutMs` (or the one given; 5 minutes when both
   * are missing, none for `0`): on time out, `cancel` runs and the operation fails with
   * `LegacyTimeoutError`; the connection stays up.
   */
  protected limit<T>(
    op: string,
    work: Promise<T>,
    given?: number,
    cancel?: () => void,
  ): Promise<T> {
    const timeoutMs = given ?? this.timeoutMs();
    if (timeoutMs <= 0) {
      return work;
    }
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        cancel?.();
        reject(new LegacyTimeoutError({ connection: this.name, driver: this.tech, op, timeoutMs }));
      }, timeoutMs);
    });
    return Promise.race([work, expired]).finally(() => {
      clearTimeout(timer);
    });
  }

  /** How long one operation may take: the options' `timeoutMs`, 5 minutes when missing. */
  protected timeoutMs(): number {
    return this.resolved().timeoutMs ?? TIMEOUT_MS;
  }

  /**
   * Destroys the socket of the client. ssh2's `destroy()` skips a socket that `end()` already
   * ended, and the `close` of a silent server never comes then; its socket is `_sock`.
   */
  private _destroy(client: Client): void {
    client.destroy();
    (client as unknown as { _sock?: { destroy(): void } })._sock?.destroy();
  }

  /** Connects the client once: resolves when it is ready, rejects with its error. */
  private _connect(client: Client): Promise<void> {
    const config = this._connectConfig();
    return new Promise<void>((resolve, reject) => {
      const onReady = (): void => {
        client.off('error', onError);
        client.off('close', onClose);
        if (this._isClosing || !this._isLive(client)) {
          reject(
            new LegacyUnavailableError({ connection: this.name, driver: this.tech, op: 'connect' }),
          );
          return;
        }
        this._isReady = true;
        resolve();
      };
      const onError = (e: Error): void => {
        client.off('ready', onReady);
        client.off('close', onClose);
        reject(e);
      };
      const onClose = (): void => {
        client.off('ready', onReady);
        client.off('error', onError);
        reject(
          new LegacyUnavailableError({ connection: this.name, driver: this.tech, op: 'connect' }),
        );
      };
      client.once('ready', onReady);
      client.once('error', onError);
      client.once('close', onClose);
      try {
        client.connect(config);
      } catch (e) {
        // A key ssh2 cannot read fails before connecting.
        client.off('error', onError);
        onError(e as Error);
      }
    });
  }

  /** The `ConnectConfig` of the connection, made once: `.native(...)` and the options over it. */
  private _connectConfig(): ConnectConfig {
    if (this._config !== undefined) {
      return this._config;
    }
    const options = this.resolved();
    const library = (this.library ?? {}) as ConnectConfig;
    this.warnOwned(library, OWN_KEYS);
    const { password, privateKey, passphrase, connectTimeoutMs } = options;
    const { keepaliveIntervalMs, keepaliveCountMax } = options;
    const fingerprint = this._fingerprintOf(options);
    this._config = {
      ...library,
      host: options.host,
      port: options.port ?? 22,
      username: options.user,
      hostVerifier: (key: Buffer) => this._verify(key, fingerprint),
      ...(password === undefined ? {} : { password, tryKeyboard: library.tryKeyboard ?? true }),
      ...(privateKey === undefined ? {} : { privateKey }),
      ...(passphrase === undefined ? {} : { passphrase }),
      ...(connectTimeoutMs === undefined ? {} : { readyTimeout: connectTimeoutMs }),
      keepaliveInterval: keepaliveIntervalMs ?? library.keepaliveInterval ?? KEEPALIVE_INTERVAL_MS,
      keepaliveCountMax: keepaliveCountMax ?? library.keepaliveCountMax ?? KEEPALIVE_COUNT_MAX,
    };
    return this._config;
  }

  /**
   * The fingerprint the host key is checked against; `undefined` only for `isHostKeyUnchecked`.
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): a pinned host
   * key is `verified`; an unchecked one is `unverified`, so it opens only on loopback, to the
   * trusted network or with an exception (`insecure`).
   * @throws {DeveloperError} `leyyo.legacy.ssh.missing-host-fingerprint`,
   * `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _fingerprintOf(options: O): string | undefined {
    const { hostFingerprint, isHostKeyUnchecked } = options;
    const isPinned = hostFingerprint !== undefined && hostFingerprint.trim() !== '';
    if (!isPinned && isHostKeyUnchecked !== true) {
      throw new DeveloperError(
        'leyyo.legacy.ssh.missing-host-fingerprint',
        `The SSH connection ${this.name} has no hostFingerprint`,
        {
          connection: this.name,
          driver: this.tech,
          hint: 'Without the host key check anyone on the network path can pose as the server.',
          fix: "Set hostFingerprint (or <PREFIX>_HOST_FINGERPRINT) to the server's key, as `ssh-keygen -lf <key>.pub` prints it: SHA256:...\nOn loopback only, or with insecure: { reason } (<PREFIX>_INSECURE_REASON): isHostKeyUnchecked: true.",
        },
      );
    }
    const prefix = `LEGACY_${this.tech.toUpperCase()}`;
    const host = options.host;
    transportPolicy.check({
      kind: this.tech,
      name: this.name,
      address: `${host.includes(':') ? `[${host}]` : host}:${String(options.port ?? 22)}`,
      tls: isPinned ? 'verified' : 'unverified',
      hasCredentials: options.password !== undefined || options.privateKey !== undefined,
      insecure: options.insecure,
      setting: `${prefix}_HOST_FINGERPRINT (the server's SHA256:... key, never isHostKeyUnchecked), or ${prefix}_INSECURE_REASON`,
    });
    return isPinned ? hostFingerprint : undefined;
  }

  /** Whether the server's host key is the one of `hostFingerprint`; any key without it. */
  private _verify(key: Buffer, expected: string | undefined): boolean {
    const seen = `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
    if (expected === undefined) {
      if (!this._hasWarnedHost) {
        this._hasWarnedHost = true;
        log.warn('The host key of the SSH server is not verified (isHostKeyUnchecked)', {
          connection: this.name,
          driver: this.tech,
          fingerprint: seen,
        });
      }
      return true;
    }
    const given = expected.trim().replace(/=+$/, '');
    return seen === (given.startsWith('SHA256:') ? given : `SHA256:${given}`);
  }

  /**
   * The command with its `export`s and its `cd`, for a POSIX shell.
   * @throws {LegacyRequestError} for an `env` name that is no variable name.
   */
  private _command(command: string, { cwd, env }: LegacySshExecOptions): string {
    const lines: string[] = [];
    for (const [key, value] of Object.entries(env ?? {})) {
      if (!ENV_NAME.test(key)) {
        // The name comes with the call, so it is the caller's input, not a mistake of the code.
        throw new LegacyRequestError({ connection: this.name, driver: this.tech, op: 'exec', key });
      }
      lines.push(`export ${key}=${shellQuote.of(value)}`);
    }
    if (cwd !== undefined) {
      lines.push(`cd ${shellQuote.of(cwd)} || exit 1`);
    }
    return [...lines, command].join('\n');
  }

  /** Runs a command on a channel of its own and collects what it gives back. */
  private _exec(
    native: Client,
    command: string,
    options: LegacySshExecOptions,
    op: string,
  ): Promise<LegacySshExecResult> {
    let channel: ClientChannel | undefined;
    const maxOutputBytes = options.maxOutputBytes ?? MAX_OUTPUT_BYTES;
    const work = new Promise<LegacySshExecResult>((resolve, reject) => {
      const { stdin } = options;
      let hasFailedInput = false;
      if (stdin instanceof Readable) {
        // Listened before the channel opens: a file stream fails right after it is made. A stream
        // that fails stops the command and the exec fails with its error.
        stdin.once('error', (e) => {
          hasFailedInput = true;
          reject(e);
          if (channel !== undefined) {
            stdin.unpipe(channel);
            channel.close();
          }
        });
      }
      native.exec(command, (e, opened) => {
        if (e !== undefined) {
          reject(e);
          return;
        }
        channel = opened;
        if (hasFailedInput) {
          opened.close();
          return;
        }
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let outputBytes = 0;
        let code: number | null = null;
        let signal: string | undefined;
        const collect = (into: Buffer[], chunk: Buffer): void => {
          if (outputBytes > maxOutputBytes) {
            return;
          }
          outputBytes += chunk.length;
          if (outputBytes > maxOutputBytes) {
            // Rejected before the close, which would resolve.
            reject(
              new LegacyQuotaError({
                connection: this.name,
                driver: this.tech,
                op,
                maxOutputBytes,
              }),
            );
            stdout.length = 0;
            stderr.length = 0;
            opened.close();
            return;
          }
          into.push(chunk);
        };
        opened.on('data', (chunk: Buffer) => {
          collect(stdout, chunk);
        });
        opened.stderr.on('data', (chunk: Buffer) => {
          collect(stderr, chunk);
        });
        opened.on('exit', (exitCode: number | null, exitSignal?: string) => {
          code = exitCode;
          signal = exitSignal;
        });
        opened.on('error', (error: Error) => {
          reject(error);
        });
        opened.on('close', () => {
          // No exit status and no signal, whether the connection dropped or the server closed the
          // channel alone: nobody knows how the command ended.
          if (code === null && signal === undefined) {
            const error = new LegacyUnavailableError({
              connection: this.name,
              driver: this.tech,
              op,
            });
            // The channels of a dropped connection close with it: looked at after its own events.
            setImmediate(() => {
              if (this._isLive(native) && this._isReady && !this._isClosing) {
                this.keepUp(error);
              }
              reject(error);
            });
            return;
          }
          resolve({
            stdout: Buffer.concat(stdout).toString('utf8'),
            stderr: Buffer.concat(stderr).toString('utf8'),
            code,
            ...(signal === undefined ? {} : { signal }),
          });
        });
        this._write(opened, stdin);
      });
    });
    return this.limit(op, work, options.timeoutMs, () => {
      if (channel !== undefined) {
        this._kill(channel);
        channel.close();
      }
    });
  }

  /**
   * Asks the server to kill the command of a channel (the `signal` request, `KILL`), before the
   * channel is closed: without it a command without a terminal runs on. A channel that is
   * closing or closed gets nothing; an ssh2 without the private call warns the developer once and the
   * channel is only closed, as before.
   */
  private _kill(channel: ClientChannel): void {
    const { outgoing, _client: client } = channel as unknown as SignalChannel;
    // `eof` is a channel whose stdin ended, as every exec's does; a closing or closed one is over.
    if (outgoing?.state !== 'open' && outgoing?.state !== 'eof') {
      return;
    }
    const protocol = client?._protocol;
    const id = outgoing.id;
    if (typeof protocol?.signal !== 'function' || typeof id !== 'number') {
      developerWarnings.warn(
        'leyyo.legacy.ssh.signal.missing',
        'The installed ssh2 has no way to signal a command; a timed-out command is not killed',
        {
          hint: 'LegacySsh kills a timed-out command through channel._client._protocol.signal of ssh2, a private member this version of ssh2 no longer has; the channel is closed, and the command may run on at the server.',
          fix: 'Use a version of ssh2 that @leyyo/legacy-ssh supports, or upgrade @leyyo/legacy-ssh.',
        },
      );
      return;
    }
    try {
      protocol.signal(id, 'KILL');
    } catch (e) {
      // A connection that went away in the same moment; the close that follows is enough.
      log.debug('The KILL signal of a timed-out SSH command was not sent', e, {
        connection: this.name,
        driver: this.tech,
      });
    }
  }

  /** Gives the command its standard input, then closes it; `_exec` listens to a stream's errors. */
  private _write(channel: ClientChannel, stdin: LegacySshExecOptions['stdin']): void {
    if (stdin === undefined) {
      channel.end();
    } else if (stdin instanceof Readable) {
      stdin.pipe(channel);
    } else {
      channel.end(typeof stdin === 'string' ? Buffer.from(stdin, 'utf8') : Buffer.from(stdin));
    }
  }
}
