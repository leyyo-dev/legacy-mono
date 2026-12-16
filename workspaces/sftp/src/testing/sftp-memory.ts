import type { Readable } from 'node:stream';
import { DeveloperError, type HookSet } from '@leyyo/core';
import type {
  LegacyFileBody,
  LegacyFileEntry,
  LegacyHook,
  LegacySettings,
  LegacyWriteOptions,
} from '@leyyo/legacy';
import { LegacyFilesMemory } from '@leyyo/legacy/testing';
import {
  LegacySshSetup,
  type LegacySshExecResult,
  type LegacySshNative,
  type Ssh2,
} from '@leyyo/legacy-ssh';
import { ssh2 } from '@leyyo/legacy-ssh/sdk';
import { LegacySftpConfig, type LegacySftpOptions } from '../config/sftp.config.ts';
import { LegacySftp, type LegacySftpLeyyo } from '../sftp.ts';

/** The setup of `LegacySftpMemory`: `.configure({ host: 'memory', user: 'test' })`, `.attach()`. */
export class LegacySftpMemorySetup extends LegacySshSetup<LegacySftpOptions, LegacySftpMemory> {}

/**
 * An SFTP server in memory, for tests of code that uses `LegacySftp` without a server
 * (`prv.6.10`): `LegacySftpMemory.create('files').configure({ host: 'memory', user: 'test' })
 * .attach()`. It is a `LegacySftp`, so `legacies.get(LegacySftp, 'files')` and
 * `@InjectLegacy(LegacySftp, ...)` give it, and its calls run through the base like the driver's
 * (open check, metrics, connection state).
 *
 * Its files are `files` (`LegacyFilesMemory` of `@leyyo/legacy/testing`), kept while the object
 * lives, closing included; a test reads or prepares them there. The subset is the one of
 * `LegacyFilesMemory`: files and folders, no links, no permissions; `root` and the credentials of
 * the options are not used. `exec` and the SFTP channel of `$leyyo` are refused with a
 * `DeveloperError` (`leyyo.legacy.sftp.memory-unsupported`). It opens no socket: its `native` is
 * an ssh2 client that never connects.
 */
export class LegacySftpMemory extends LegacySftp {
  /**
   * Opens at start by default (the leyyo `dsr.3.8` rule): it opens nothing real, so its `native`
   * reads right after the start; `eager: false` still leaves it for its first operation.
   */
  static override defaultEager = true;

  /** The files of the server. */
  readonly files: LegacyFilesMemory;
  private _memoryLeyyo: LegacySftpLeyyo | undefined;

  /** The setup of an SFTP server in memory. */
  static override create(name?: string): LegacySftpMemorySetup {
    return new LegacySftpMemorySetup(
      name,
      (settings, n, library, hooks) => new LegacySftpMemory(n, settings, library, hooks),
      LegacySftpConfig,
    );
  }

  protected constructor(
    name: string,
    settings: LegacySettings<LegacySftpOptions, LegacySftpOptions>,
    library: LegacySshNative | undefined,
    hooks: HookSet<LegacyHook> | undefined,
  ) {
    super(name, settings, library, hooks);
    this.files = new LegacyFilesMemory(this.name, this.tech);
  }

  /**
   * The view of the connection for the packages of leyyo; its `channel()` is refused.
   * @internal
   */
  override get $leyyo(): LegacySftpLeyyo {
    if (this._memoryLeyyo === undefined) {
      const base = super.$leyyo;
      this._memoryLeyyo = {
        options: () => base.options(),
        library: base.library,
        isEager: () => base.isEager(),
        channel: () => Promise.reject(this._unsupported('channel')),
      };
    }
    return this._memoryLeyyo;
  }

  /** The entries of a folder in memory, in name order. */
  override list(path = ''): Promise<LegacyFileEntry[]> {
    return this.run('list', () => this.files.list(path));
  }

  /** The entry of a path in memory, or `undefined`. */
  override stat(path: string): Promise<LegacyFileEntry | undefined> {
    return this.run('stat', () => this.files.stat(path));
  }

  /** Whether a path exists in memory. */
  override exists(path: string): Promise<boolean> {
    return this.run('exists', () => this.files.exists(path));
  }

  /** The content of a file in memory. */
  override read(path: string): Promise<Uint8Array> {
    return this.run('read', () => this.files.read(path));
  }

  /** The content of a file in memory as a stream. */
  override readStream(path: string): Promise<Readable> {
    return this.run('read-stream', () => this.files.readStream(path));
  }

  /** Writes a file in memory, at once and whole. */
  override write(path: string, body: LegacyFileBody, options?: LegacyWriteOptions): Promise<void> {
    return this.run('write', () => this.files.write(path, body, options));
  }

  /** Renames a file or a folder in memory. */
  override rename(from: string, to: string): Promise<void> {
    return this.run('rename', () => this.files.rename(from, to));
  }

  /** Removes a file in memory; nothing for a missing one. */
  override remove(path: string): Promise<void> {
    return this.run('remove', () => this.files.remove(path));
  }

  /** Creates a folder in memory with its missing parents. */
  override mkdir(path: string): Promise<void> {
    return this.run('mkdir', () => this.files.mkdir(path));
  }

  /** Removes an empty folder in memory; nothing for a missing one. */
  override rmdir(path: string): Promise<void> {
    return this.run('rmdir', () => this.files.rmdir(path));
  }

  /**
   * Refused: an SFTP server in memory runs no command.
   * @throws {DeveloperError} `leyyo.legacy.sftp.memory-unsupported`.
   */
  override exec(command: string): Promise<LegacySshExecResult> {
    return Promise.reject(this._unsupported('exec', { command }));
  }

  /** An ssh2 client that never connects; no host check, no login, no channel. */
  protected override open(): Promise<Ssh2.Client> {
    return Promise.resolve(new ssh2.Client());
  }

  /** Drops the client that never connected. */
  protected override shut(native: Ssh2.Client): Promise<void> {
    native.destroy();
    return Promise.resolve();
  }

  /** Always up. */
  protected override check(): Promise<void> {
    return Promise.resolve();
  }

  /** The error of a call the memory does not cover. */
  private _unsupported(
    call: string,
    params: Readonly<Record<string, string>> = {},
  ): DeveloperError {
    return new DeveloperError(
      'leyyo.legacy.sftp.memory-unsupported',
      `The SFTP server in memory has no ${call}`,
      {
        connection: this.name,
        driver: this.tech,
        call,
        ...params,
        hint: 'An SFTP server in memory keeps files only (the calls of LegacyFiles); it runs no command and has no SFTP channel.',
        fix: 'Test commands with LegacySshMemory of @leyyo/legacy-ssh/testing, and code that needs the channel against a real server (LEGACY_SFTP_* keys).',
      },
    );
  }
}
