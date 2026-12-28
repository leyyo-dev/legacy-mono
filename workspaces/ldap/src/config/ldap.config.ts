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

/** The FQN of `LegacyLdapConfig`, its token in `.configure(...)`. */
export const LEGACY_LDAP_CONFIG = FQN.of('LegacyLdapConfig');

/**
 * The options of an LDAP connection. The other options of ldapts' `ClientOptions` (`tlsOptions`
 * with a CA or `rejectUnauthorized`, `strictDN`, a connection of its own) go to `.native(...)`.
 */
export interface LegacyLdapOptions extends LegacyOptions {
  /** The server: `ldap://host:389` or `ldaps://host:636`. */
  readonly url: string;
  /**
   * The DN the connection binds as, the service account
   * (`uid=svc,ou=people,dc=example,dc=com`); anonymous when missing.
   */
  readonly bindDn?: string | undefined;
  /** The password of `bindDn`. */
  readonly password?: string | undefined;
  /** Where searches start when they name no base: `dc=example,dc=com`. */
  readonly baseDn?: string | undefined;
  /**
   * Whether an `ldap://` connection is upgraded with StartTLS before it binds; a server that cannot
   * upgrade fails the open. When missing: `true` off loopback, `false` on loopback (`localhost`,
   * `127.0.0.1`, `::1`). Off loopback `ldap://` with `startTls: false` opens only with `insecure`.
   * @see RFC 4513
   */
  readonly startTls?: boolean | undefined;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback the
   * connection needs `ldaps://` or StartTLS with the server's certificate verified unless it has
   * `insecure: { reason }`, which lets a plain `ldap://` or `rejectUnauthorized: false` through.
   * The reason is required in `staging` and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
}

/**
 * The config of an LDAP connection, `LEGACY_LDAP_*`, read only when a connection uses it
 * (`.configure(LEGACY_LDAP_CONFIG)`). ldapts reads no environment variable, so there are no
 * aliases.
 */
@Config(LEGACY_LDAP_CONFIG, { prefix: 'LEGACY_LDAP', onDemand: true })
export class LegacyLdapConfig implements LegacyLdapOptions {
  /** `LEGACY_LDAP_URL`: the server, `ldap://` or `ldaps://`. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  url!: string;
  /** `LEGACY_LDAP_BIND_DN`: the DN of the service account; anonymous when missing. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  bindDn: string | undefined;
  /** `LEGACY_LDAP_PASSWORD`: the password of the service account. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  password: string | undefined;
  /** `LEGACY_LDAP_BASE_DN`: where searches start when they name no base. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  baseDn: string | undefined;
  /**
   * `LEGACY_LDAP_START_TLS`: whether an `ldap://` connection is upgraded with StartTLS; `true` off
   * loopback and `false` on loopback when missing.
   */
  @Field('boolean | undefined')
  @Sealed()
  startTls: boolean | undefined;
  /** `LEGACY_LDAP_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
  /** `LEGACY_LDAP_CONNECT_TIMEOUT_MS`: how long connecting may take; 10 s when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  connectTimeoutMs: number | undefined;
  /** `LEGACY_LDAP_TIMEOUT_MS`: how long one operation may take; 30 s when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `LEGACY_LDAP_EAGER`: whether the connection opens at start; off when missing, so it opens on its first
   * operation. `LEGACY_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
}
