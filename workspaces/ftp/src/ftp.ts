import { randomUUID } from 'node:crypto';
import { PassThrough, Readable, Writable } from 'node:stream';
import { logger, transportPolicy, type HookSet, type TransportTls } from '@leyyo/core';
import {
  LegacyAuthenticationError,
  LegacyBase,
  LegacyConflictError,
  legacyDownloadGuard,
  LegacyNotFoundError,
  LegacyQuotaError,
  LegacyRequestError,
  LegacySetup,
  LegacyTimeoutError,
  LegacyUnavailableError,
  type LegacyErrorClass,
  type LegacyFileBody,
  type LegacyFileEntry,
  type LegacyFileType,
  type LegacyFiles,
  type LegacySettings,
  type LegacyWriteOptions,
  type LegacyHook,
} from '@leyyo/legacy';
import type { AccessOptions, Client, ClientOptions, FileInfo, FileType, FTPError } from 'basic-ftp';
import { LegacyFtpConfig, type LegacyFtpOptions } from './config/ftp.config.ts';
import type { LegacyFtpSecurity } from './legacy-ftp-security.ts';
import { basicFtpLibrary } from './library.ts';

/**
 * The library's own options of `.native(...)`: the TLS options of FTPS (`secureOptions`: a CA,
 * `rejectUnauthorized`, a client certificate), used only with `security` `explicit` or
 * `implicit`, and basic-ftp's client options. The host, the port, the credentials and the TLS
 * mode are the options'.
 */
export type LegacyFtpNative = Pick<AccessOptions, 'secureOptions'> & Partial<ClientOptions>;

/** The setup of `LegacyFtp`: `.configure(...)`, `.native(...)` with basic-ftp's options, `.attach()`. */
export class LegacyFtpSetup extends LegacySetup<
  LegacyFtp,
  LegacyFtpOptions,
  LegacyFtpOptions,
  LegacyFtpNative
> {}

const log = logger.named('leyyo.legacy.LegacyFtp');

/** The error classes of the FTP reply codes. */
const CODES: Readonly<Partial<Record<number, LegacyErrorClass>>> = {
  421: LegacyUnavailableError, // service not available, closing the control connection
  // A data connection of one transfer failed; the control connection is up, so that operation
  // fails (504, retrying may help) and the connection is not marked down.
  425: LegacyTimeoutError, // cannot open the data connection
  426: LegacyTimeoutError, // data connection closed, transfer aborted
  // A temporary refusal of one command; the connection is up, so it fails that operation only
  // and retrying later may help (504), like a busy answer of the other drivers.
  450: LegacyTimeoutError, // file unavailable for now (busy, locked)
  451: LegacyTimeoutError, // action aborted: a local error of the server
  452: LegacyQuotaError, // insufficient storage
  501: LegacyRequestError, // syntax error in the arguments
  502: LegacyRequestError, // command not implemented
  504: LegacyRequestError, // command not implemented for that parameter
  530: LegacyAuthenticationError, // not logged in
  532: LegacyAuthenticationError, // an account is needed for storing files
  550: LegacyNotFoundError, // file unavailable: not found (or no access)
  552: LegacyQuotaError, // exceeded storage allocation
  553: LegacyRequestError, // file name not allowed
};

/** basic-ftp's own errors of a lost connection; they carry no code. */
const DROPPED =
  /^(Server closed connection unexpectedly|Client is closed|User closed client|Socket closed due to)/;

/**
 * The start of basic-ftp's error of a socket that was idle longer than its `timeout` (`Timeout
 * (control socket)`, `Timeout (data socket)`). It closes the client, and the next operation connects
 * again; so after a login it fails that operation only (504) and never marks the connection
 * down. While connecting or logging in it means the server cannot be reached (`_login`).
 */
const TIMEOUT = 'Timeout (';

/**
 * How many temporary files of failed uploads a connection keeps to remove after the next login;
 * beyond it the oldest is given up and logged.
 */
const MAX_LEFTOVERS = 100;

/**
 * The file types of basic-ftp's listings, by the values of its `FileType` (`Unknown`, `File`,
 * `Directory`, `SymbolicLink`); written out, so the driver needs no value of the library before it
 * opens.
 */
const TYPES: Readonly<Record<FileType, LegacyFileType>> = {
  0: 'other',
  1: 'file',
  2: 'directory',
  3: 'symlink',
};

/** The entry of the root of a connection. */
const ROOT_ENTRY: LegacyFileEntry = { name: '', path: '', type: 'directory', size: 0 };

/**
 * The files of an FTP or FTPS server on basic-ftp: `LegacyFtp.create().configure(LEGACY_FTP_CONFIG)
 * .attach()` reads `LEGACY_FTP_*`, `.configure({ host, user, password, root })` takes the options.
 *
 * One control connection per connection; its operations run one after another, in the order they
 * were called (FTP does one command at a time). A dropped connection is opened again by the next
 * operation; the operation that saw the drop fails with `LegacyUnavailableError`, one that saw an
 * idle timeout of a socket with `LegacyTimeoutError`. Transfers are always passive. `write`
 * uploads into a temporary name next to the file and renames it into place. A stream of
 * `readStream` holds the connection until it is read to its end or destroyed. Paths are relative
 * to `root`: an absolute path (a leading `/`) or one with `..` is refused with
 * `LegacyRequestError`, thrown by the call itself.
 */
export class LegacyFtp extends LegacyBase<Client, LegacyFtpOptions> implements LegacyFiles {
  private readonly _library: LegacyFtpNative;
  private _queue: Promise<unknown> = Promise.resolve();
  private _root = '/';
  /**
   * The temporary files (absolute paths) of uploads that failed with the control connection: they
   * could not be removed then, so the next login removes them.
   */
  private readonly _leftovers = new Set<string>();

  /** The setup of an FTP connection. */
  static create(name?: string): LegacyFtpSetup {
    return new LegacyFtpSetup(
      name,
      (settings, n, library, hooks) => new LegacyFtp(n, settings, library, hooks),
      LegacyFtpConfig,
    );
  }

  protected constructor(
    name: string,
    settings: LegacySettings<LegacyFtpOptions, LegacyFtpOptions>,
    library: LegacyFtpNative | undefined,
    hooks: HookSet<LegacyHook> | undefined,
  ) {
    super('ftp', name, settings, library, hooks);
    this._library = library ?? {};
  }

  /**
   * The entries of a folder (`''` for the root), in name order, without `.` and `..`.
   * @throws {LegacyNotFoundError} when the folder does not exist, and the other error classes.
   */
  list(path = ''): Promise<LegacyFileEntry[]> {
    const rel = this._relative(path, 'list', true);
    return this._op('list', async (client) => {
      await client.cd(this._absolute(rel));
      const infos = await client.list();
      return infos
        .filter((i) => i.name !== '.' && i.name !== '..')
        .map((i) => this._entry(rel, i))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    });
  }

  /**
   * The entry of a path, or `undefined` when it does not exist. A file is found with `SIZE` and
   * `MDTM`, anything else from the listing of its folder.
   */
  stat(path: string): Promise<LegacyFileEntry | undefined> {
    const rel = this._relative(path, 'stat', true);
    return this._op('stat', (client) => this._stat(client, rel));
  }

  /** Whether a path exists. */
  exists(path: string): Promise<boolean> {
    const rel = this._relative(path, 'exists', true);
    return this._op('exists', async (client) => (await this._stat(client, rel)) !== undefined);
  }

  /**
   * The content of a file.
   * @throws {LegacyNotFoundError} when the file does not exist, and the other error classes.
   */
  read(path: string): Promise<Uint8Array> {
    const rel = this._relative(path, 'read', false);
    return this._op('read', async (client) => {
      const chunks: Buffer[] = [];
      const sink = new Writable({
        write(chunk: Buffer, _encoding, callback): void {
          chunks.push(chunk);
          callback();
        },
      });
      await client.downloadTo(sink, this._absolute(rel));
      return Buffer.concat(chunks);
    });
  }

  /**
   * The content of a file as a stream. The connection runs no other operation until the stream is
   * read to its end or destroyed; destroying it early closes the control connection, which the
   * next operation opens again. A stream left unread longer than `downloadIdleTimeoutMs` (60
   * seconds by default) is destroyed with `LegacyTimeoutError` the same way.
   * @throws {LegacyNotFoundError} when the file does not exist, and the other error classes; an
   * error after the start destroys the stream with the mapped error.
   */
  readStream(path: string): Promise<Readable> {
    const rel = this._relative(path, 'read-stream', false);
    return this.run(
      'read-stream',
      (client) =>
        new Promise<Readable>((resolve, reject) => {
          this._serial(async () => {
            await this._ready(client, 'read-stream');
            const absolute = this._absolute(rel);
            // A missing file fails here, before the stream is given out.
            await this._size(client, absolute);
            const stream = new PassThrough();
            let isDownloaded = false;
            // The guard listens for errors from the start, so a failure before anyone reads never
            // ends the process; a stream left unread or destroyed early closes the control
            // connection, which ends the download and frees the queue.
            resolve(
              legacyDownloadGuard.wrap(stream, {
                connection: this.name,
                driver: this.tech,
                op: 'read-stream',
                idleTimeoutMs: this.resolved().downloadIdleTimeoutMs,
                release: () => {
                  if (!isDownloaded) {
                    client.close();
                  }
                },
              }),
            );
            try {
              await client.downloadTo(stream, absolute);
              isDownloaded = true;
            } catch (e) {
              client.close();
              stream.destroy(this.mapError(e, 'read-stream'));
            }
          }).catch(reject);
        }),
    );
  }

  /**
   * Writes a file: uploads it into a temporary name in its folder (`.{name}.{random}.part`) and
   * renames it into place, so readers never see half a file. On a server that refuses to rename onto
   * an existing file the old one is moved to `.{name}.{random}.bak` first, removed once the new one
   * is in place and moved back when it cannot be. With `canOverwrite: false` an existing file is a
   * `LegacyConflictError`; the check runs before the upload, so it is not atomic.
   * @throws {LegacyConflictError}, {LegacyNotFoundError} when the folder does not exist, and the
   * other error classes.
   */
  write(path: string, body: LegacyFileBody, options: LegacyWriteOptions = {}): Promise<void> {
    const rel = this._relative(path, 'write', false);
    const canOverwrite = options.canOverwrite ?? true;
    return this._op('write', async (client) => {
      if (!canOverwrite && (await this._stat(client, rel)) !== undefined) {
        throw new LegacyConflictError({ connection: this.name, driver: this.tech, op: 'write' });
      }
      const temp = this._besideOf(rel, 'part');
      const state = { isTempKept: false };
      try {
        await client.uploadFrom(this._readable(body), this._absolute(temp));
        await this._replace(client, temp, rel, canOverwrite, state);
      } catch (e) {
        if (state.isTempKept) {
          throw e;
        }
        if (client.closed) {
          this._leave(this._absolute(temp));
          throw e;
        }
        await client.remove(this._absolute(temp), true).catch(() => undefined);
        // vsftpd refuses a file in a missing folder with 553.
        if (
          this._isCode(e, 550, 553) &&
          (await this._stat(client, this._parentOf(rel))) === undefined
        ) {
          throw LegacyNotFoundError.from(e, {
            connection: this.name,
            driver: this.tech,
            op: 'write',
          });
        }
        throw e;
      }
    });
  }

  /**
   * Renames a file or a folder (`RNFR` / `RNTO`); whether an existing target is replaced is the
   * server's choice (vsftpd replaces a file).
   * @throws {LegacyNotFoundError} when the source or the target's folder does not exist,
   * {LegacyConflictError} when the server refuses the target, and the other error classes.
   */
  rename(from: string, to: string): Promise<void> {
    const source = this._relative(from, 'rename', false);
    const target = this._relative(to, 'rename', false);
    return this._op('rename', async (client) => {
      try {
        await client.rename(this._absolute(source), this._absolute(target));
      } catch (e) {
        if (!this._isCode(e, 550, 553)) {
          throw e;
        }
        const isMissing =
          (await this._stat(client, source)) === undefined ||
          (await this._stat(client, this._parentOf(target))) === undefined;
        const cls = isMissing ? LegacyNotFoundError : LegacyConflictError;
        throw cls.from(e, { connection: this.name, driver: this.tech, op: 'rename' });
      }
    });
  }

  /**
   * Removes a file; nothing for a missing one.
   * @throws {LegacyConflictError} for a folder, and the other error classes.
   */
  remove(path: string): Promise<void> {
    const rel = this._relative(path, 'remove', false);
    return this._op('remove', async (client) => {
      try {
        await client.remove(this._absolute(rel));
      } catch (e) {
        if (!this._isCode(e, 550)) {
          throw e;
        }
        const entry = await this._stat(client, rel);
        if (entry === undefined) {
          return;
        }
        throw entry.type === 'directory'
          ? LegacyConflictError.from(e, { connection: this.name, driver: this.tech, op: 'remove' })
          : e;
      }
    });
  }

  /**
   * Creates a folder with its missing parents; nothing for an existing one.
   * @throws {LegacyConflictError} when a file stands in the way, and the other error classes.
   */
  mkdir(path: string): Promise<void> {
    const rel = this._relative(path, 'mkdir', true);
    return this._op('mkdir', async (client) => {
      const parts = rel === '' ? [] : rel.split('/');
      for (let index = 1; index <= parts.length; index++) {
        const sub = parts.slice(0, index).join('/');
        try {
          await client.send(`MKD ${this._absolute(sub)}`);
        } catch (e) {
          if (!this._isCode(e, 550, 521)) {
            throw e;
          }
          const entry = await this._stat(client, sub);
          if (entry?.type === 'directory') {
            continue;
          }
          throw entry === undefined
            ? e
            : LegacyConflictError.from(e, {
                connection: this.name,
                driver: this.tech,
                op: 'mkdir',
              });
        }
      }
    });
  }

  /**
   * Removes an empty folder; nothing for a missing one.
   * @throws {LegacyConflictError} when the folder is not empty or is a file, and the other error
   * classes.
   */
  rmdir(path: string): Promise<void> {
    const rel = this._relative(path, 'rmdir', false);
    return this._op('rmdir', async (client) => {
      try {
        await client.send(`RMD ${this._absolute(rel)}`);
      } catch (e) {
        if (!this._isCode(e, 550)) {
          throw e;
        }
        if ((await this._stat(client, rel)) === undefined) {
          return;
        }
        throw LegacyConflictError.from(e, {
          connection: this.name,
          driver: this.tech,
          op: 'rmdir',
        });
      }
    });
  }

  /**
   * Creates the client, logs in and checks the root; the options win over `.native(...)`.
   * @throws {DeveloperError} `leyyo.core.transport.refused` off loopback without verified FTPS and
   * without an exception, `leyyo.core.transport.no-reason` for an exception without a reason in
   * `staging` or `production`.
   * @throws {LegacyNotFoundError} when the root does not exist, and the other error classes.
   */
  protected async open(signal?: AbortSignal): Promise<Client> {
    const options = this.resolved();
    const { timeoutMs } = options;
    const { secureOptions, ...clientOptions } = this._library;
    this._checkTransport(options);
    if (secureOptions !== undefined && this._securityOf(options) === 'none') {
      log.warn('secureOptions of .native(...) are not used without security', {
        connection: this.name,
      });
    }
    // The library loads with the first open, so importing the driver loads nothing.
    const { Client } = await basicFtpLibrary.load();
    const client = new Client(timeoutMs, clientOptions);
    const giveUp = (): void => {
      client.close();
    };
    signal?.addEventListener('abort', giveUp, { once: true });
    try {
      await this._login(client, signal);
    } catch (e) {
      client.close();
      throw e;
    } finally {
      signal?.removeEventListener('abort', giveUp);
    }
    return client;
  }

  protected shut(native: Client): Promise<void> {
    if (this._leftovers.size > 0) {
      log.warn('Temporary files of failed uploads stay on the server', {
        connection: this.name,
        paths: [...this._leftovers],
      });
      this._leftovers.clear();
    }
    native.close();
    return Promise.resolve();
  }

  protected check(native: Client): Promise<void> {
    return this._serial(async () => {
      await this._ready(native, 'ping');
      await native.send('NOOP');
    });
  }

  protected errorClassOf(e: unknown): LegacyErrorClass | undefined {
    if (this._isFtpError(e)) {
      return CODES[e.code];
    }
    const code = (e as { code?: unknown } | null)?.code;
    if (this.isNetworkCode(code)) {
      return LegacyUnavailableError;
    }
    if (!(e instanceof Error)) {
      return undefined;
    }
    if (e.message.startsWith(TIMEOUT)) {
      return LegacyTimeoutError;
    }
    return DROPPED.test(e.message) ? LegacyUnavailableError : undefined;
  }

  /**
   * Connects the client (again, after a drop), logs in and finds the absolute path of the root.
   * `connectTimeoutMs` limits the connect and the login.
   */
  private async _login(client: Client, signal?: AbortSignal): Promise<void> {
    try {
      await this._access(client, signal);
    } catch (e) {
      // A server that leaves the connect or the login without an answer cannot be reached.
      if (e instanceof Error && e.message.startsWith(TIMEOUT)) {
        throw LegacyUnavailableError.from(e, {
          connection: this.name,
          driver: this.tech,
          op: 'connect',
        });
      }
      throw e;
    }
  }

  /**
   * The TLS mode of the connection: `security`, else `explicit` off loopback and `none` on
   * loopback.
   */
  private _securityOf(options: LegacyFtpOptions): LegacyFtpSecurity {
    return options.security ?? (transportPolicy.isLoopback(options.host) ? 'none' : 'explicit');
  }

  /**
   * Reports the control connection to the transport policy of `@leyyo/core` (common-1660): off
   * loopback it needs FTPS with the certificate verified, unless it has an exception (`insecure`).
   * The data connections go to the same server with the same protection.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   * @see RFC 4217
   */
  private _checkTransport(options: LegacyFtpOptions): void {
    const mode = this._securityOf(options);
    const tls: TransportTls =
      mode === 'none'
        ? 'none'
        : this._library.secureOptions?.rejectUnauthorized === false
          ? 'unverified'
          : 'verified';
    const { host } = options;
    const port = options.port ?? (mode === 'implicit' ? 990 : 21);
    transportPolicy.check({
      kind: 'ftp',
      name: this.name,
      address: `${host.includes(':') ? `[${host}]` : host}:${String(port)}`,
      tls,
      hasCredentials: options.password !== undefined,
      insecure: options.insecure,
      setting:
        'LEGACY_FTP_SECURITY (explicit or implicit; a private CA: .native({ secureOptions: { ca } })), or LEGACY_FTP_INSECURE_REASON',
    });
  }

  /** Connects the client, logs in and finds the absolute path of the root (`_login`). */
  private async _access(client: Client, signal: AbortSignal | undefined): Promise<void> {
    const options = this.resolved();
    const { host, port, user, password, root, connectTimeoutMs } = options;
    const mode = this._securityOf(options);
    const access = client.access({
      host,
      port: port ?? (mode === 'implicit' ? 990 : 21),
      ...(user === undefined ? {} : { user }),
      ...(password === undefined ? {} : { password }),
      secure: mode === 'explicit' ? true : mode === 'implicit' ? 'implicit' : false,
      ...(mode === 'none' || this._library.secureOptions === undefined
        ? {}
        : { secureOptions: this._library.secureOptions }),
    });
    await this._within(client, access, connectTimeoutMs);
    if (root !== undefined && root !== '') {
      await client.cd(root);
    }
    const absolute = await client.pwd();
    // An open given up keeps no state: another one may run already.
    signal?.throwIfAborted();
    this._root = absolute;
  }

  /** Waits for the login, closing the client when it takes longer than `ms`. */
  private async _within(client: Client, work: Promise<unknown>, ms: number | undefined) {
    if (ms === undefined) {
      await work;
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        client.close();
        reject(
          new LegacyUnavailableError({ connection: this.name, driver: this.tech, op: 'connect' }),
        );
      }, ms);
    });
    try {
      await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Runs one operation: measured and mapped by `run`, after the operations called before it. */
  private _op<T>(op: string, work: (client: Client) => Promise<T>): Promise<T> {
    return this.run(op, (client) =>
      this._serial(async () => {
        await this._ready(client, op);
        return work(client);
      }),
    );
  }

  /** Runs the work after everything queued before it, whatever their result. */
  private _serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this._queue.then(work);
    this._queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * Makes sure the client can run a command: the connection is still open (it may have been
   * closed while the operation waited) and the control connection is up, reconnecting after a drop.
   */
  private async _ready(client: Client, op: string): Promise<void> {
    if (!this.isConnected) {
      throw new LegacyUnavailableError({ connection: this.name, driver: this.tech, op });
    }
    if (client.closed) {
      await this._login(client);
      await this._sweep(client);
    }
  }

  /** Keeps a temporary file to remove after the next login; the oldest goes beyond the limit. */
  private _leave(absolute: string): void {
    this._leftovers.add(absolute);
    if (this._leftovers.size > MAX_LEFTOVERS) {
      const [oldest] = this._leftovers;
      if (oldest !== undefined) {
        this._leftovers.delete(oldest);
        log.warn('The temporary file of a failed upload stays on the server', {
          connection: this.name,
          path: oldest,
        });
      }
    }
  }

  /**
   * Removes the temporary files that failed uploads left, right after a login. One the server
   * refuses (other than missing) is logged and given up; one that meets a lost connection again
   * waits for the next login. Never fails the operation it runs before.
   */
  private async _sweep(client: Client): Promise<void> {
    for (const absolute of [...this._leftovers]) {
      if (client.closed) {
        return;
      }
      try {
        await client.remove(absolute);
        this._leftovers.delete(absolute);
      } catch (e) {
        if (this._isFtpError(e)) {
          this._leftovers.delete(absolute);
          if (e.code !== 550) {
            log.warn('The temporary file of a failed upload could not be removed', e, {
              connection: this.name,
              path: absolute,
            });
          }
        }
      }
    }
  }

  /** The entry of a relative path, or `undefined`. */
  private async _stat(client: Client, rel: string): Promise<LegacyFileEntry | undefined> {
    if (rel === '') {
      return ROOT_ENTRY;
    }
    const absolute = this._absolute(rel);
    const slash = rel.lastIndexOf('/');
    const name = rel.slice(slash + 1);
    const size = await this._size(client, absolute).then(
      (value) => value,
      (e: unknown) => {
        if (this._isCode(e, 550, 500, 502, 504)) {
          return undefined;
        }
        throw e;
      },
    );
    if (size !== undefined) {
      const modifiedAt = await client.lastMod(absolute).catch((e: unknown) => {
        if (this._isFtpError(e)) {
          return undefined;
        }
        throw e;
      });
      return { name, path: rel, type: 'file', size, modifiedAt };
    }
    // Not a file (or no SIZE): a folder, a link or nothing; its folder's listing tells.
    const parent = this._parentOf(rel);
    try {
      await client.cd(this._absolute(parent));
    } catch (e) {
      if (this._isCode(e, 550)) {
        return undefined;
      }
      throw e;
    }
    const info = (await client.list()).find((i) => i.name === name);
    return info === undefined ? undefined : this._entry(parent, info);
  }

  /** The size of a file (`SIZE`); a server without `SIZE` fails with 500, 502 or 504. */
  private async _size(client: Client, absolute: string): Promise<number | undefined> {
    try {
      return await client.size(absolute);
    } catch (e) {
      if (this._isCode(e, 500, 502, 504)) {
        return undefined;
      }
      throw e;
    }
  }

  /** A new hidden name in the folder of a file: `.{name}.{random}.{suffix}`. */
  private _besideOf(rel: string, suffix: string): string {
    const slash = rel.lastIndexOf('/');
    return `${rel.slice(0, slash + 1)}.${rel.slice(slash + 1)}.${randomUUID().slice(0, 8)}.${suffix}`;
  }

  /**
   * Renames the uploaded temporary file onto its name. The old content is never removed before the
   * new one is in place; when neither can take the name, both stay under their hidden names
   * (`state.isTempKept`) and the log says which.
   */
  private async _replace(
    client: Client,
    temp: string,
    rel: string,
    canOverwrite: boolean,
    state: { isTempKept: boolean },
  ): Promise<void> {
    try {
      await client.rename(this._absolute(temp), this._absolute(rel));
    } catch (e) {
      // Some servers (IIS) refuse RNTO onto an existing file.
      if (!canOverwrite || !this._isCode(e, 550, 553)) {
        throw e;
      }
      const entry = await this._stat(client, rel);
      if (entry === undefined) {
        // Another writer replaces the file and has moved the old one away.
        await this._put(client, temp, rel);
        return;
      }
      if (entry.type !== 'file') {
        throw e;
      }
      const from = this._absolute(temp);
      const to = this._absolute(rel);
      const old = this._absolute(this._besideOf(rel, 'bak'));
      // From here on a lost connection leaves it open which name holds what.
      state.isTempKept = true;
      try {
        await client.rename(to, old);
      } catch (moving) {
        if (client.closed) {
          this._logApart(moving, { path: to, old, new: from });
          throw moving;
        }
        state.isTempKept = false;
        if (!this._isCode(moving, 550, 553)) {
          throw moving;
        }
        // Another writer moved it away first, or this login may not: the name is free or taken.
        await this._put(client, temp, rel);
        return;
      }
      try {
        await this._put(client, temp, rel);
      } catch (placing) {
        // With a conflict the name holds the file of another writer, newer than the old one.
        const isReplaced = placing instanceof LegacyConflictError;
        try {
          await (isReplaced ? this._removeOld(client, old) : client.rename(old, to));
          state.isTempKept = false;
        } catch {
          this._logApart(placing, { path: to, old, new: from });
        }
        throw placing;
      }
      await this._removeOld(client, old);
    }
  }

  /**
   * Renames the uploaded file onto a name that should be free.
   * @throws {LegacyConflictError} when the server refuses it and a file has the name.
   */
  private async _put(client: Client, temp: string, rel: string): Promise<void> {
    try {
      await client.rename(this._absolute(temp), this._absolute(rel));
    } catch (e) {
      if (this._isCode(e, 550, 553) && (await this._stat(client, rel))?.type === 'file') {
        throw LegacyConflictError.from(e, {
          connection: this.name,
          driver: this.tech,
          op: 'write',
        });
      }
      throw e;
    }
  }

  /** Removes the old content of a replaced file; never fails. */
  private async _removeOld(client: Client, old: string): Promise<void> {
    await client.remove(old).catch((removing: unknown) => {
      if (client.closed) {
        this._leave(old);
      } else {
        log.warn('The old content of a replaced file could not be removed', removing, {
          connection: this.name,
          path: old,
        });
      }
    });
  }

  /** Tells where the contents are when a file could not be replaced nor put back. */
  private _logApart(e: unknown, names: { path: string; old: string; new: string }): void {
    log.error('A file is not under its name: replacing it failed half way', e, {
      connection: this.name,
      ...names,
      hint: 'The server refused, or the connection dropped, between two renames; `old` holds the content before the write, `new` the one written.',
      fix: 'Rename `new` (or `old`) to `path` by hand, or write the file again and remove both.',
    });
  }

  /** The entry of an item of the listing of the folder `parent`. */
  private _entry(parent: string, info: FileInfo): LegacyFileEntry {
    const type = TYPES[info.type];
    return {
      name: info.name,
      path: parent === '' ? info.name : `${parent}/${info.name}`,
      type,
      size: type === 'directory' ? 0 : info.size,
      modifiedAt: info.modifiedAt,
    };
  }

  /** The body as a stream for the upload. */
  private _readable(body: LegacyFileBody): Readable {
    if (typeof body === 'string') {
      return Readable.from([Buffer.from(body, 'utf8')]);
    }
    if (body instanceof Uint8Array) {
      return Readable.from([Buffer.from(body.buffer, body.byteOffset, body.byteLength)]);
    }
    return body;
  }

  /**
   * A path relative to the root, normalized: no empty or `.` segments. The path comes with the
   * call, so a wrong one is the caller's input, not a mistake of the code. A `..` between
   * backslashes counts too: a Windows server reads them as separators.
   * @throws {LegacyRequestError} for an absolute path (a leading `/`), a path with `..`, or the
   * root where an item is needed.
   */
  private _relative(path: string, op: string, canBeRoot: boolean): string {
    const parts = path.split('/').filter((i) => i !== '' && i !== '.');
    if (
      path.startsWith('/') ||
      path.split(/[\\/]/).includes('..') ||
      (!canBeRoot && parts.length === 0)
    ) {
      throw new LegacyRequestError({ connection: this.name, driver: this.tech, op, path });
    }
    return parts.join('/');
  }

  /** The absolute path on the server of a path relative to the root. */
  private _absolute(rel: string): string {
    if (rel === '') {
      return this._root;
    }
    return this._root.endsWith('/') ? `${this._root}${rel}` : `${this._root}/${rel}`;
  }

  /** The folder of a relative path; `''` for the root. */
  private _parentOf(rel: string): string {
    const slash = rel.lastIndexOf('/');
    return slash < 0 ? '' : rel.slice(0, slash);
  }

  /** Whether an error is an FTP reply with one of the codes. */
  private _isCode(e: unknown, ...codes: number[]): boolean {
    return this._isFtpError(e) && codes.includes(e.code);
  }

  /** Whether an error is an FTP reply of basic-ftp; none before the library is loaded. */
  private _isFtpError(e: unknown): e is FTPError {
    const library = basicFtpLibrary.loaded;
    return library !== undefined && e instanceof library.FTPError;
  }
}
