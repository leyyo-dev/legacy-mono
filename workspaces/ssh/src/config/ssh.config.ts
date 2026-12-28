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

/** The FQN of `LegacySshConfig`, its token in `.configure(...)`. */
export const LEGACY_SSH_CONFIG = FQN.of('LegacySshConfig');

/**
 * The options of an SSH connection. The other options of ssh2's `ConnectConfig` (algorithms, an
 * agent, a socket of its own) go to `.native(...)`.
 *
 * The defaults only stop waiting forever on a server that went silent; they never cut normal work
 * short: connecting 20 seconds (ssh2's), one operation 5 minutes, a keepalive every 15 seconds,
 * given up after 3 unanswered ones. `0` turns a limit off.
 */
export interface LegacySshOptions extends LegacyOptions {
  /** The server: a host name or an IP address. */
  readonly host: string;
  /** The port of the server; `22` when missing. */
  readonly port?: number | undefined;
  /** The user to log in as. */
  readonly user: string;
  /** The password of the user; with `privateKey` too, the key is tried first. */
  readonly password?: string | undefined;
  /** The private key of the user, its text (`-----BEGIN OPENSSH PRIVATE KEY-----...`). */
  readonly privateKey?: string | undefined;
  /** The passphrase of an encrypted `privateKey`. */
  readonly passphrase?: string | undefined;
  /**
   * The SHA-256 fingerprint of the server's host key, as `ssh-keygen -l` prints it
   * (`SHA256:...`). A server with another key is refused. It is required: without it the
   * connection does not open, unless `isHostKeyUnchecked` is set.
   */
  readonly hostFingerprint?: string | undefined;
  /**
   * Whether any host key is taken when `hostFingerprint` is missing, with a warning logged once;
   * `false` by default. Without the host check anyone on the network path can pose as the server,
   * so the connection is reported to the transport policy of `@leyyo/core` as `unverified`: it
   * opens to a loopback server (`localhost`, `127.0.0.1`, `::1`), to a host of the trusted network
   * (`TRANSPORT_TRUSTED_HOSTS`), or with `insecure: { reason }`; anywhere else it does not open
   * (`leyyo.core.transport.refused`), whatever the environment.
   */
  readonly isHostKeyUnchecked?: boolean | undefined;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback a
   * connection without `hostFingerprint` (`isHostKeyUnchecked`) opens only with
   * `insecure: { reason }`. The reason is required in `staging` and `production`; the exception is
   * warned about once and listed in the health output (`transport-exceptions`).
   */
  readonly insecure?: TransportInsecure | undefined;
  /**
   * How long connecting may take, the handshake and the login included; 20 seconds (ssh2's
   * `readyTimeout`) when missing, `0` for no limit.
   */
  readonly connectTimeoutMs?: number | undefined;
  /**
   * How long one operation may take (a command of `exec`, a file operation or a transfer of SFTP,
   * the health check); 5 minutes when missing, `0` for no limit. The operation fails with
   * `LegacyTimeoutError` and the connection stays up.
   */
  readonly timeoutMs?: number | undefined;
  /**
   * How often a keepalive asks the server whether it is still there while the connection is open;
   * 15 seconds when missing, `0` turns keepalive off. After `keepaliveCountMax` unanswered ones the
   * connection is dropped, its operations fail with `LegacyUnavailableError` and the next one
   * connects again. Wins over `keepaliveInterval` of `.native(...)`.
   */
  readonly keepaliveIntervalMs?: number | undefined;
  /**
   * How many keepalives in a row may stay unanswered before the connection is dropped; 3 when
   * missing. Wins over `keepaliveCountMax` of `.native(...)`.
   */
  readonly keepaliveCountMax?: number | undefined;
}

/**
 * The fields of an SSH driver's config: `<PREFIX>_HOST`, `_PORT`, `_USER`, `_PASSWORD`,
 * `_PRIVATE_KEY`, `_PASSPHRASE`, `_HOST_FINGERPRINT`, `_IS_HOST_KEY_UNCHECKED`, `_INSECURE_REASON`,
 * `_CONNECT_TIMEOUT_MS`, `_TIMEOUT_MS`, `_KEEPALIVE_INTERVAL_MS`, `_KEEPALIVE_COUNT_MAX` and `_EAGER`. The config of every driver over SSH extends it under its
 * own `@Config` (`dsr.5.7`). ssh2 reads no environment variable, so there are no aliases.
 */
export class LegacySshCommonConfig implements LegacySshOptions {
  /** The server: a host name or an IP address. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  host!: string;
  /** The port of the server. */
  @Field('leyyo.core.Integer')
  @Sealed()
  port = 22;
  /** The user to log in as. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  user!: string;
  /** The password of the user. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  password: string | undefined;
  /** The private key of the user, its text. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  privateKey: string | undefined;
  /** The passphrase of an encrypted private key. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  passphrase: string | undefined;
  /** The SHA-256 fingerprint of the server's host key (`SHA256:...`); required. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  hostFingerprint: string | undefined;
  /**
   * Whether any host key is taken without `hostFingerprint`; on loopback, the trusted network or
   * with `_INSECURE_REASON` only.
   */
  @Field('boolean | undefined')
  @Sealed()
  isHostKeyUnchecked: boolean | undefined;
  /** `_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
  /** How long connecting may take; 20 seconds (ssh2's) when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  connectTimeoutMs: number | undefined;
  /** How long one operation may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /** How often a keepalive is sent; 15 seconds when missing, `0` turns keepalive off. */
  @Field('leyyo.core.Integer | undefined')
  keepaliveIntervalMs: number | undefined;
  /** How many unanswered keepalives drop the connection; 3 when missing. */
  @Field('leyyo.core.Integer | undefined')
  keepaliveCountMax: number | undefined;
  /**
   * ``_EAGER` (`LEGACY_SSH_EAGER`, `LEGACY_SFTP_EAGER`)`: whether the connection opens at start; off when missing, so it opens on its first
   * operation. `LEGACY_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
}

/**
 * The config of an SSH connection, `LEGACY_SSH_*`, read only when a connection uses it
 * (`.configure(LEGACY_SSH_CONFIG)`).
 */
@Config(LEGACY_SSH_CONFIG, { prefix: 'LEGACY_SSH', onDemand: true })
export class LegacySshConfig extends LegacySshCommonConfig {}
