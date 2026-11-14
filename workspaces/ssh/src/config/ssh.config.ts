import { Config, Field, Sealed, Secret } from '@leyyo/core';
import type { LegacyOptions } from '@leyyo/legacy';

/** The FQN of `LegacySshConfig`, its token in `.configure(...)`. */
export const LEGACY_SSH_CONFIG = 'leyyo.legacy.ssh.LegacySshConfig';

/**
 * The options of an SSH connection. The other options of ssh2's `ConnectConfig` (algorithms,
 * keepalive, an agent, a socket of its own) go to `.native(...)`.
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
   * `false` by default. Only for a developer machine or the development environment (`IS_LOCAL`
   * or `DEPLOY_ENV` `development`); anywhere else the connection does not open. Without the host
   * check anyone on the network path can pose as the server.
   */
  readonly isHostKeyUnchecked?: boolean | undefined;
}

/**
 * The fields of an SSH driver's config: `<PREFIX>_HOST`, `_PORT`, `_USER`, `_PASSWORD`,
 * `_PRIVATE_KEY`, `_PASSPHRASE`, `_HOST_FINGERPRINT`, `_IS_HOST_KEY_UNCHECKED`,
 * `_CONNECT_TIMEOUT_MS` and `_TIMEOUT_MS`. The config of every driver over SSH extends it under its
 * own `@Config` (`dsr.5.7`). ssh2 reads no environment variable, so there are no aliases.
 */
export class LegacySshCommonConfig implements LegacySshOptions {
  /** The server: a host name or an IP address. */
  @Field('text') @Sealed() host!: string;
  /** The port of the server. */
  @Field('integer') @Sealed() port = 22;
  /** The user to log in as. */
  @Field('text') @Sealed() user!: string;
  /** The password of the user. */
  @Field('text | undefined') @Secret() @Sealed() password: string | undefined;
  /** The private key of the user, its text. */
  @Field('text | undefined') @Secret() @Sealed() privateKey: string | undefined;
  /** The passphrase of an encrypted private key. */
  @Field('text | undefined') @Secret() @Sealed() passphrase: string | undefined;
  /** The SHA-256 fingerprint of the server's host key (`SHA256:...`); required. */
  @Field('text | undefined') @Sealed() hostFingerprint: string | undefined;
  /** Whether any host key is taken without `hostFingerprint`; only on a developer machine. */
  @Field('boolean | undefined') @Sealed() isHostKeyUnchecked: boolean | undefined;
  /** How long connecting may take; ssh2's default (20 seconds) when missing. */
  @Field('integer | undefined') connectTimeoutMs: number | undefined;
  /** How long one operation may take; no limit when missing. */
  @Field('integer | undefined') timeoutMs: number | undefined;
}

/**
 * The config of an SSH connection, `LEGACY_SSH_*`, read only when a connection uses it
 * (`.configure(LEGACY_SSH_CONFIG)`).
 */
@Config(LEGACY_SSH_CONFIG, { prefix: 'LEGACY_SSH', onDemand: true })
export class LegacySshConfig extends LegacySshCommonConfig {}
