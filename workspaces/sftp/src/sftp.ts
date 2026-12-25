import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DeveloperError, logger, type HookSet } from '@leyyo/core';
import {
  LegacyAuthenticationError,
  LegacyConflictError,
  legacyDownloadGuard,
  LegacyNotFoundError,
  LegacyRequestError,
  LegacyTimeoutError,
  LegacyUnavailableError,
  type LegacyErrorClass,
  type LegacyFileBody,
  type LegacyFileEntry,
  type LegacyFiles,
  type LegacyBaseLeyyo,
  type LegacyOperation,
  type LegacyFileType,
  type LegacySettings,
  type LegacyWriteOptions,
  type LegacyHook,
} from '@leyyo/legacy';
import { LegacySsh, LegacySshSetup, type LegacySshNative, type Ssh2 } from '@leyyo/legacy-ssh';
import { LegacySftpConfig, type LegacySftpOptions } from './config/sftp.config.ts';

/** The setup of `LegacySftp`: `.configure(...)`, `.native(...)` with ssh2's `ConnectConfig`, `.attach()`. */
export class LegacySftpSetup extends LegacySshSetup<LegacySftpOptions, LegacySftp> {}

// ssh2 comes with @leyyo/legacy-ssh, which re-exports it.
type Client = Ssh2.Client;
type SFTPWrapper = Ssh2.SFTPWrapper;
type Stats = Ssh2.Stats;

/**
 * The status codes of SFTP (draft-ietf-secsh-filexfer-02, section 7), as ssh2's
 * `utils.sftp.STATUS_CODE` has them; written out, so the driver needs no value of ssh2 before its
 * connection opens and loads it.
 */
const STATUS_CODE = {
  NO_SUCH_FILE: 2,
  PERMISSION_DENIED: 3,
  FAILURE: 4,
  NO_CONNECTION: 6,
  CONNECTION_LOST: 7,
  OP_UNSUPPORTED: 8,
} as const;

const log = logger.named('leyyo.legacy.LegacySftp');

/**
 * How many temporary files of failed writes a connection keeps to remove after it connects again;
 * beyond it the oldest is given up and logged.
 */
const MAX_LEFTOVERS = 100;

/** The status codes of SFTP and their error classes; `FAILURE` is told apart by the operation. */
const STATUSES: Readonly<Record<number, LegacyErrorClass>> = {
  [STATUS_CODE.NO_SUCH_FILE]: LegacyNotFoundError,
  [STATUS_CODE.PERMISSION_DENIED]: LegacyAuthenticationError,
  [STATUS_CODE.NO_CONNECTION]: LegacyUnavailableError,
  [STATUS_CODE.CONNECTION_LOST]: LegacyUnavailableError,
  [STATUS_CODE.OP_UNSUPPORTED]: LegacyRequestError,
};

/** The file type bits of a mode, and the type of each. */
const TYPE_MASK = 0o170000;
const TYPES: Readonly<Record<number, LegacyFileType>> = {
  0o040000: 'directory',
  0o100000: 'file',
  0o120000: 'symlink',
};

/**
 * What only the packages of leyyo use of an SFTP connection (`nam.1.6`): the view of the base and
 * the SFTP channel itself, for a package that needs more than the file operations (ranges,
 * exclusive writes), e.g. `@leyyo/bucket-sftp`.
 * @internal
 */
export interface LegacySftpLeyyo extends LegacyBaseLeyyo<LegacySftpOptions> {
  /**
   * The SFTP channel of the open connection: the open one, or a new one once the connection is up
   * again after a drop. Its paths are the server's, not relative to `root`; nothing it does is
   * measured, mapped or limited by `timeoutMs`, and the caller never closes it.
   * @throws {LegacyUnavailableError} when the connection is not open or is being closed, and the
   * errors of ssh2 when connecting again fails.
   */
  channel(): Promise<SFTPWrapper>;
}

/** A path of the connection: as the caller sees it, and as the server does. */
interface FilePath {
  /** Relative to the root, normalized: `reports/2026/a.csv`; `''` for the root. */
  readonly relative: string;
  /** On the server: the root and the relative path. */
  readonly remote: string;
}

/** What ssh2's callbacks give: an error, or the value. */
type Callback<T> = (e: Error | null | undefined, value: T) => void;

/**
 * The files of a remote folder over SFTP, on ssh2: `LegacySftp.create().configure(LEGACY_SFTP_CONFIG)
 * .attach()` reads `LEGACY_SFTP_*`, `.configure({ host, user, password, root })` takes the options.
 *
 * It is an SSH connection (`LegacySsh`, `exec` included) with one SFTP channel on it, opened at
 * bootstrap and again after a drop. Paths are POSIX paths relative to `root`, never absolute and
 * never with `..`. `write` writes a temporary file in the same folder and renames it into place,
 * so readers never see half a file.
 */
export class LegacySftp extends LegacySsh<LegacySftpOptions> implements LegacyFiles {
  private _sftp: SFTPWrapper | undefined;
  private _opening: Promise<SFTPWrapper> | undefined;
  private _rootPath: string | undefined;
  private _sftpLeyyo: LegacySftpLeyyo | undefined;
  /**
   * The temporary files (server paths) of failed writes that could not be removed then, because
   * the channel was gone or did not answer; removed once a new channel opens.
   */
  private readonly _leftovers = new Set<string>();
  /**
   * What waits on each channel and stops when it closes or fails (`_whileOpen`), with the error of
   * a failed channel; one listener a channel.
   */
  private readonly _closeWaiters = new WeakMap<SFTPWrapper, Set<(e?: unknown) => void>>();

  /** The setup of an SFTP connection. */
  static override create(name?: string): LegacySftpSetup {
    return new LegacySftpSetup(
      name,
      (settings, n, library, hooks) => new LegacySftp(n, settings, library, hooks),
      LegacySftpConfig,
    );
  }

  /** Takes the name, where the settings come from, `.native(...)` and the own hooks. */
  protected constructor(
    name: string,
    settings: LegacySettings<LegacySftpOptions, LegacySftpOptions>,
    library: LegacySshNative | undefined,
    hooks: HookSet<LegacyHook> | undefined,
  ) {
    super(name, settings, library, hooks, 'sftp');
  }

  /**
   * The view of the connection for the packages of leyyo, with its SFTP channel.
   * @internal
   */
  override get $leyyo(): LegacySftpLeyyo {
    if (this._sftpLeyyo === undefined) {
      const base = super.$leyyo;
      this._sftpLeyyo = {
        options: () => base.options(),
        library: base.library,
        isEager: () => base.isEager(),
        channel: async () => this._channel(await this.ensureNative('channel')),
      };
    }
    return this._sftpLeyyo;
  }

  /**
   * The entries of a folder (`''` for the root), in name order, without `.` and `..`.
   * @throws {LegacyNotFoundError} for a missing folder, and the other error classes of the package.
   * @throws {LegacyRequestError} for an absolute path, a path with `..`, or the root where an item
   * is needed.
   */
  async list(path = ''): Promise<LegacyFileEntry[]> {
    const file = this._path(path, 'list', true);
    return this._files('list', async (sftp) => {
      const items = await this._call<Ssh2.FileEntryWithStats[]>((c) => {
        sftp.readdir(file.remote, c);
      });
      return items
        .filter((i) => i.filename !== '.' && i.filename !== '..')
        .map((i) => this._entry(this._join(file.relative, i.filename), i.filename, i.attrs))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    });
  }

  /**
   * The entry of a path, or `undefined` when it does not exist; a symbolic link is itself, not
   * what it points to.
   * @throws {LegacyRequestError} for an absolute path, a path with `..`, or the root where an item
   * is needed.
   */
  async stat(path: string): Promise<LegacyFileEntry | undefined> {
    const file = this._path(path, 'stat', true);
    return this._files('stat', async (sftp) => {
      const stats = await this._lstat(sftp, file.remote);
      return stats === undefined
        ? undefined
        : this._entry(file.relative, posix.basename(file.relative), stats);
    });
  }

  /**
   * Whether a path exists.
   * @throws {LegacyRequestError} for an absolute path, a path with `..`, or the root where an item
   * is needed.
   */
  async exists(path: string): Promise<boolean> {
    const file = this._path(path, 'exists', true);
    return this._files(
      'exists',
      async (sftp) => (await this._lstat(sftp, file.remote)) !== undefined,
    );
  }

  /**
   * The content of a file.
   * @throws {LegacyNotFoundError} for a missing file, and the other error classes of the package.
   * @throws {LegacyRequestError} for an absolute path, a path with `..`, or the root where an item
   * is needed.
   */
  async read(path: string): Promise<Uint8Array> {
    const file = this._path(path, 'read');
    return this._files('read', async (sftp) => {
      const content = await this._call<Buffer>((c) => {
        sftp.readFile(file.remote, c);
      });
      return new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
    });
  }

  /**
   * The content of a file as a stream; the file is opened before it returns, so a missing one
   * fails here. An error while reading is an error of the stream, as ssh2 gives it. A stream left
   * unread longer than `downloadIdleTimeoutMs` (60 seconds by default) is destroyed with
   * `LegacyTimeoutError`, which closes the remote file handle.
   * @throws {LegacyNotFoundError} for a missing file, and the other error classes of the package.
   * @throws {LegacyRequestError} for an absolute path, a path with `..`, or the root where an item
   * is needed.
   */
  async readStream(path: string): Promise<Readable> {
    const file = this._path(path, 'read-stream');
    return this._files('read-stream', async (sftp) => {
      const handle = await this._call<Buffer>((c) => {
        sftp.open(file.remote, 'r', c);
      });
      return legacyDownloadGuard.wrap(
        sftp.createReadStream(file.remote, { handle, autoClose: true }),
        {
          connection: this.name,
          driver: this.tech,
          op: 'read-stream',
          idleTimeoutMs: this.resolved().downloadIdleTimeoutMs,
        },
      );
    });
  }

  /**
   * Writes a file: into a temporary name in the same folder, then renamed into place. Replacing
   * a file uses `posix-rename@openssh.com` where the server has it (atomic); without it the old one
   * is moved to `.{name}.{random}.bak` first, removed once the new one is in place and moved back
   * when it cannot be. With `canOverwrite: false` an existing file is refused, by a check
   * and by the plain SFTP rename, which never replaces a file on OpenSSH. The folder must exist.
   * @throws {LegacyConflictError} for an existing file with `canOverwrite: false`.
   * @throws {LegacyNotFoundError} for a missing folder, and the other error classes of the package.
   * @throws {LegacyRequestError} for an absolute path, a path with `..`, or the root where an item
   * is needed.
   */
  async write(path: string, body: LegacyFileBody, options: LegacyWriteOptions = {}): Promise<void> {
    const file = this._path(path, 'write');
    const canOverwrite = options.canOverwrite ?? true;
    await this._files('write', async (sftp, signal) => {
      if (!canOverwrite && (await this._lstat(sftp, file.remote)) !== undefined) {
        throw new LegacyConflictError({ connection: this.name, driver: this.tech, op: 'write' });
      }
      const temp = this._besideOf(file.remote, 'tmp');
      const state = { isTempKept: false };
      try {
        const source = body instanceof Readable ? body : Readable.from([Buffer.from(body)]);
        // A timed out write stops here: its stream is destroyed and the temporary file removed,
        // so it never renames into place later, over the file of a newer write. The pipeline
        // never ends on a channel that closed (ssh2 waits for the answer to closing the remote
        // file), so the write stops when the channel does.
        await this._whileOpen(
          sftp,
          pipeline(source, sftp.createWriteStream(temp, { flags: 'w' }), { signal }),
          'write',
          signal,
        );
        signal.throwIfAborted();
        await this._place(sftp, temp, file.remote, canOverwrite, state);
      } catch (e) {
        if (!state.isTempKept) {
          await this._discard(sftp, temp);
        }
        throw e;
      }
    });
  }

  /**
   * Renames a file or a folder; an existing target is refused (the plain SFTP rename).
   * @throws {LegacyConflictError} for an existing target.
   * @throws {LegacyNotFoundError} for a missing source, and the other error classes of the package.
   * @throws {LegacyRequestError} for an absolute path, a path with `..`, or the root where an item
   * is needed.
   */
  async rename(from: string, to: string): Promise<void> {
    const source = this._path(from, 'rename');
    const target = this._path(to, 'rename');
    await this._files('rename', (sftp) =>
      this._rename(sftp, source.remote, target.remote, 'rename'),
    );
  }

  /**
   * Removes a file; nothing for a missing one.
   * @throws {LegacyRequestError} for an absolute path, a path with `..`, or the root where an item
   * is needed.
   */
  async remove(path: string): Promise<void> {
    const file = this._path(path, 'remove');
    await this._files('remove', async (sftp) => {
      await this._missing(
        this._call<undefined>((c) => {
          sftp.unlink(file.remote, (e) => {
            c(e, undefined);
          });
        }),
      );
    });
  }

  /**
   * Creates a folder with its missing parents; nothing for an existing one.
   * @throws {LegacyConflictError} when a part of the path is a file.
   * @throws {LegacyRequestError} for an absolute path, a path with `..`, or the root where an item
   * is needed.
   */
  async mkdir(path: string): Promise<void> {
    const file = this._path(path, 'mkdir');
    await this._files('mkdir', async (sftp) => {
      let relative = '';
      for (const part of file.relative.split('/')) {
        relative = this._join(relative, part);
        const remote = this._remote(relative);
        const found = await this._lstat(sftp, remote);
        if (found === undefined) {
          try {
            await this._call<undefined>((c) => {
              sftp.mkdir(remote, (e) => {
                c(e, undefined);
              });
            });
          } catch (e) {
            // Made by someone else in the meantime: fine when it is a folder now.
            if ((await this._lstat(sftp, remote))?.isDirectory() !== true) {
              throw e;
            }
          }
        } else if (!found.isDirectory()) {
          throw new LegacyConflictError({ connection: this.name, driver: this.tech, op: 'mkdir' });
        }
      }
    });
  }

  /**
   * Removes an empty folder; nothing for a missing one.
   * @throws {LegacyConflictError} for a folder that is not empty.
   * @throws {LegacyRequestError} for an absolute path, a path with `..`, or the root where an item
   * is needed.
   */
  async rmdir(path: string): Promise<void> {
    const file = this._path(path, 'rmdir');
    await this._files('rmdir', async (sftp) => {
      try {
        await this._missing(
          this._call<undefined>((c) => {
            sftp.rmdir(file.remote, (e) => {
              c(e, undefined);
            });
          }),
        );
      } catch (e) {
        if (this._isFailure(e) && (await this._lstat(sftp, file.remote)) !== undefined) {
          throw LegacyConflictError.from(e, {
            connection: this.name,
            driver: this.tech,
            op: 'rmdir',
          });
        }
        throw e;
      }
    });
  }

  /**
   * Connects, opens the SFTP channel and checks the root: it exists and is a folder.
   * @throws {DeveloperError} `leyyo.legacy.sftp.invalid-root`.
   */
  protected override async open(signal?: AbortSignal): Promise<Client> {
    const client = await super.open(signal);
    const giveUp = (): void => {
      client.destroy();
    };
    signal?.addEventListener('abort', giveUp, { once: true });
    try {
      const sftp = await this._channel(client);
      const root = this._root();
      if (root !== '') {
        const stats = await this._call<Stats>((c) => {
          sftp.stat(root, c);
        }).catch((e: unknown) => {
          if (this._isMissing(e)) {
            return undefined;
          }
          throw e;
        });
        if (stats?.isDirectory() !== true) {
          throw new DeveloperError(
            'leyyo.legacy.sftp.invalid-root',
            'The root of an SFTP connection is an existing folder on the server',
            {
              connection: this.name,
              driver: this.tech,
              root,
              hint: 'Every path of the connection is relative to its root; the driver never creates the root itself.',
              fix: 'Create the folder on the server, or set root (LEGACY_SFTP_ROOT) to an existing folder.',
            },
          );
        }
      }
      signal?.throwIfAborted();
    } catch (e) {
      // An open given up closes its own client only: another one may run already.
      if (signal?.aborted === true) {
        client.destroy();
      } else {
        await this.shut(client);
      }
      throw e;
    } finally {
      signal?.removeEventListener('abort', giveUp);
    }
    return client;
  }

  /** `ping` reads the root's attributes over the SFTP channel, within `timeoutMs`. */
  protected override async check(native: Client): Promise<void> {
    const sftp = await this._channel(native);
    const root = this._root();
    await this.limit(
      'ping',
      this._call<Stats>((c) => {
        sftp.stat(root === '' ? '.' : root, c);
      }),
    );
  }

  protected override async shut(native: Client): Promise<void> {
    if (this._leftovers.size > 0) {
      log.warn('Temporary files of failed writes stay on the server', {
        connection: this.name,
        paths: [...this._leftovers],
      });
      this._leftovers.clear();
    }
    await super.shut(native);
  }

  protected override reset(): void {
    this._sftp = undefined;
    this._opening = undefined;
  }

  protected override errorClassOf(e: unknown): LegacyErrorClass | undefined {
    const code = (e as { code?: unknown } | undefined)?.code;
    if (e instanceof Error && typeof code === 'number') {
      return STATUSES[code];
    }
    return super.errorClassOf(e);
  }

  /**
   * Runs a file operation on the SFTP channel, within the connection's `timeoutMs`; on time out
   * `signal` aborts, so the work stops what it still does (a transfer) instead of finishing later.
   */
  private _files<T>(
    op: LegacyOperation,
    work: (sftp: SFTPWrapper, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    return this.run(op, (native) => {
      const controller = new AbortController();
      return this.limit(
        op,
        this._channel(native).then((sftp) =>
          this._whileOpen(sftp, work(sftp, controller.signal), op),
        ),
        undefined,
        () => {
          controller.abort();
        },
      );
    });
  }

  /** The SFTP channel: the open one, or a new one once the connection is up. */
  private async _channel(native: Client): Promise<SFTPWrapper> {
    await this.ready(native);
    if (this._sftp !== undefined) {
      return this._sftp;
    }
    if (this._opening !== undefined) {
      return this._opening;
    }
    const opening = this._call<SFTPWrapper>((c) => native.sftp(c))
      .then((sftp) => {
        this._closeWaiters.set(sftp, new Set());
        // A protocol error of ssh2 (a malformed packet) is emitted on the channel before ssh2
        // ends it; without a listener the emit throws, ssh2 never fails the pending requests and
        // they wait for the operation's timeout. So it is logged and fails them at once.
        sftp.on('error', (e: unknown) => {
          log.warn('The SFTP channel failed; the next operation opens a new one', e, {
            connection: this.name,
          });
          this._release(sftp, e);
          sftp.destroy();
        });
        sftp.on('close', () => {
          this._release(sftp);
        });
        this._sftp = sftp;
        if (this._leftovers.size > 0) {
          void this._sweep(sftp);
        }
        return sftp;
      })
      .finally(() => {
        if (this._opening === opening) {
          this._opening = undefined;
        }
      });
    this._opening = opening;
    return opening;
  }

  /**
   * Forgets a channel that closed or failed and stops what waits on it, with the channel's error
   * when it failed.
   */
  private _release(sftp: SFTPWrapper, e?: unknown): void {
    if (this._sftp === sftp) {
      this._sftp = undefined;
    }
    const waiters = this._closeWaiters.get(sftp);
    this._closeWaiters.delete(sftp);
    for (const waiter of waiters ?? []) {
      waiter(e);
    }
  }

  /**
   * Waits for work on the channel, but no longer than the channel is open or `signal` lets it:
   * ssh2 sends nothing for a request on a closed channel and never answers it.
   * @throws {LegacyUnavailableError} when the channel closes or fails first (with the channel's
   * error as its cause); the reason of `signal` when it
   * aborts first.
   */
  private _whileOpen<T>(
    sftp: SFTPWrapper,
    work: Promise<T>,
    op: LegacyOperation,
    signal?: AbortSignal,
  ): Promise<T> {
    let onClose: ((e?: unknown) => void) | undefined;
    let onAbort: (() => void) | undefined;
    const stopped = new Promise<never>((_resolve, reject) => {
      onClose = (e?: unknown): void => {
        const params = { connection: this.name, driver: this.tech, op };
        reject(
          e === undefined
            ? new LegacyUnavailableError(params)
            : LegacyUnavailableError.from(e, params),
        );
      };
      onAbort = (): void => {
        const reason: unknown = signal?.reason;
        reject(
          reason instanceof Error
            ? reason
            : new LegacyTimeoutError({ connection: this.name, driver: this.tech, op }),
        );
      };
      const waiters = this._closeWaiters.get(sftp);
      if (this._sftp !== sftp || waiters === undefined) {
        onClose();
        return;
      }
      waiters.add(onClose);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    // The work may still fail after the race is over; nobody waits for it then.
    work.catch(() => undefined);
    return Promise.race([work, stopped]).finally(() => {
      if (onClose !== undefined) {
        this._closeWaiters.get(sftp)?.delete(onClose);
      }
      if (onAbort !== undefined) {
        signal?.removeEventListener('abort', onAbort);
      }
    });
  }

  /**
   * Removes the temporary file of a failed write. When the channel is gone (the request would
   * never be sent) or the server does not answer within `timeoutMs`, the file is kept for
   * `_sweep`, which removes it once a new channel opens.
   */
  private async _discard(sftp: SFTPWrapper, temp: string): Promise<void> {
    if (this._sftp !== sftp) {
      this._leave(temp);
      return;
    }
    try {
      await this._missing(this.limit('write', this._unlink(sftp, temp)));
    } catch (e) {
      if (this._isAnswer(e)) {
        log.warn('The temporary file of a failed write could not be removed', e, {
          connection: this.name,
          path: temp,
        });
      } else {
        this._leave(temp);
      }
    }
  }

  /** Keeps a temporary file to remove later; the oldest is given up beyond `MAX_LEFTOVERS`. */
  private _leave(temp: string): void {
    this._leftovers.add(temp);
    if (this._leftovers.size > MAX_LEFTOVERS) {
      const [oldest] = this._leftovers;
      if (oldest !== undefined) {
        this._leftovers.delete(oldest);
        log.warn('The temporary file of a failed write stays on the server', {
          connection: this.name,
          path: oldest,
        });
      }
    }
  }

  /**
   * Removes the temporary files that failed writes left, on a new channel; one that the server
   * refuses is logged and given up, one that meets a lost channel again waits for the next one.
   */
  private async _sweep(sftp: SFTPWrapper): Promise<void> {
    for (const temp of [...this._leftovers]) {
      if (this._sftp !== sftp) {
        return;
      }
      try {
        await this._missing(this.limit('write', this._unlink(sftp, temp)));
        this._leftovers.delete(temp);
      } catch (e) {
        if (this._isAnswer(e)) {
          this._leftovers.delete(temp);
          log.warn('The temporary file of a failed write could not be removed', e, {
            connection: this.name,
            path: temp,
          });
        }
      }
    }
  }

  /** Removes a file on the server. */
  private _unlink(sftp: SFTPWrapper, remote: string): Promise<undefined> {
    return this._call<undefined>((c) => {
      sftp.unlink(remote, (e) => {
        c(e, undefined);
      });
    });
  }

  /**
   * Whether an error is an answer of the server (a status code other than a lost connection), so
   * asking again would not help.
   */
  private _isAnswer(e: unknown): boolean {
    const code = (e as { code?: unknown } | undefined)?.code;
    return (
      e instanceof Error && typeof code === 'number' && STATUSES[code] !== LegacyUnavailableError
    );
  }

  /**
   * Moves the temporary file into place: atomic and overwriting with `posix-rename@openssh.com`,
   * else the plain rename, which refuses an existing target: the old file is moved away for it. The
   * old content is never removed before the new one is in place; when neither can take the name,
   * both stay under their hidden names (`state.isTempKept`) and the log says which.
   */
  private async _place(
    sftp: SFTPWrapper,
    temp: string,
    remote: string,
    canOverwrite: boolean,
    state: { isTempKept: boolean },
  ): Promise<void> {
    if (canOverwrite) {
      try {
        await this._whileOpen(
          sftp,
          this._call<undefined>((c) => {
            sftp.ext_openssh_rename(temp, remote, (e) => {
              c(e, undefined);
            });
          }),
          'write',
        );
        return;
      } catch (e) {
        // ssh2 throws before sending when the server does not offer the extension.
        if (!(e instanceof Error) || !e.message.startsWith('Server does not support')) {
          throw e;
        }
      }
      // A folder in the way stays; the rename below refuses it as a conflict.
      const entry = await this._whileOpen(sftp, this._lstat(sftp, remote), 'write');
      if (entry !== undefined && !entry.isDirectory()) {
        await this._swap(sftp, temp, remote, state);
        return;
      }
    }
    await this._rename(sftp, temp, remote, 'write');
  }

  /** A new hidden name in the folder of a file: `.{name}.{random}.{suffix}`. */
  private _besideOf(remote: string, suffix: string): string {
    return posix.join(
      posix.dirname(remote),
      `.${posix.basename(remote)}.${randomUUID().slice(0, 8)}.${suffix}`,
    );
  }

  /** Replaces a file by two plain renames, with the old one moved back when the second fails. */
  private async _swap(
    sftp: SFTPWrapper,
    temp: string,
    remote: string,
    state: { isTempKept: boolean },
  ): Promise<void> {
    const old = this._besideOf(remote, 'bak');
    const names = { path: remote, old, new: temp };
    // From here on a lost connection leaves it open which name holds what.
    state.isTempKept = true;
    try {
      await this._rename(sftp, remote, old, 'write');
    } catch (e) {
      if (this._isMissing(e)) {
        // Another writer moved it away first: the name is free, or taken again (a conflict).
        state.isTempKept = false;
        await this._rename(sftp, temp, remote, 'write');
        return;
      }
      if (this._isAnswer(e) || e instanceof LegacyConflictError) {
        state.isTempKept = false;
      } else {
        this._logApart(e, names);
      }
      throw e;
    }
    try {
      await this._rename(sftp, temp, remote, 'write');
    } catch (e) {
      // With a conflict the name holds the file of another writer, newer than the old one.
      let isReplaced = e instanceof LegacyConflictError;
      let isBack = false;
      if (!isReplaced) {
        try {
          await this._rename(sftp, old, remote, 'write');
          isBack = true;
        } catch (back) {
          isReplaced = back instanceof LegacyConflictError;
        }
      }
      state.isTempKept = !isBack && !isReplaced;
      if (isReplaced) {
        await this._discard(sftp, old);
      } else if (!isBack) {
        this._logApart(e, names);
      }
      throw e;
    }
    await this._discard(sftp, old);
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

  /** The plain SFTP rename; a `FAILURE` with an existing target is `LegacyConflictError`. */
  private async _rename(sftp: SFTPWrapper, from: string, to: string, op: string): Promise<void> {
    try {
      // On a closed channel ssh2 answers nothing: the rename fails when the channel does.
      await this._whileOpen(
        sftp,
        this._call<undefined>((c) => {
          sftp.rename(from, to, (e) => {
            c(e, undefined);
          });
        }),
        op,
      );
    } catch (e) {
      if (
        this._isFailure(e) &&
        (await this._whileOpen(sftp, this._lstat(sftp, to), op)) !== undefined
      ) {
        throw LegacyConflictError.from(e, { connection: this.name, driver: this.tech, op });
      }
      throw e;
    }
  }

  /** The attributes of a path, the link itself; `undefined` when it does not exist. */
  private async _lstat(sftp: SFTPWrapper, remote: string): Promise<Stats | undefined> {
    try {
      return await this._call<Stats>((c) => {
        sftp.lstat(remote, c);
      });
    } catch (e) {
      if (this._isMissing(e)) {
        return undefined;
      }
      throw e;
    }
  }

  /** Waits for an operation; a missing path is fine. */
  private async _missing(work: Promise<unknown>): Promise<void> {
    try {
      await work;
    } catch (e) {
      if (!this._isMissing(e)) {
        throw e;
      }
    }
  }

  private _isMissing(e: unknown): boolean {
    return (e as { code?: unknown } | undefined)?.code === STATUS_CODE.NO_SUCH_FILE;
  }

  private _isFailure(e: unknown): boolean {
    return (e as { code?: unknown } | undefined)?.code === STATUS_CODE.FAILURE;
  }

  /** Calls a method of ssh2 that takes a callback; its synchronous throw rejects too. */
  private _call<T>(work: (callback: Callback<T>) => void): Promise<T> {
    // A synchronous throw of ssh2 in the executor rejects the promise too.
    return new Promise<T>((resolve, reject) => {
      work((e, value) => {
        if (e !== undefined && e !== null) {
          reject(e);
        } else {
          resolve(value);
        }
      });
    });
  }

  /** The entry of a path from its attributes. */
  private _entry(path: string, name: string, stats: Stats | Ssh2.Attributes): LegacyFileEntry {
    // A server may leave out any attribute.
    const { mode, size, mtime } = stats as Partial<Ssh2.Attributes>;
    const type = TYPES[(mode ?? 0) & TYPE_MASK] ?? 'other';
    return {
      name,
      path,
      type,
      size: type === 'directory' ? 0 : (size ?? 0),
      ...(mtime === undefined ? {} : { modifiedAt: new Date(mtime * 1000) }),
    };
  }

  /**
   * A path of the caller: POSIX, relative to the root, without `..`; `''` (the root) only where
   * `canBeRoot`. The path comes with the call, so a wrong one is the caller's input, not a mistake
   * of the code. A `..` between backslashes counts too: a Windows server reads them as separators.
   * @throws {LegacyRequestError} for an absolute path, a path with `..`, or the root where an item
   * is needed.
   */
  private _path(path: string, op: LegacyOperation, canBeRoot = false): FilePath {
    const parts = path.split('/').filter((i) => i !== '' && i !== '.');
    if (
      path.startsWith('/') ||
      path.split(/[\\/]/).includes('..') ||
      (!canBeRoot && parts.length === 0)
    ) {
      throw new LegacyRequestError({ connection: this.name, driver: this.tech, op, path });
    }
    const relative = parts.join('/');
    return { relative, remote: this._remote(relative) };
  }

  /** A relative path on the server: under the root. */
  private _remote(relative: string): string {
    const root = this._root();
    if (root === '') {
      return relative === '' ? '.' : relative;
    }
    return relative === '' ? root : posix.join(root, relative);
  }

  /** The root without its trailing `/`; `''` for the login folder. */
  private _root(): string {
    if (this._rootPath === undefined) {
      const root = (this.resolved().root ?? '').trim();
      this._rootPath = root === '/' ? '/' : root.replace(/\/+$/, '');
    }
    return this._rootPath;
  }

  private _join(folder: string, name: string): string {
    return folder === '' ? name : `${folder}/${name}`;
  }
}
