import { Config, Field, Sealed } from '@leyyo/core';
import { LegacySshCommonConfig, type LegacySshOptions } from '@leyyo/legacy-ssh';

/** The FQN of `LegacySftpConfig`, its token in `.configure(...)`. */
export const LEGACY_SFTP_CONFIG = 'leyyo.legacy.sftp.LegacySftpConfig';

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
}

/**
 * The config of an SFTP connection, `LEGACY_SFTP_*`, read only when a connection uses it
 * (`.configure(LEGACY_SFTP_CONFIG)`): the fields of SSH and `LEGACY_SFTP_ROOT`. SFTP is its own
 * server, so its config is its own, with no fallback to `LEGACY_SSH_*` (`dsr.5.7`).
 */
@Config(LEGACY_SFTP_CONFIG, { prefix: 'LEGACY_SFTP', onDemand: true })
export class LegacySftpConfig extends LegacySshCommonConfig implements LegacySftpOptions {
  /** The folder every path is relative to; the login folder when missing. */
  @Field('text | undefined') @Sealed() root: string | undefined;
}
