import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import type { LegacyFileBody, LegacyFileEntry, LegacyFiles, LegacyWriteOptions } from '../files.ts';
import { LegacyConflictError } from '../legacy-conflict.error.ts';
import type { LegacyFileType } from '../legacy-file-type.ts';
import { LegacyNotFoundError } from '../legacy-not-found.error.ts';
import { LegacyRequestError } from '../legacy-request.error.ts';

/** A file or a folder of `LegacyFilesMemory`. */
interface MemoryNode {
  readonly type: Extract<LegacyFileType, 'file' | 'directory'>;
  /** The content of a file; empty for a folder. */
  readonly data: Uint8Array;
  readonly modifiedAt: Date;
}

/**
 * The files of a file transfer server in memory, with the calls of `LegacyFiles` and the path rules
 * of the drivers (`prv.6.8`): what the memory doubles of `@leyyo/legacy-ftp` and
 * `@leyyo/legacy-sftp` keep, and what a test of code that takes `LegacyFiles` uses directly. It
 * keeps everything written while the object lives.
 *
 * The subset: files and folders only (no links, no permissions, no owners); paths are POSIX paths
 * relative to the root, an absolute path or one with `..` is a `LegacyRequestError` as with every
 * driver. A write into a missing folder, the content of a missing file and a rename of a missing
 * entry are `LegacyNotFoundError`; a folder where a file is meant (or a file where a folder is
 * meant), a write with `canOverwrite: false` over a file and the removal of a folder that is not
 * empty are `LegacyConflictError`. A rename replaces a file at the target, as vsftpd and OpenSSH
 * with `posix-rename` do. Writes are atomic: readers never see half a file.
 */
export class LegacyFilesMemory implements LegacyFiles {
  /** The entries by path; the root (`''`) is always a folder and is not kept here. */
  private readonly _nodes = new Map<string, MemoryNode>();
  private readonly _connection: string;
  private readonly _driver: string;

  /**
   * Takes the name the errors give as their `connection` and the technology they give as their
   * `driver`; `memory` by default.
   */
  constructor(connection = 'memory', driver = 'memory') {
    this._connection = connection;
    this._driver = driver;
  }

  /** The entries of a folder (`''` for the root), in name order. */
  list(path = ''): Promise<LegacyFileEntry[]> {
    return this._try(() => {
      const rel = this._relative(path, 'list', true);
      if (this._typeOf(rel) !== 'directory') {
        throw new LegacyNotFoundError({
          connection: this._connection,
          driver: this._driver,
          op: 'list',
        });
      }
      return [...this._nodes.keys()]
        .filter((key) => this._parentOf(key) === rel)
        .sort()
        .map((key) => this._entryOf(key));
    });
  }

  /** The entry of a path, or `undefined` when it does not exist. */
  stat(path: string): Promise<LegacyFileEntry | undefined> {
    return this._try(() => {
      const rel = this._relative(path, 'stat', true);
      return this._typeOf(rel) === undefined ? undefined : this._entryOf(rel);
    });
  }

  /** Whether a path exists. */
  exists(path: string): Promise<boolean> {
    return this._try(() => this._typeOf(this._relative(path, 'exists', true)) !== undefined);
  }

  /** A copy of the content of a file. */
  read(path: string): Promise<Uint8Array> {
    return this._try(() => Uint8Array.from(this._file(path, 'read').data));
  }

  /** The content of a file as a stream. */
  readStream(path: string): Promise<Readable> {
    return this._try(() => Readable.from([Buffer.from(this._file(path, 'read-stream').data)]));
  }

  /** Writes a file at once, after its whole body is read. */
  async write(path: string, body: LegacyFileBody, options: LegacyWriteOptions = {}): Promise<void> {
    const rel = this._relative(path, 'write', false);
    // The whole body first, as a driver uploads into a temporary name: a failed body writes nothing.
    const data =
      typeof body === 'string'
        ? new TextEncoder().encode(body)
        : body instanceof Uint8Array
          ? Uint8Array.from(body)
          : new Uint8Array(await buffer(body));
    if (this._typeOf(this._parentOf(rel)) !== 'directory') {
      throw new LegacyNotFoundError({
        connection: this._connection,
        driver: this._driver,
        op: 'write',
      });
    }
    const type = this._typeOf(rel);
    if (type === 'directory' || (type === 'file' && options.canOverwrite === false)) {
      throw new LegacyConflictError({
        connection: this._connection,
        driver: this._driver,
        op: 'write',
      });
    }
    this._nodes.set(rel, { type: 'file', data, modifiedAt: new Date() });
  }

  /** Renames a file or a folder, with its content. */
  rename(from: string, to: string): Promise<void> {
    return this._try(() => {
      const source = this._relative(from, 'rename', false);
      const target = this._relative(to, 'rename', false);
      const node = this._nodes.get(source);
      if (node === undefined || this._typeOf(this._parentOf(target)) !== 'directory') {
        throw new LegacyNotFoundError({
          connection: this._connection,
          driver: this._driver,
          op: 'rename',
        });
      }
      if (source === target) {
        return;
      }
      const existing = this._nodes.get(target);
      if (
        existing?.type === 'directory' ||
        (existing !== undefined && node.type === 'directory') ||
        target.startsWith(`${source}/`)
      ) {
        throw new LegacyConflictError({
          connection: this._connection,
          driver: this._driver,
          op: 'rename',
        });
      }
      const moved = [...this._nodes].filter(
        ([key]) => key === source || key.startsWith(`${source}/`),
      );
      for (const [key] of moved) {
        this._nodes.delete(key);
      }
      for (const [key, value] of moved) {
        this._nodes.set(`${target}${key.slice(source.length)}`, value);
      }
    });
  }

  /** Removes a file; nothing for a missing one. */
  remove(path: string): Promise<void> {
    return this._try(() => {
      const rel = this._relative(path, 'remove', false);
      const type = this._typeOf(rel);
      if (type === 'directory') {
        throw new LegacyConflictError({
          connection: this._connection,
          driver: this._driver,
          op: 'remove',
        });
      }
      this._nodes.delete(rel);
    });
  }

  /** Creates a folder with its missing parents; nothing for an existing one. */
  mkdir(path: string): Promise<void> {
    return this._try(() => {
      const rel = this._relative(path, 'mkdir', true);
      const parts = rel === '' ? [] : rel.split('/');
      for (let index = 1; index <= parts.length; index++) {
        const sub = parts.slice(0, index).join('/');
        const type = this._typeOf(sub);
        if (type === 'file') {
          throw new LegacyConflictError({
            connection: this._connection,
            driver: this._driver,
            op: 'mkdir',
          });
        }
        if (type === undefined) {
          this._nodes.set(sub, {
            type: 'directory',
            data: new Uint8Array(0),
            modifiedAt: new Date(),
          });
        }
      }
    });
  }

  /** Removes an empty folder; nothing for a missing one. */
  rmdir(path: string): Promise<void> {
    return this._try(() => {
      const rel = this._relative(path, 'rmdir', false);
      const type = this._typeOf(rel);
      if (type === undefined) {
        return;
      }
      if (type === 'file' || [...this._nodes.keys()].some((key) => key.startsWith(`${rel}/`))) {
        throw new LegacyConflictError({
          connection: this._connection,
          driver: this._driver,
          op: 'rmdir',
        });
      }
      this._nodes.delete(rel);
    });
  }

  /** Runs a call whose work is synchronous, so a thrown error becomes the rejection. */
  private _try<T>(work: () => T): Promise<T> {
    return Promise.try(work);
  }

  /** The file at a path. */
  private _file(path: string, op: string): MemoryNode {
    const node = this._nodes.get(this._relative(path, op, false));
    if (node?.type !== 'file') {
      throw new LegacyNotFoundError({ connection: this._connection, driver: this._driver, op });
    }
    return node;
  }

  /** What is at a path: the root is a folder. */
  private _typeOf(rel: string): MemoryNode['type'] | undefined {
    return rel === '' ? 'directory' : this._nodes.get(rel)?.type;
  }

  /** The folder of a path: `''` for an entry of the root. */
  private _parentOf(rel: string): string {
    const slash = rel.lastIndexOf('/');
    return slash < 0 ? '' : rel.slice(0, slash);
  }

  private _entryOf(rel: string): LegacyFileEntry {
    const node = this._nodes.get(rel);
    return {
      name: rel.slice(rel.lastIndexOf('/') + 1),
      path: rel,
      type: node?.type ?? 'directory',
      size: node?.type === 'file' ? node.data.byteLength : 0,
      ...(node === undefined ? {} : { modifiedAt: node.modifiedAt }),
    };
  }

  /**
   * The path relative to the root, with empty and `.` parts left out; a `..` between backslashes
   * is refused as by the drivers.
   * @throws {LegacyRequestError} for an absolute path, a path with `..`, or the root where an
   * item is needed.
   */
  private _relative(path: string, op: string, canBeRoot: boolean): string {
    const parts = path.split('/').filter((p) => p !== '' && p !== '.');
    if (
      path.startsWith('/') ||
      path.split(/[\\/]/).includes('..') ||
      (!canBeRoot && parts.length === 0)
    ) {
      throw new LegacyRequestError({
        connection: this._connection,
        driver: this._driver,
        op,
        path,
      });
    }
    return parts.join('/');
  }
}
