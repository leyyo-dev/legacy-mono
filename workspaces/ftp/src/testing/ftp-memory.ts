import type { Readable } from 'node:stream';
import type { HookSet } from '@leyyo/core';
import {
  LegacySetup,
  type LegacyFileBody,
  type LegacyFileEntry,
  type LegacyHook,
  type LegacySettings,
  type LegacyWriteOptions,
} from '@leyyo/legacy';
import { LegacyFilesMemory } from '@leyyo/legacy/testing';
import { Client } from 'basic-ftp';
import { LegacyFtpConfig, type LegacyFtpOptions } from '../config/ftp.config.ts';
import { LegacyFtp, type LegacyFtpNative } from '../ftp.ts';

/** The setup of `LegacyFtpMemory`: `.configure({ host: 'memory' })`, `.attach()`. */
export class LegacyFtpMemorySetup extends LegacySetup<
  LegacyFtpMemory,
  LegacyFtpOptions,
  LegacyFtpOptions,
  LegacyFtpNative
> {}

/**
 * An FTP server in memory, for tests of code that uses `LegacyFtp` without a server (`prv.6.10`):
 * `LegacyFtpMemory.create('reports').configure({ host: 'memory' }).attach()`. It is a `LegacyFtp`,
 * so `legacies.get(LegacyFtp, 'reports')` and `@InjectLegacy(LegacyFtp, ...)` give it, and its
 * calls run through the base like the driver's (open check, metrics, connection state).
 *
 * Its files are `files` (`LegacyFilesMemory` of `@leyyo/legacy/testing`), kept while the object
 * lives, closing included; a test reads or prepares them there. The subset is the one of
 * `LegacyFilesMemory`: files and folders, no links, no permissions; `root` and the credentials of
 * the options are not used. It opens no socket: its `native` is a basic-ftp client that never
 * connects, so code that talks FTP through it directly is not covered.
 */
export class LegacyFtpMemory extends LegacyFtp {
  /**
   * Opens at start by default (the leyyo `dsr.3.8` rule): it opens nothing real, so its `native`
   * reads right after the start; `eager: false` still leaves it for its first operation.
   */
  static override defaultEager = true;

  /** The files of the server. */
  readonly files: LegacyFilesMemory;

  /** The setup of an FTP server in memory. */
  static override create(name?: string): LegacyFtpMemorySetup {
    return new LegacyFtpMemorySetup(
      name,
      (settings, n, library, hooks) => new LegacyFtpMemory(n, settings, library, hooks),
      LegacyFtpConfig,
    );
  }

  protected constructor(
    name: string,
    settings: LegacySettings<LegacyFtpOptions, LegacyFtpOptions>,
    library: LegacyFtpNative | undefined,
    hooks: HookSet<LegacyHook> | undefined,
  ) {
    super(name, settings, library, hooks);
    this.files = new LegacyFilesMemory(this.name, this.tech);
  }

  /** The entries of a folder (`''` for the root), in name order. */
  override list(path = ''): Promise<LegacyFileEntry[]> {
    return this.run('list', () => this.files.list(path));
  }

  /** The entry of a path, or `undefined` when it does not exist. */
  override stat(path: string): Promise<LegacyFileEntry | undefined> {
    return this.run('stat', () => this.files.stat(path));
  }

  /** Whether a path exists. */
  override exists(path: string): Promise<boolean> {
    return this.run('exists', () => this.files.exists(path));
  }

  /** A copy of the content of a file. */
  override read(path: string): Promise<Uint8Array> {
    return this.run('read', () => this.files.read(path));
  }

  /** The content of a file as a stream. */
  override readStream(path: string): Promise<Readable> {
    return this.run('read-stream', () => this.files.readStream(path));
  }

  /** Writes a file at once, after its whole body is read. */
  override write(path: string, body: LegacyFileBody, options?: LegacyWriteOptions): Promise<void> {
    return this.run('write', () => this.files.write(path, body, options));
  }

  /** Renames a file or a folder, with its content. */
  override rename(from: string, to: string): Promise<void> {
    return this.run('rename', () => this.files.rename(from, to));
  }

  /** Removes a file; nothing for a missing one. */
  override remove(path: string): Promise<void> {
    return this.run('remove', () => this.files.remove(path));
  }

  /** Creates a folder with its missing parents; nothing for an existing one. */
  override mkdir(path: string): Promise<void> {
    return this.run('mkdir', () => this.files.mkdir(path));
  }

  /** Removes an empty folder; nothing for a missing one. */
  override rmdir(path: string): Promise<void> {
    return this.run('rmdir', () => this.files.rmdir(path));
  }

  /** A basic-ftp client that never connects; no login, no root check. */
  protected override open(): Promise<Client> {
    return Promise.resolve(new Client());
  }

  /** Closes the client that never connected. */
  protected override shut(native: Client): Promise<void> {
    native.close();
    return Promise.resolve();
  }

  /** Always up. */
  protected override check(): Promise<void> {
    return Promise.resolve();
  }
}
