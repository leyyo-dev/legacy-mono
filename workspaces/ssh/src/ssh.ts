import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { DeveloperError, logger, type HookSet } from '@leyyo/core';
import {
  LegacyAuthenticationError,
  LegacyBase,
  LegacyQuotaError,
  LegacySetup,
  LegacyUnavailableError,
  type LegacyErrorClass,
  type LegacySettings,
  type LegacyHook,
} from '@leyyo/legacy';
import { Client, type ClientChannel, type ConnectConfig } from 'ssh2';
import { LegacySshConfig, type LegacySshOptions } from './config/ssh.config.ts';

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
  /** How long the command may run; the connection's `timeoutMs` when missing. */
  readonly timeoutMs?: number | undefined;
}

/** What a command gave back. A non-zero exit code is a result, never an error. */
export interface LegacySshExecResult {
  /** Its standard output, as UTF-8 text. */
  readonly stdout: string;
  /** Its standard error, as UTF-8 text. */
  readonly stderr: string;
  /** Its exit code; `null` when it ended by a signal or the server sent none. */
  readonly code: number | null;
  /** The signal that ended it, named like Node.js names them (`SIGTERM`, `SIGKILL`), when one did. */
  readonly signal?: string | undefined;
}

const log = logger.named('leyyo.legacy.ssh');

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

/** The name of an environment variable `exec` can set. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Codes of Node's sockets for a server that cannot be reached. */
const NET_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'ENETUNREACH',
  'ENETDOWN',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
]);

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
   * @throws {LegacyUnavailableError} when the connection is not open or cannot be made again, and
   * when the command runs longer than its timeout (its channel is closed); the other error
   * classes, mapped from the library's error.
   * @throws {DeveloperError} `leyyo.legacy.ssh.invalid-env` for a name that is no variable name.
   */
  exec(command: string, options: LegacySshExecOptions = {}): Promise<LegacySshExecResult> {
    return this.run('exec', async (native) => {
      await this.ready(native);
      return this._exec(native, this._command(command, options), options, 'exec');
    });
  }

  /**
   * Connects the client of the library: the options win over `.native(...)`.
   */
  protected async open(): Promise<Client> {
    this._isClosing = false;
    this._config = undefined;
    const client = new Client();
    // An error comes with a close; the close handler reports a dropped connection, and a connect
    // reports its own error.
    client.on('error', () => undefined);
    client.on('close', () => {
      const wasReady = this._isReady;
      this._isReady = false;
      this.reset();
      if (wasReady && !this._isClosing) {
        log.warn('The SSH connection dropped; the next operation connects again', {
          connection: this.name,
        });
      }
    });
    client.on('keyboard-interactive', (_name, _text, _lang, prompts, finish) => {
      const { password } = this.resolved();
      finish(prompts.map(() => password ?? ''));
    });
    try {
      await this._connect(client);
    } catch (e) {
      this._isClosing = true;
      client.end();
      throw e;
    }
    return client;
  }

  protected async shut(native: Client): Promise<void> {
    this._isClosing = true;
    if (!this._isReady) {
      native.destroy();
      return;
    }
    await new Promise<void>((resolve) => {
      native.once('close', () => {
        resolve();
      });
      native.end();
    });
  }

  /** `ping` runs `true` on the server: it proves the connection carries a command. */
  protected async check(native: Client): Promise<void> {
    await this.ready(native);
    await this._exec(native, 'true', {}, 'ping');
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
    if ((typeof code === 'string' && NET_CODES.has(code)) || GONE.test(e.message)) {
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
      throw new LegacyUnavailableError({ connection: this.name, op: 'connect' });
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
   * Runs an operation within the connection's `timeoutMs` (or the one given): on time out,
   * `cancel` runs and the operation fails with `LegacyUnavailableError`.
   */
  protected limit<T>(
    op: string,
    work: Promise<T>,
    timeoutMs = this.resolved().timeoutMs,
    cancel?: () => void,
  ): Promise<T> {
    if (timeoutMs === undefined) {
      return work;
    }
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        cancel?.();
        reject(new LegacyUnavailableError({ connection: this.name, op, timeoutMs }));
      }, timeoutMs);
    });
    return Promise.race([work, expired]).finally(() => {
      clearTimeout(timer);
    });
  }

  /** Connects the client once: resolves when it is ready, rejects with its error. */
  private _connect(client: Client): Promise<void> {
    const config = this._connectConfig();
    return new Promise<void>((resolve, reject) => {
      const onReady = (): void => {
        client.off('error', onError);
        client.off('close', onClose);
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
        reject(new LegacyUnavailableError({ connection: this.name, op: 'connect' }));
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
    for (const key of OWN_KEYS) {
      if (library[key] !== undefined) {
        log.warn(`${key} of .native(...) is overridden by the options`, { connection: this.name });
      }
    }
    const { password, privateKey, passphrase, connectTimeoutMs } = options;
    this._config = {
      ...library,
      host: options.host,
      port: options.port ?? 22,
      username: options.user,
      hostVerifier: (key: Buffer) => this._verify(key, options.hostFingerprint),
      ...(password === undefined ? {} : { password, tryKeyboard: library.tryKeyboard ?? true }),
      ...(privateKey === undefined ? {} : { privateKey }),
      ...(passphrase === undefined ? {} : { passphrase }),
      ...(connectTimeoutMs === undefined ? {} : { readyTimeout: connectTimeoutMs }),
    };
    return this._config;
  }

  /** Whether the server's host key is the one of `hostFingerprint`; any key without it. */
  private _verify(key: Buffer, expected: string | undefined): boolean {
    const seen = `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
    if (expected === undefined) {
      if (!this._hasWarnedHost) {
        this._hasWarnedHost = true;
        log.warn('The host key of the SSH server is not verified; set hostFingerprint', {
          connection: this.name,
          fingerprint: seen,
        });
      }
      return true;
    }
    const given = expected.trim().replace(/=+$/, '');
    return seen === (given.startsWith('SHA256:') ? given : `SHA256:${given}`);
  }

  /** The command with its `export`s and its `cd`, for a POSIX shell. */
  private _command(command: string, { cwd, env }: LegacySshExecOptions): string {
    const lines: string[] = [];
    for (const [key, value] of Object.entries(env ?? {})) {
      if (!ENV_NAME.test(key)) {
        throw new DeveloperError(
          'leyyo.legacy.ssh.invalid-env',
          'An environment variable of exec is named with letters, digits and _',
          { connection: this.name, key },
        );
      }
      lines.push(`export ${key}=${this._quote(value)}`);
    }
    if (cwd !== undefined) {
      lines.push(`cd ${this._quote(cwd)} || exit 1`);
    }
    return [...lines, command].join('\n');
  }

  /** A value in single quotes for a POSIX shell. */
  private _quote(value: string): string {
    return `'${value.replaceAll("'", `'\\''`)}'`;
  }

  /** Runs a command on a channel of its own and collects what it gives back. */
  private _exec(
    native: Client,
    command: string,
    options: LegacySshExecOptions,
    op: string,
  ): Promise<LegacySshExecResult> {
    let channel: ClientChannel | undefined;
    const work = new Promise<LegacySshExecResult>((resolve, reject) => {
      native.exec(command, (e, opened) => {
        if (e !== undefined) {
          reject(e);
          return;
        }
        channel = opened;
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let code: number | null = null;
        let signal: string | undefined;
        opened.on('data', (chunk: Buffer) => stdout.push(chunk));
        opened.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
        opened.on('exit', (exitCode: number | null, exitSignal?: string) => {
          code = exitCode;
          signal = exitSignal;
        });
        opened.on('error', (error: Error) => {
          reject(error);
        });
        opened.on('close', () => {
          resolve({
            stdout: Buffer.concat(stdout).toString('utf8'),
            stderr: Buffer.concat(stderr).toString('utf8'),
            code,
            ...(signal === undefined ? {} : { signal }),
          });
        });
        this._write(opened, options.stdin);
      });
    });
    return this.limit(op, work, options.timeoutMs ?? this.resolved().timeoutMs, () =>
      channel?.close(),
    );
  }

  /** Gives the command its standard input, then closes it. */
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
