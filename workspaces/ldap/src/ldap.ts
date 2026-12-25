import { connect, type TLSSocket } from 'node:tls';
import { DeveloperError, transportPolicy, type HookSet, type TransportTls } from '@leyyo/core';
import {
  LegacyAuthenticationError,
  LegacyBase,
  LegacyConflictError,
  LegacyNotFoundError,
  LegacyQuotaError,
  LegacyRequestError,
  LegacySetup,
  LegacySystemError,
  LegacyTimeoutError,
  LegacyUnavailableError,
  type LegacyErrorClass,
  type LegacySettings,
  type LegacyHook,
} from '@leyyo/legacy';
import type { Change, Client, ClientOptions, Entry, Filter } from 'ldapts';
import { LegacyLdapConfig, type LegacyLdapOptions } from './config/ldap.config.ts';
import { ldaptsLibrary } from './library.ts';
import type { LegacyLdapScope } from './legacy-ldap-scope.ts';

/** The keys of ldapts' `ClientOptions` that the options of the connection set. */
const OWN_KEYS = ['url', 'timeout', 'connectTimeout', 'autoRebind'] as const;

/** How long one operation may take when the options give no `timeoutMs`: 30 seconds. */
const TIMEOUT_MS = 30 * 1000;

/** How long connecting may take when the options give no `connectTimeoutMs`: 10 seconds. */
const CONNECT_TIMEOUT_MS = 10 * 1000;

/**
 * The library's own options of `.native(...)`: ldapts' `ClientOptions` (`tlsOptions` with a CA or
 * `rejectUnauthorized`, `strictDN`, `createConnection`). The server and the timeouts are the
 * options'; the driver binds again after a drop itself, so `autoRebind` is not taken.
 */
export type LegacyLdapNative = Omit<ClientOptions, (typeof OWN_KEYS)[number]>;

/**
 * The setup of `LegacyLdap`: `.configure(...)`, `.native(...)` with ldapts' client options,
 * `.attach()`.
 */
export class LegacyLdapSetup extends LegacySetup<
  LegacyLdap,
  LegacyLdapOptions,
  LegacyLdapOptions,
  LegacyLdapNative
> {}

/**
 * The filter of a search: a filter text, or a filter object of ldapts (`EqualityFilter`,
 * `AndFilter`, ...). Never put a value of a user into a filter text by hand; build the text with
 * ldapts' `escapeFilter` tag (`` ldapts.escapeFilter`(uid=${name})` ``), which escapes every
 * value, or use the filter objects, which need no escaping.
 */
export type LegacyLdapFilter = string | Filter;

/** How `search` and `findOne` search. */
export interface LegacyLdapSearchOptions {
  /** The DN the search starts at; the `baseDn` of the options when missing. */
  readonly base?: string | undefined;
  /** `base`, `one` or `sub` (the default). */
  readonly scope?: LegacyLdapScope | undefined;
  /** The attributes to return; all user attributes when missing. */
  readonly attributes?: readonly string[] | undefined;
  /**
   * How many entries to return at most; the server's limit when missing. With a limit, a search
   * that finds more returns the first ones, not an error; the driver cuts the list also when the
   * server ignores the limit.
   */
  readonly sizeLimit?: number | undefined;
  /**
   * Whether the server returns the entries in pages (the paged results control), needed for more
   * entries than the server's own size limit (1000 in Active Directory): `true` for pages of 100,
   * or the size of a page. The result is still one list.
   */
  readonly paged?: boolean | { readonly pageSize: number } | undefined;
}

/** The attributes of a new entry, by name: one value or several. */
export type LegacyLdapAttributes = Readonly<Record<string, string | readonly string[]>>;

/** An entry of the directory: its `dn` and its attributes, as ldapts gives them. */
export type LegacyLdapEntry = Entry;

/** The URL of an LDAP server. */
const URL_PATTERN = /^ldaps?:\/\/[^/]+\/?$/i;

/**
 * The LDAP result codes, by the error class of the package (RFC 4511, appendix A).
 * @see RFC 4511 appendix A
 */
const RESULT_CODES: Readonly<Record<number, LegacyErrorClass>> = {
  2: LegacyRequestError, // protocolError
  3: LegacyTimeoutError, // timeLimitExceeded
  4: LegacyQuotaError, // sizeLimitExceeded
  7: LegacyRequestError, // authMethodNotSupported
  8: LegacyAuthenticationError, // strongerAuthRequired
  11: LegacyQuotaError, // adminLimitExceeded
  12: LegacyRequestError, // unavailableCriticalExtension
  13: LegacyAuthenticationError, // confidentialityRequired
  16: LegacyNotFoundError, // noSuchAttribute
  17: LegacyRequestError, // undefinedAttributeType
  18: LegacyRequestError, // inappropriateMatching
  19: LegacyRequestError, // constraintViolation
  20: LegacyConflictError, // attributeOrValueExists
  21: LegacyRequestError, // invalidAttributeSyntax
  32: LegacyNotFoundError, // noSuchObject
  34: LegacyRequestError, // invalidDNSyntax
  48: LegacyAuthenticationError, // inappropriateAuthentication
  49: LegacyAuthenticationError, // invalidCredentials
  // No right to this entry or operation; the package has no class of its own for a permission
  // refused on one entry, so it is a problem of the setup (the bind DN's rights), like 49.
  50: LegacyAuthenticationError, // insufficientAccessRights
  // The server is too busy for the operation: throttling, a 429 (2026-11-15); the connection is up.
  51: LegacyQuotaError, // busy
  // The server is shutting down or a subsystem it needs is offline: it cannot serve the
  // connection, which is marked down until a probe succeeds.
  52: LegacyUnavailableError, // unavailable
  // The server will not do it by its own policy: not the caller's input, not over by retrying (500).
  53: LegacySystemError, // unwillingToPerform
  64: LegacyRequestError, // namingViolation
  65: LegacyRequestError, // objectClassViolation
  66: LegacyConflictError, // notAllowedOnNonLeaf
  67: LegacyRequestError, // notAllowedOnRDN
  68: LegacyConflictError, // entryAlreadyExists
  69: LegacyRequestError, // objectClassModsProhibited
  87: LegacyRequestError, // filterError (ldapts: 0x57)
};

/** The messages of ldapts' plain errors for a lost or slow connection. */
const NET_MESSAGE =
  /^(Connection timeout|Socket error|Connection closed|Socket connection not established)/;

/** The message of ldapts for one request over its `timeout`: that request fails, not the connection. */
const OPERATION_TIMEOUT = /^\w+: Operation timed out/;

/** The messages of ldapts' plain errors for a filter text it cannot parse. */
const FILTER_MESSAGE =
  /^(Filter cannot be empty|Unbalanced parens|Missing paren|Invalid (attribute name|expression|extensible filter|escaped hex|search filter|substring filter|ext_match)|Illegal unescaped|Wildcard missing|Missing :=)/;

/**
 * A directory over LDAP (OpenLDAP, Active Directory, 389 Directory Server, lldap) on ldapts:
 * `LegacyLdap.create().configure(LEGACY_LDAP_CONFIG).attach()` reads `LEGACY_LDAP_*`,
 * `.configure({ url, bindDn, password, baseDn })` takes the options.
 *
 * The connection binds as `bindDn`, the service account, when it opens, and binds again (after
 * StartTLS when `startTls` is set) on the first operation after the server dropped it.
 * `authenticate` checks the password of a user on a client of its own, so the service connection
 * keeps its bind.
 */
export class LegacyLdap extends LegacyBase<Client, LegacyLdapOptions> {
  private _rebinding: Promise<void> | undefined;

  /** The setup of an LDAP connection. */
  static create(name?: string): LegacyLdapSetup {
    return new LegacyLdapSetup(
      name,
      (settings, n, library, hooks) => new LegacyLdap(n, settings, library, hooks),
      LegacyLdapConfig,
    );
  }

  protected constructor(
    name: string,
    settings: LegacySettings<LegacyLdapOptions, LegacyLdapOptions>,
    library: LegacyLdapNative | undefined,
    hooks: HookSet<LegacyHook> | undefined,
  ) {
    super('ldap', name, settings, library, hooks);
  }

  /**
   * The entries that match `filter`, below `base` (the `baseDn` of the options when missing).
   * @throws {DeveloperError} `leyyo.legacy.ldap.missing-base` without a base.
   * @throws {LegacyRequestError} for a filter that is not valid, and the other error classes,
   * mapped from the library's error.
   */
  async search(
    filter: LegacyLdapFilter,
    options: LegacyLdapSearchOptions = {},
  ): Promise<LegacyLdapEntry[]> {
    const base = this._baseOf(options);
    return await this.run('search', async (native) => {
      const parsed = await this._parse(filter);
      await this._ready(native);
      const { searchEntries } = await native.search(base, {
        filter: parsed,
        scope: options.scope ?? 'sub',
        ...(options.attributes === undefined ? {} : { attributes: [...options.attributes] }),
        ...(options.sizeLimit === undefined ? {} : { sizeLimit: options.sizeLimit }),
        ...(options.paged === undefined ? {} : { paged: options.paged }),
      });
      // Not every server keeps the limit of the request (lldap does not).
      return options.sizeLimit === undefined
        ? searchEntries
        : searchEntries.slice(0, options.sizeLimit);
    });
  }

  /**
   * The first entry that matches `filter`; `undefined` when none does.
   * @throws {DeveloperError} `leyyo.legacy.ldap.missing-base` without a base.
   * @throws {LegacyRequestError} for a filter that is not valid, and the other error classes,
   * mapped from the library's error.
   */
  async findOne(
    filter: LegacyLdapFilter,
    options: Omit<LegacyLdapSearchOptions, 'sizeLimit' | 'paged'> = {},
  ): Promise<LegacyLdapEntry | undefined> {
    const base = this._baseOf(options);
    return await this.run('find-one', async (native) => {
      const parsed = await this._parse(filter);
      await this._ready(native);
      const { searchEntries } = await native.search(base, {
        filter: parsed,
        scope: options.scope ?? 'sub',
        sizeLimit: 1,
        ...(options.attributes === undefined ? {} : { attributes: [...options.attributes] }),
      });
      return searchEntries[0];
    });
  }

  /**
   * Whether `password` is the password of `dn`: binds as that user on a client of its own, which
   * it closes right after; the service connection is untouched. A wrong password, an unknown user
   * and an empty or missing password (an LDAP server may accept it as an anonymous bind) are
   * `false`.
   * @throws {LegacyUnavailableError} when the server cannot be reached, and the other error
   * classes, mapped from the library's error.
   */
  authenticate(dn: string, password: string): Promise<boolean> {
    return this.run('authenticate', async () => {
      // A password that is no text (a field missing in a body nobody checked) would go out as an
      // empty one: an anonymous bind, which some servers accept.
      if (!dn || typeof password !== 'string' || password === '') {
        return false;
      }
      const { InvalidCredentialsError } = await ldaptsLibrary.load();
      const client = await this._client();
      try {
        await this._secure(client);
        await client.bind(dn, password);
        return true;
      } catch (e) {
        if (e instanceof InvalidCredentialsError) {
          return false;
        }
        throw e;
      } finally {
        await client.unbind().catch(() => undefined);
      }
    });
  }

  /**
   * Adds the entry `dn` with its attributes (`objectClass` among them).
   * @throws {LegacyConflictError} when it exists, and the other error classes, mapped from the
   * library's error.
   */
  add(dn: string, attributes: LegacyLdapAttributes): Promise<void> {
    return this.run('add', async (native) => {
      await this._ready(native);
      const values: Record<string, string | string[]> = {};
      for (const [key, value] of Object.entries(attributes)) {
        values[key] = typeof value === 'string' ? value : [...value];
      }
      await native.add(dn, values);
    });
  }

  /**
   * Changes the attributes of the entry `dn`: ldapts' `Change` objects
   * (`new ldapts.Change({ operation: 'replace', modification: new ldapts.Attribute({ type, values }) })`),
   * applied in order and atomically.
   * @throws {LegacyNotFoundError} when the entry does not exist, and the other error classes,
   * mapped from the library's error.
   */
  modify(dn: string, changes: Change | readonly Change[]): Promise<void> {
    return this.run('modify', async (native) => {
      const library = await ldaptsLibrary.load();
      await this._ready(native);
      await native.modify(dn, changes instanceof library.Change ? changes : [...changes]);
    });
  }

  /**
   * Deletes the entry `dn`; an entry with children cannot be deleted.
   * @throws {LegacyNotFoundError} when it does not exist, {LegacyConflictError} when it has
   * children, and the other error classes, mapped from the library's error.
   */
  delete(dn: string): Promise<void> {
    return this.run('delete', async (native) => {
      await this._ready(native);
      await native.del(dn);
    });
  }

  /**
   * Whether the attribute `attribute` of the entry `dn` has the value `value`, as the server
   * compares it.
   * @throws {LegacyNotFoundError} when the entry or the attribute does not exist, and the other
   * error classes, mapped from the library's error.
   */
  compare(dn: string, attribute: string, value: string): Promise<boolean> {
    return this.run('compare', async (native) => {
      await this._ready(native);
      return native.compare(dn, attribute, value);
    });
  }

  /**
   * Creates the client, upgrades it with StartTLS when asked and binds as `bindDn`; the options
   * win over `.native(...)`.
   * @throws {DeveloperError} `leyyo.legacy.ldap.invalid-url`,
   * `leyyo.legacy.ldap.start-tls-on-ldaps`, `leyyo.legacy.ldap.missing-password`;
   * `leyyo.core.transport.refused` off loopback without `ldaps://` or StartTLS verified and
   * without an exception, `leyyo.core.transport.no-reason` for an exception without a reason in
   * `staging` or `production`.
   */
  protected async open(): Promise<Client> {
    const options = this.resolved();
    const { url, startTls } = options;
    if (!URL_PATTERN.test(url)) {
      throw new DeveloperError(
        'leyyo.legacy.ldap.invalid-url',
        'An LDAP URL is ldap://host:port or ldaps://host:port',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'The driver connects to one server, by an ldap:// or ldaps:// URL with a host and an optional port.',
          fix: 'Set url (LEGACY_LDAP_URL) to ldap://host:389 or ldaps://host:636.',
        },
      );
    }
    if (startTls === true && url.toLowerCase().startsWith('ldaps:')) {
      throw new DeveloperError(
        'leyyo.legacy.ldap.start-tls-on-ldaps',
        'StartTLS upgrades an ldap:// connection; an ldaps:// one is encrypted already',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'StartTLS on a connection that is already TLS fails on the server.',
          fix: 'Use ldap://host:389 with startTls: true, or ldaps://host:636 without startTls.',
        },
      );
    }
    if (options.bindDn && !options.password) {
      throw new DeveloperError(
        'leyyo.legacy.ldap.missing-password',
        'An LDAP connection with a bindDn needs its password',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'A bind with a DN and no password is an anonymous one (RFC 4513, 5.1.2): some servers accept it, and searches silently miss entries.',
          fix: 'Set password (LEGACY_LDAP_PASSWORD) next to bindDn, or leave bindDn (LEGACY_LDAP_BIND_DN) out for an anonymous connection.',
        },
      );
    }
    this._checkTransport(options);
    const library = (this.library ?? {}) as Partial<ClientOptions>;
    this.warnOwned(library, OWN_KEYS);
    const client = await this._client();
    try {
      await this._prepare(client);
    } catch (e) {
      await client.unbind().catch(() => undefined);
      throw e;
    }
    return client;
  }

  protected async shut(native: Client): Promise<void> {
    await native.unbind();
  }

  protected async check(native: Client): Promise<void> {
    await this._ready(native);
    // The root DSE: every server answers it, also to an anonymous client.
    await native.search('', { scope: 'base', filter: '(objectClass=*)', attributes: ['1.1'] });
  }

  protected errorClassOf(e: unknown): LegacyErrorClass | undefined {
    // An error of ldapts exists only once its open loaded it.
    const library = ldaptsLibrary.loaded;
    if (library !== undefined && e instanceof library.ResultCodeError) {
      return RESULT_CODES[e.code];
    }
    if (!(e instanceof Error)) {
      return undefined;
    }
    const code = (e as { code?: unknown }).code;
    if (this.isNetworkCode(code) || (typeof code === 'string' && code.startsWith('ERR_TLS_'))) {
      return LegacyUnavailableError;
    }
    if (NET_MESSAGE.test(e.message)) {
      return LegacyUnavailableError;
    }
    if (OPERATION_TIMEOUT.test(e.message)) {
      return LegacyTimeoutError;
    }
    return FILTER_MESSAGE.test(e.message) ? LegacyRequestError : undefined;
  }

  /**
   * A new client of ldapts from the options and `.native(...)`; not connected yet. The library
   * loads with the first open, so importing the driver loads nothing.
   */
  private async _client(): Promise<Client> {
    const { url, connectTimeoutMs, timeoutMs } = this.resolved();
    const { Client } = await ldaptsLibrary.load();
    const { tlsOptions, ...library } = (this.library ?? {}) as LegacyLdapNative;
    const secure = library.createSecureConnection ?? connect;
    const client: Client = new Client({
      ...library,
      // With them ldapts speaks TLS from the first byte, also on an `ldap://` URL; StartTLS gets
      // them from `_secure`.
      ...(this._isLdaps(url) && tlsOptions !== undefined ? { tlsOptions } : {}),
      createSecureConnection: ((...args: Parameters<typeof connect>) => {
        const socket = secure(...args);
        socket.once('close', () => {
          this._markClosed(client, socket);
        });
        this._limitHandshake(socket, args[0]);
        return socket;
      }) as typeof connect,
      url,
      // ldapts waits without a limit when they are missing; 0 keeps that.
      connectTimeout: connectTimeoutMs ?? CONNECT_TIMEOUT_MS,
      timeout: timeoutMs ?? TIMEOUT_MS,
    });
    return client;
  }

  /**
   * Tells the client that its TLS socket closed. ldapts (9.2) listens to the socket it opened, not
   * to the one StartTLS put in its place, so `isConnected` stayed `true` after a drop and the next
   * operation waited for its whole `timeoutMs` on a dead socket.
   */
  private _markClosed(client: Client, socket: TLSSocket): void {
    const state = client as unknown as { socket?: unknown; connected: boolean; bound: boolean };
    if (state.socket === socket) {
      state.connected = false;
      state.bound = false;
    }
  }

  /**
   * Ends a StartTLS handshake the server does not finish within `connectTimeoutMs`: ldapts (9.2)
   * waits for it without a limit, and its `connectTimeout` is over once the TCP connection is up.
   */
  private _limitHandshake(socket: TLSSocket, options: unknown): void {
    const { socket: plain } = options as { socket?: { destroy(): void } };
    const limitMs = this.resolved().connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    if (plain === undefined || limitMs <= 0) {
      return;
    }
    const timer = setTimeout(() => {
      socket.destroy(
        new LegacyUnavailableError({ connection: this.name, driver: this.tech, op: 'connect' }),
      );
      plain.destroy();
    }, limitMs);
    const stop = (): void => {
      clearTimeout(timer);
    };
    socket.once('secureConnect', stop);
    socket.once('error', stop);
    socket.once('close', stop);
  }

  /**
   * Whether the connection is upgraded with StartTLS: `startTls`, else on an `ldap://` URL off
   * loopback.
   */
  private _isStartTls(options: LegacyLdapOptions): boolean {
    return (
      options.startTls ?? (!this._isLdaps(options.url) && !transportPolicy.isLoopback(options.url))
    );
  }

  /** Whether the URL is `ldaps://`: TLS from the first byte. */
  private _isLdaps(url: string): boolean {
    return url.toLowerCase().startsWith('ldaps:');
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback it
   * needs `ldaps://` or StartTLS with the certificate verified, unless it has an exception
   * (`insecure`).
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   * @see RFC 4513
   */
  private _checkTransport(options: LegacyLdapOptions): void {
    const isChecked =
      (this.library as LegacyLdapNative | undefined)?.tlsOptions?.rejectUnauthorized !== false;
    const tls: TransportTls =
      this._isLdaps(options.url) || this._isStartTls(options)
        ? isChecked
          ? 'verified'
          : 'unverified'
        : 'none';
    transportPolicy.check({
      kind: 'ldap',
      name: this.name,
      address: options.url,
      tls,
      hasCredentials: options.password !== undefined && options.password !== '',
      insecure: options.insecure,
      setting:
        'LEGACY_LDAP_URL (ldaps://) or LEGACY_LDAP_START_TLS (a private CA: .native({ tlsOptions: { ca } })), or LEGACY_LDAP_INSECURE_REASON',
    });
  }

  /** Upgrades a new client with StartTLS when the options ask for it (`_isStartTls`). */
  private async _secure(client: Client): Promise<void> {
    if (this._isStartTls(this.resolved())) {
      // startTLS writes the socket into the options it is given, so it gets a copy.
      const tlsOptions = (this.library as LegacyLdapNative | undefined)?.tlsOptions;
      await client.startTLS({ ...tlsOptions });
    }
  }

  /** Upgrades the service connection when asked and binds as `bindDn`; anonymous without it. */
  private async _prepare(client: Client): Promise<void> {
    await this._secure(client);
    const { bindDn, password } = this.resolved();
    if (bindDn && password) {
      await client.bind(bindDn, password);
    }
  }

  /**
   * Binds again after the server dropped the connection: ldapts connects again by itself, but
   * without StartTLS and without a bind. Concurrent operations wait for one rebind, also once its
   * TCP connection is up: before StartTLS and the bind are done, an operation would go out in plain
   * text and as nobody.
   */
  private async _ready(native: Client): Promise<void> {
    if (this._rebinding === undefined && native.isConnected) {
      return;
    }
    this._rebinding ??= this._rebind(native).finally(() => {
      this._rebinding = undefined;
    });
    await this._rebinding;
  }

  /** `_prepare` again; a connection it could not finish is closed, so nothing runs on it. */
  private async _rebind(native: Client): Promise<void> {
    try {
      await this._prepare(native);
    } catch (e) {
      await native.unbind().catch(() => undefined);
      throw e;
    }
  }

  /** A filter text parsed before the search, so a wrong one fails without the network. */
  private async _parse(filter: LegacyLdapFilter): Promise<Filter> {
    if (typeof filter !== 'string') {
      return filter;
    }
    const { FilterParser } = await ldaptsLibrary.load();
    return FilterParser.parseString(filter);
  }

  /**
   * The base of a search.
   * @throws {DeveloperError} `leyyo.legacy.ldap.missing-base`.
   */
  private _baseOf(options: LegacyLdapSearchOptions): string {
    const base = options.base ?? this.resolved().baseDn;
    if (base === undefined) {
      throw new DeveloperError(
        'leyyo.legacy.ldap.missing-base',
        'An LDAP search needs a base: the base option or the baseDn of the connection',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'A search starts at a node of the directory; without one the driver would not know where.',
          fix: "Pass { base: 'ou=people,dc=example,dc=com' } to the search, or set baseDn (LEGACY_LDAP_BASE_DN) of the connection.",
        },
      );
    }
    return base;
  }
}
