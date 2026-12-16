import { finished, pipeline, Transform, type Readable } from 'node:stream';
import { LegacyTimeoutError } from './legacy-timeout.error.ts';
import type { LegacyOperation } from './metrics.ts';

/** How long a download may go unread when the options give no `downloadIdleTimeoutMs`. */
export const LEGACY_DOWNLOAD_IDLE_TIMEOUT_MS = 60 * 1000;

/** What `legacyDownloadGuard.wrap` needs to know about a download. */
export interface LegacyDownloadGuardOptions {
  /** The name of the connection, for the timeout error. */
  readonly connection: string;
  /** The technology of the driver (`this.tech`), for the timeout error. */
  readonly driver: string;
  /** The operation that gave out the stream (`download`, `read-stream`). */
  readonly op: LegacyOperation;
  /**
   * How long the stream may go unread (no data taken by its reader); `0` for no limit,
   * `LEGACY_DOWNLOAD_IDLE_TIMEOUT_MS` when missing.
   */
  readonly idleTimeoutMs?: number | undefined;
  /**
   * Runs once, when the library's stream is done (read to its end, failed or destroyed) or the
   * caller's is: the place to give back what the download holds (a mailbox lock).
   */
  readonly release?: (() => void) | undefined;
}

/** Guards the streams a legacy connection gives out to its callers. */
export interface LegacyDownloadGuard {
  /**
   * The stream of a download as the caller gets it. It has an `'error'` listener from the start,
   * so a failure before anyone reads never ends the process; the error stays on the stream and
   * the reader's iteration or pipeline rethrows it. A stream nobody reads for `idleTimeoutMs` is
   * destroyed with `LegacyTimeoutError`, which destroys the library's stream too, so its file
   * handle, connection or lock is given back.
   */
  wrap(content: Readable, options: LegacyDownloadGuardOptions): Readable;
}

class LegacyDownloadGuardImpl implements LegacyDownloadGuard {
  wrap(content: Readable, options: LegacyDownloadGuardOptions): Readable {
    const { connection, driver, op, release } = options;
    const idleTimeoutMs = options.idleTimeoutMs ?? LEGACY_DOWNLOAD_IDLE_TIMEOUT_MS;
    let isReleased = false;
    const done = (): void => {
      if (!isReleased) {
        isReleased = true;
        release?.();
      }
    };
    let timer: NodeJS.Timeout | undefined;
    // Data passes through it only as fast as the reader takes it, so a stream nobody reads
    // stands still once its buffers are full.
    const out = new Transform({
      transform(chunk: Buffer, _encoding, callback): void {
        timer?.refresh();
        callback(null, chunk);
      },
    });
    // The error stays on the stream for its reader; the listener only keeps an error that comes
    // before anyone listens from ending the process.
    out.on('error', () => undefined);
    if (idleTimeoutMs > 0) {
      timer = setTimeout(() => {
        out.destroy(new LegacyTimeoutError({ connection, driver, op, idleTimeoutMs }));
      }, idleTimeoutMs);
    }
    finished(content, done);
    // The pipeline destroys the other side when one fails or is destroyed.
    pipeline(content, out, () => {
      clearTimeout(timer);
      done();
    });
    return out;
  }
}

/** The guard of the streams the legacy connections give out. */
export const legacyDownloadGuard: LegacyDownloadGuard = new LegacyDownloadGuardImpl();
