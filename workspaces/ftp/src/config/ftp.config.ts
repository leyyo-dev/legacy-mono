import {
  Config,
  Field,
  Sealed,
  Secret,
  TransportInsecureConfig,
  type TransportInsecure,
} from '@leyyo/core';
import type { LegacyOptions } from '@leyyo/legacy';
import type { LegacyFtpSecurity } from '../legacy-ftp-security.ts';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `LegacyFtpConfig`, its token in `.configure(...)`. */
export const LEGACY_FTP_CONFIG = FQN.of('LegacyFtpConfig');

/**
 * The options of an FTP connection. Transfers are always passive (basic-ftp has no active mode).
 * The TLS objects (a CA, `rejectUnauthorized`) go to `.native(...)`.
 */
export interface LegacyFtpOptions extends LegacyOptions {
  /** The server's host name or address. */
  readonly host: string;
  /** The control port; `21`, or `990` with `security: 'implicit'`, when missing. */
  readonly port?: number | undefined;
  /** The user; `anonymous` when missing. */
  readonly user?: string | undefined;
  /** The password of the user; basic-ftp's `guest` when missing. */
  readonly password?: string | undefined;
  /**
   * `none` (plain FTP), `explicit` FTPS (`AUTH TLS`, required: a server that cannot upgrade fails
   * the open) or `implicit` FTPS. When missing: `explicit` off loopback, `none` on loopback
   * (`localhost`, `127.0.0.1`, `::1`). Off loopback `none` opens only with `insecure`.
   * @see RFC 4217
   */
  readonly security?: LegacyFtpSecurity | undefined;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback the
   * connection needs FTPS with the server's certificate verified unless it has
   * `insecure: { reason }`, which lets `security: 'none'` or `rejectUnauthorized: false` through.
   * The reason is required in `staging` and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
  /**
   * The folder every path is relative to, absolute (`/data/in`) or relative to the login folder
   * (`in`); the login folder when missing. It must exist: the driver never creates it.
   */
  readonly root?: string | undefined;
  /**
   * How long a stream of `readStream` may go unread (no data taken by its reader) before it is
   * destroyed with `LegacyTimeoutError`, which frees the connection for the next operation; 60
   * seconds when missing, `0` for no limit.
   */
  readonly downloadIdleTimeoutMs?: number | undefined;
}

/**
 * The config of an FTP connection, `LEGACY_FTP_*`, read only when a connection uses it
 * (`.configure(LEGACY_FTP_CONFIG)`). basic-ftp reads no environment variable, so there are no
 * aliases.
 */
@Config(LEGACY_FTP_CONFIG, { prefix: 'LEGACY_FTP', onDemand: true })
export class LegacyFtpConfig implements LegacyFtpOptions {
  /** `LEGACY_FTP_HOST`: the server's host name or address. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  host!: string;
  /** `LEGACY_FTP_PORT`: the control port; `21` (`990` for implicit FTPS) when missing. */
  @Field('leyyo.core.Integer | undefined')
  @Sealed()
  port: number | undefined;
  /** `LEGACY_FTP_USER`: the user; `anonymous` when missing. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  user: string | undefined;
  /** `LEGACY_FTP_PASSWORD`: the password of the user. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  password: string | undefined;
  /**
   * `LEGACY_FTP_SECURITY`: `none`, `explicit` or `implicit`; `explicit` off loopback and `none` on
   * loopback when missing.
   */
  @Field('leyyo.legacy.ftp.LegacyFtpSecurity | undefined')
  @Sealed()
  security: LegacyFtpSecurity | undefined;
  /** `LEGACY_FTP_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
  /** `LEGACY_FTP_ROOT`: the folder every path is relative to; the login folder when missing. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  root: string | undefined;
  /** `LEGACY_FTP_CONNECT_TIMEOUT_MS`: how long connecting and logging in may take. */
  @Field('leyyo.core.Integer | undefined')
  connectTimeoutMs: number | undefined;
  /** `LEGACY_FTP_TIMEOUT_MS`: how long the server may stay silent in an operation; 30 s when missing. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /** `LEGACY_FTP_DOWNLOAD_IDLE_TIMEOUT_MS`: how long a `readStream` may go unread; 60 s when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  downloadIdleTimeoutMs: number | undefined;
  /**
   * `LEGACY_FTP_EAGER`: whether the connection opens at start; off when missing, so it opens on its first
   * operation. `LEGACY_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
}
