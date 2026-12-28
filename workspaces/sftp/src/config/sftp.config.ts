import { Config, Field, Sealed } from '@leyyo/core';
import { LegacySshCommonConfig, type LegacySshOptions } from '@leyyo/legacy-ssh';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `LegacySftpConfig`, its token in `.configure(...)`. */
export const LEGACY_SFTP_CONFIG = FQN.of('LegacySftpConfig');

/**
 * The options of an SFTP connection: those of SSH and the folder its paths are relative to. The
 * other options of ssh2's `ConnectConfig` go to `.native(...)`.
 */
export interface LegacySftpOptions extends LegacySshOptions {
  /**
   * The folder on the server every path is relative to (`/data/exchange`, `inbox`); the login
   * folder when missing. It must exist and be a folder; the driver never creates it.
   */
  readonly root?: string | undefined;
  /**
   * How long a stream of `readStream` may go unread (no data taken by its reader) before it is
   * destroyed with `LegacyTimeoutError` and the remote file handle it holds is closed; 60 seconds
   * when missing, `0` for no limit.
   */
  readonly downloadIdleTimeoutMs?: number | undefined;
}

/**
 * The config of an SFTP connection, `LEGACY_SFTP_*`, read only when a connection uses it
 * (`.configure(LEGACY_SFTP_CONFIG)`): the fields of SSH and `LEGACY_SFTP_ROOT`. SFTP is its own
 * server, so its config is its own, with no fallback to `LEGACY_SSH_*` (`dsr.5.7`).
 */
@Config(LEGACY_SFTP_CONFIG, { prefix: 'LEGACY_SFTP', onDemand: true })
export class LegacySftpConfig extends LegacySshCommonConfig implements LegacySftpOptions {
  /** The folder every path is relative to; the login folder when missing. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  root: string | undefined;
  /** `LEGACY_SFTP_DOWNLOAD_IDLE_TIMEOUT_MS`: how long a `readStream` may go unread; 60 s when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  downloadIdleTimeoutMs: number | undefined;
}
