import type { Readable } from 'node:stream';
import type { LegacyFileType } from './legacy-file-type.ts';

/**
 * An entry of a remote folder, the same for every file transfer driver (SFTP, FTP). Paths
 * are POSIX paths relative to the driver's `root` (`reports/2026/a.csv`), never with `..`.
 */
export interface LegacyFileEntry {
  /** The name of the entry, without its folder. */
  readonly name: string;
  /** Its path, relative to the root of the connection. */
  readonly path: string;
  /** What it is. */
  readonly type: LegacyFileType;
  /** The size in bytes; 0 for a folder. */
  readonly size: number;
  /** When it last changed, when the server tells it. */
  readonly modifiedAt?: Date | undefined;
}

/** What a file transfer driver writes: text (UTF-8), bytes or a Node.js stream. */
export type LegacyFileBody = string | Uint8Array | Readable;

/** How a file transfer driver writes a file. */
export interface LegacyWriteOptions {
  /**
   * Whether an existing file is replaced; `true` by default. With `false` an existing file is a
   * `LegacyConflictError`.
   */
  readonly canOverwrite?: boolean;
}

/**
 * The calls every file transfer driver has, so code can move between SFTP and FTP. Every path is
 * a POSIX path relative to the driver's `root`; an absolute path (a leading `/`), a path with `..`
 * (between slashes or backslashes, which a Windows server takes as separators too) or the root
 * where an item is needed is refused with `LegacyRequestError` by every driver.
 */
export interface LegacyFiles {
  /** The entries of a folder (`''` for the root), in name order. */
  list(path?: string): Promise<LegacyFileEntry[]>;
  /** The entry of a path, or `undefined` when it does not exist. */
  stat(path: string): Promise<LegacyFileEntry | undefined>;
  /** Whether a path exists. */
  exists(path: string): Promise<boolean>;
  /** The content of a file. */
  read(path: string): Promise<Uint8Array>;
  /** The content of a file as a stream. */
  readStream(path: string): Promise<Readable>;
  /** Writes a file, into a temporary name first and renamed into place where the server can. */
  write(path: string, body: LegacyFileBody, options?: LegacyWriteOptions): Promise<void>;
  /** Renames a file or a folder. */
  rename(from: string, to: string): Promise<void>;
  /** Removes a file; nothing for a missing one. */
  remove(path: string): Promise<void>;
  /** Creates a folder with its missing parents; nothing for an existing one. */
  mkdir(path: string): Promise<void>;
  /** Removes an empty folder; nothing for a missing one. */
  rmdir(path: string): Promise<void>;
}
