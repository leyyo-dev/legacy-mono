import {
  Config,
  Field,
  Sealed,
  Secret,
  TransportInsecureConfig,
  type TransportInsecure,
} from '@leyyo/core';
import type { LegacyOptions } from '@leyyo/legacy';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `LegacyImapConfig`, its token in `.configure(...)`. */
export const LEGACY_IMAP_CONFIG = FQN.of('LegacyImapConfig');

/**
 * The options of an IMAP connection. The other options of imapflow (`tls`, `doSTARTTLS`, a
 * `logger`, `proxy`, IDLE and the limits of a response) go to `.native(...)`.
 */
export interface LegacyImapOptions extends LegacyOptions {
  /** The server: a host name or an IP address. */
  readonly host: string;
  /** The port of the server; `993` with `secure`, `143` without it, when missing. */
  readonly port?: number | undefined;
  /**
   * Whether the connection is TLS from the start (IMAPS, the default). With `false` the
   * connection must upgrade with STARTTLS before it logs in, unless `.native({ doSTARTTLS: false })`
   * allows a cleartext one: on loopback (a local test server) or with `insecure` only.
   */
  readonly secure?: boolean | undefined;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback the
   * connection needs TLS (IMAPS or a required STARTTLS) with the server's certificate verified
   * unless it has `insecure: { reason }`, which lets `.native({ doSTARTTLS: false })` or
   * `.native({ tls: { rejectUnauthorized: false } })` through. The reason is required in `staging`
   * and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
  /** The user to log in as, often the address of the mailbox. */
  readonly user: string;
  /** The password of the user. */
  readonly password?: string | undefined;
  /** An OAuth2 access token (XOAUTH2) instead of the password; it wins over `password`. */
  readonly accessToken?: string | undefined;
  /**
   * How long an operation waits for the mailbox lock of the connection, which another operation
   * holds (imapflow runs one mailbox at a time); 30 seconds when missing, `0` for no limit. The
   * operation fails with `LegacyTimeoutError` and the connection stays up.
   */
  readonly lockTimeoutMs?: number | undefined;
  /**
   * How long a stream of `download` may go unread (no data taken by its reader) before it is
   * destroyed with `LegacyTimeoutError` and the mailbox lock it holds is released; 60 seconds when
   * missing, `0` for no limit.
   */
  readonly downloadIdleTimeoutMs?: number | undefined;
}

/**
 * The config of an IMAP connection, `LEGACY_IMAP_*`, read only when a connection uses it
 * (`.configure(LEGACY_IMAP_CONFIG)`). imapflow reads no environment variable, so there are no
 * aliases.
 */
@Config(LEGACY_IMAP_CONFIG, { prefix: 'LEGACY_IMAP', onDemand: true })
export class LegacyImapConfig implements LegacyImapOptions {
  /** `LEGACY_IMAP_HOST`: the server. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  host!: string;
  /** `LEGACY_IMAP_PORT`: the port; `993` with `secure`, `143` without it, when missing. */
  @Field('leyyo.core.Integer | undefined')
  @Sealed()
  port: number | undefined;
  /** `LEGACY_IMAP_SECURE`: whether the connection is TLS from the start; `true` when missing. */
  @Field('boolean | undefined')
  @Sealed()
  secure: boolean | undefined;
  /** `LEGACY_IMAP_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
  /** `LEGACY_IMAP_USER`: the user to log in as. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  user!: string;
  /** `LEGACY_IMAP_PASSWORD`: the password of the user. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  password: string | undefined;
  /** `LEGACY_IMAP_ACCESS_TOKEN`: an OAuth2 access token instead of the password. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  accessToken: string | undefined;
  /** `LEGACY_IMAP_CONNECT_TIMEOUT_MS`: how long connecting may take; 90 seconds (imapflow's) when missing. */
  @Field('leyyo.core.Integer | undefined')
  connectTimeoutMs: number | undefined;
  /**
   * `LEGACY_IMAP_TIMEOUT_MS`: how long the server may stay silent before the connection is given
   * up; 5 minutes (imapflow's) when missing.
   */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /** `LEGACY_IMAP_LOCK_TIMEOUT_MS`: how long the mailbox lock is waited for; 30 s when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  lockTimeoutMs: number | undefined;
  /** `LEGACY_IMAP_DOWNLOAD_IDLE_TIMEOUT_MS`: how long a download may go unread; 60 s when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  downloadIdleTimeoutMs: number | undefined;
  /**
   * `LEGACY_IMAP_EAGER`: whether the connection opens at start; off when missing, so it opens on its first
   * operation. `LEGACY_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
}
