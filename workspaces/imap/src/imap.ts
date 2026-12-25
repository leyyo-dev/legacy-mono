import type { Readable } from 'node:stream';
import {
  DeveloperError,
  logger,
  networkErrors,
  transportPolicy,
  type HookSet,
  type TransportTls,
} from '@leyyo/core';
import {
  LegacyAuthenticationError,
  LegacyBase,
  LegacyConflictError,
  legacyDownloadGuard,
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
import type {
  FetchMessageObject,
  FetchQueryObject,
  ImapFlow,
  ImapFlowOptions,
  ListResponse,
  Logger,
  SearchObject,
} from 'imapflow';
import { LegacyImapConfig, type LegacyImapOptions } from './config/imap.config.ts';
import { imapflowLibrary } from './library.ts';

/** The keys of imapflow's options that the options of the connection set. */
const OWN_KEYS = ['host', 'port', 'secure', 'auth', 'connectionTimeout', 'socketTimeout'] as const;

/**
 * The library's own options of `.native(...)`: imapflow's options (`tls` with a CA or
 * `rejectUnauthorized`, `doSTARTTLS`, `servername`, a `logger`, `proxy`, IDLE, the limits of a
 * response). The server, the credentials and the timeouts are the options'. imapflow logs
 * nothing unless a `logger` is given here.
 */
export type LegacyImapNative = Omit<ImapFlowOptions, (typeof OWN_KEYS)[number]>;

/**
 * The setup of `LegacyImap`: `.configure(...)`, `.native(...)` with imapflow's options,
 * `.attach()`.
 */
export class LegacyImapSetup extends LegacySetup<
  LegacyImap,
  LegacyImapOptions,
  LegacyImapOptions,
  LegacyImapNative
> {}

/** What `fetch` reads of each message; the UID always. */
export type LegacyImapFetchQuery = Pick<
  FetchQueryObject,
  'source' | 'envelope' | 'flags' | 'size' | 'internalDate' | 'bodyStructure' | 'headers'
>;

/** A message as `fetch` gives it: its UID and what the query asked for, as imapflow reads it. */
export type LegacyImapMessage = FetchMessageObject;

/** A mailbox as `mailboxes` lists it: its path, name, delimiter, flags and special use. */
export type LegacyImapMailbox = ListResponse;

/** A search of `search`: imapflow's search object (`{ seen: false, from: 'a@b.c', since }`). */
export type LegacyImapQuery = SearchObject;

const log = logger.named('leyyo.legacy.LegacyImap');

/**
 * imapflow's own codes of a connection that is lost, slow or cannot be made, and of a proxy that
 * failed; Node's socket codes come from `networkErrors` of `@leyyo/core`.
 */
const NET_CODES: ReadonlySet<string> = new Set([
  'NoConnection',
  'EConnectionClosed',
  'StateLogout',
  'ClosedAfterConnectText',
  'ClosedAfterConnectTLS',
  'CONNECT_TIMEOUT',
  'GREETING_TIMEOUT',
  'UPGRADE_TIMEOUT',
  'ProxyError',
  'EPROXY',
]);

/** How long a close waits for the server's answer to LOGOUT before the socket is closed. */
const LOGOUT_GRACE_MS = 5 * 1000;

/** How long an operation waits for the mailbox lock when the options give no `lockTimeoutMs`. */
const LOCK_TIMEOUT_MS = 30 * 1000;

/** imapflow's codes of a request it refuses before it reaches the server. */
const REQUEST_CODES: ReadonlySet<string> = new Set([
  'InvalidSearchQuery',
  'InvalidSequenceSet',
  'InvalidMessageContent',
  'InvalidStringValue',
  'InvalidTokenValue',
  'InvalidTextValue',
  'MissingServerExtension',
  'NoMailboxSelected',
]);

/**
 * The response codes of a server (RFC 5530 and RFC 9051), by the error class of the package.
 * @see RFC 5530
 * @see RFC 9051
 */
const RESPONSE_CODES: Readonly<Record<string, LegacyErrorClass>> = {
  AUTHENTICATIONFAILED: LegacyAuthenticationError,
  AUTHORIZATIONFAILED: LegacyAuthenticationError,
  EXPIRED: LegacyAuthenticationError,
  PRIVACYREQUIRED: LegacyAuthenticationError,
  NOPERM: LegacyAuthenticationError,
  NONEXISTENT: LegacyNotFoundError,
  TRYCREATE: LegacyNotFoundError,
  ALREADYEXISTS: LegacyConflictError,
  INUSE: LegacyConflictError,
  OVERQUOTA: LegacyQuotaError,
  LIMIT: LegacyQuotaError,
  // The server answered one command so: the connection is up.
  UNAVAILABLE: LegacyTimeoutError,
  CANNOT: LegacyRequestError,
  CLIENTBUG: LegacyRequestError,
  BADCHARSET: LegacyRequestError,
};

/**
 * The commands whose failure imapflow reports only in its log, as its `executedCommand` names them
 * (`A7 UID STORE 1:2 +FLAGS (\\Seen)`, after the tag); a move without MOVE runs COPY, STORE and
 * EXPUNGE.
 */
const WATCHED_COMMAND = /^\S*\s+(?:UID\s+)?(?:STORE|MOVE|COPY|EXPUNGE)\b/i;

/** The fields imapflow sets on its errors, as far as the mapping reads them. */
interface FlowError {
  readonly code?: unknown;
  readonly serverResponseCode?: unknown;
  readonly responseStatus?: unknown;
  readonly authenticationFailed?: unknown;
  readonly mailboxMissing?: unknown;
  readonly tlsFailed?: unknown;
}

/**
 * A mailbox over IMAP (Exchange, Gmail, Dovecot, any IMAP4rev1 server) on imapflow:
 * `LegacyImap.create().configure(LEGACY_IMAP_CONFIG).attach()` reads `LEGACY_IMAP_*`,
 * `.configure({ host, user, password })` takes the options.
 *
 * One IMAP connection per instance. imapflow cannot connect a client again, so after the server
 * dropped the connection the next operation opens a new one and `native` gives it from then on;
 * the operation that saw the drop fails with `LegacyUnavailableError`. Every operation on a
 * mailbox holds imapflow's lock of the connection, so operations on different mailboxes run one
 * after the other. Messages are named by their UID.
 */
export class LegacyImap extends LegacyBase<ImapFlow, LegacyImapOptions> {
  private _flow: ImapFlow | undefined;
  private _reconnecting: Promise<ImapFlow> | undefined;
  /** How many times `close` ran: a connect that a close overtook is closed when it ends. */
  private _closes = 0;
  /**
   * The operations that wait for the error of their command, which imapflow reports only in its
   * log for STORE, MOVE and EXPUNGE: each keeps its own, so concurrent operations never take each
   * other's.
   */
  private readonly _watchers = new Set<(err: Error) => void>();

  /** The setup of an IMAP connection. */
  static create(name?: string): LegacyImapSetup {
    return new LegacyImapSetup(
      name,
      (settings, n, library, hooks) => new LegacyImap(n, settings, library, hooks),
      LegacyImapConfig,
    );
  }

  protected constructor(
    name: string,
    settings: LegacySettings<LegacyImapOptions, LegacyImapOptions>,
    library: LegacyImapNative | undefined,
    hooks: HookSet<LegacyHook> | undefined,
  ) {
    super('imap', name, settings, library, hooks);
  }

  /**
   * imapflow's client of the connection: the one opened last, after a drop the new one.
   * @throws {DeveloperError} `leyyo.legacy.not-open` before `connect`.
   */
  override get native(): ImapFlow {
    const first = super.native;
    return this._flow ?? first;
  }

  /**
   * The mailboxes of the account.
   * @throws {LegacyUnavailableError} when the server cannot be reached, and the other error
   * classes, mapped from the library's error.
   */
  mailboxes(): Promise<LegacyImapMailbox[]> {
    return this.run('mailboxes', async () => {
      const flow = await this._usable();
      return flow.list();
    });
  }

  /**
   * The UIDs of the messages of `mailbox` that match `query`, in ascending order; all of them for
   * `{ all: true }`.
   * @throws {LegacyNotFoundError} when the mailbox does not exist, and the other error classes,
   * mapped from the library's error.
   */
  search(mailbox: string, query: LegacyImapQuery): Promise<number[]> {
    return this.run('search', async () => {
      const flow = await this._usable();
      return this._locked(flow, mailbox, true, async () => {
        const uids = await flow.search(query, { uid: true });
        return Array.isArray(uids) ? uids.sort((a, b) => a - b) : [];
      });
    });
  }

  /**
   * The messages of `mailbox` with these UIDs, with what `query` asks for (`source` the raw
   * message, `envelope` the parsed headers, `flags`); a UID without a message is left out.
   * @throws {LegacyNotFoundError} when the mailbox does not exist, and the other error classes,
   * mapped from the library's error.
   */
  fetch(
    mailbox: string,
    uids: readonly number[],
    query: LegacyImapFetchQuery = { envelope: true, flags: true },
  ): Promise<LegacyImapMessage[]> {
    return this.run('fetch', async () => {
      if (uids.length === 0) {
        return [];
      }
      const flow = await this._usable();
      return this._locked(flow, mailbox, true, () =>
        flow.fetchAll([...uids], { ...query, uid: true }, { uid: true }),
      );
    });
  }

  /**
   * The message `uid` of `mailbox` as a stream: the raw message, or one part of it (`'2'`,
   * `'1.2'`) decoded from its transfer encoding. The mailbox stays locked until the stream ends,
   * fails or is destroyed, so always read it to its end or destroy it. A stream left unread longer
   * than `downloadIdleTimeoutMs` (60 seconds by default) is destroyed with `LegacyTimeoutError`,
   * which releases the mailbox.
   * @throws {LegacyNotFoundError} when the mailbox, the message or the part does not exist, and
   * the other error classes, mapped from the library's error.
   */
  download(mailbox: string, uid: number, part?: string): Promise<Readable> {
    return this.run('download', async () => {
      const flow = await this._usable();
      const lock = await this._lock(flow, mailbox, true);
      let content: Readable | undefined;
      try {
        content = (await flow.download(String(uid), part, { uid: true })).content;
      } catch (e) {
        lock.release();
        throw e;
      }
      if (content === undefined) {
        lock.release();
        throw new LegacyNotFoundError({ connection: this.name, driver: this.tech, op: 'download' });
      }
      return this._guarded(content, () => {
        lock.release();
      });
    });
  }

  /**
   * Marks the messages of `mailbox` with these UIDs as read (`\Seen`).
   * @throws {LegacyNotFoundError} when the mailbox does not exist, and the other error classes,
   * mapped from the library's error.
   */
  markSeen(mailbox: string, uids: readonly number[]): Promise<void> {
    return this._store('mark-seen', mailbox, uids, true);
  }

  /**
   * Marks the messages of `mailbox` with these UIDs as unread.
   * @throws {LegacyNotFoundError} when the mailbox does not exist, and the other error classes,
   * mapped from the library's error.
   */
  markUnseen(mailbox: string, uids: readonly number[]): Promise<void> {
    return this._store('mark-unseen', mailbox, uids, false);
  }

  /**
   * Moves the messages of `mailbox` with these UIDs to `target`. Gives their UIDs in `target`,
   * old to new, when the server tells them (UIDPLUS); an empty map otherwise.
   * @throws {LegacyNotFoundError} when one of the mailboxes does not exist, and the other error
   * classes, mapped from the library's error.
   */
  move(
    mailbox: string,
    uids: readonly number[],
    target: string,
  ): Promise<ReadonlyMap<number, number>> {
    return this.run('move', async () => {
      if (uids.length === 0) {
        return new Map<number, number>();
      }
      const flow = await this._usable();
      return this._locked(flow, mailbox, false, () =>
        this._watched('move', async () => {
          const moved = await flow.messageMove([...uids], target, { uid: true });
          return moved === false ? undefined : (moved.uidMap ?? new Map<number, number>());
        }),
      );
    });
  }

  /**
   * Deletes the messages of `mailbox` with these UIDs for good (`\Deleted` and EXPUNGE).
   * @throws {LegacyNotFoundError} when the mailbox does not exist, and the other error classes,
   * mapped from the library's error.
   */
  delete(mailbox: string, uids: readonly number[]): Promise<void> {
    return this.run('delete', async () => {
      if (uids.length === 0) {
        return;
      }
      const flow = await this._usable();
      await this._locked(flow, mailbox, false, () =>
        this._watched('delete', async () =>
          (await flow.messageDelete([...uids], { uid: true })) ? true : undefined,
        ),
      );
    });
  }

  /**
   * Adds a raw message (RFC 5322 text) to `mailbox`, with its flags (`\Seen`, `\Flagged`). Gives
   * its UID when the server tells it; `undefined` otherwise.
   * @throws {LegacyNotFoundError} when the mailbox does not exist, {LegacyQuotaError} when the
   * account is full, and the other error classes, mapped from the library's error.
   * @see RFC 5322
   */
  append(
    mailbox: string,
    raw: string | Uint8Array,
    flags: readonly string[] = [],
  ): Promise<number | undefined> {
    return this.run('append', async () => {
      const flow = await this._usable();
      const added = await flow.append(mailbox, raw, [...flags]);
      return added === false ? undefined : added.uid;
    });
  }

  /**
   * Creates imapflow's client and logs in; the options win over `.native(...)`.
   * @throws {DeveloperError} `leyyo.legacy.imap.missing-credentials`;
   * `leyyo.core.transport.refused` off loopback without verified TLS and without an exception,
   * `leyyo.core.transport.no-reason` for an exception without a reason in `staging` or
   * `production`.
   */
  protected async open(signal?: AbortSignal): Promise<ImapFlow> {
    const options = this.resolved();
    const { password, accessToken } = options;
    if (!password && !accessToken) {
      throw new DeveloperError(
        'leyyo.legacy.imap.missing-credentials',
        'An IMAP connection needs a password or an access token',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'The server signs in the user with a password (LOGIN) or an OAuth 2.0 access token (XOAUTH2).',
          fix: 'Set password (LEGACY_IMAP_PASSWORD) or accessToken (LEGACY_IMAP_ACCESS_TOKEN) in the options or the config.',
        },
      );
    }
    const library = (this.library ?? {}) as Partial<ImapFlowOptions>;
    this.warnOwned(library, OWN_KEYS);
    this._checkTransport(options, library);
    if (password && accessToken) {
      log.warn('The access token of the options wins over the password', {
        connection: this.name,
      });
    }
    const flow = await this._connect(signal);
    this._flow = flow;
    return flow;
  }

  protected async shut(native: ImapFlow): Promise<void> {
    this._closes++;
    const flows = new Set([native, this._flow]);
    this._flow = undefined;
    for (const flow of flows) {
      if (flow?.usable === true) {
        await this._logout(flow);
      } else {
        flow?.close();
      }
    }
  }

  /**
   * Logs out, but waits for the server no longer than `LOGOUT_GRACE_MS`: a server that went
   * silent cannot hold the shutdown; its socket is closed.
   */
  private async _logout(flow: ImapFlow): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const graced = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        log.warn('The IMAP server did not answer LOGOUT in time; the connection is closed', {
          connection: this.name,
          graceMs: LOGOUT_GRACE_MS,
        });
        try {
          flow.close();
        } catch (e) {
          log.warn('The IMAP connection failed to close', e, { connection: this.name });
        }
        resolve();
      }, LOGOUT_GRACE_MS);
    });
    try {
      await Promise.race([flow.logout(), graced]);
    } finally {
      clearTimeout(timer);
    }
  }

  protected async check(): Promise<void> {
    const flow = await this._usable();
    await flow.noop();
  }

  protected errorClassOf(e: unknown): LegacyErrorClass | undefined {
    // An error of imapflow exists only once its open loaded it.
    const library = imapflowLibrary.loaded;
    if (library !== undefined && e instanceof library.AuthenticationFailure) {
      return LegacyAuthenticationError;
    }
    if (!(e instanceof Error)) {
      return undefined;
    }
    const error = e as FlowError;
    if (error.authenticationFailed === true) {
      return LegacyAuthenticationError;
    }
    if (error.mailboxMissing === true) {
      return LegacyNotFoundError;
    }
    if (typeof error.serverResponseCode === 'string') {
      const cls = RESPONSE_CODES[error.serverResponseCode.toUpperCase()];
      if (cls !== undefined) {
        return cls;
      }
    }
    const code = typeof error.code === 'string' ? error.code : '';
    if (
      NET_CODES.has(code) ||
      networkErrors.codes.has(code) ||
      code.startsWith('ERR_TLS_') ||
      error.tlsFailed === true
    ) {
      return LegacyUnavailableError;
    }
    // The server throttled the client: a 429 (2026-11-15); the connection stays up.
    if (code === 'ETHROTTLE') {
      return LegacyQuotaError;
    }
    if (code === 'NotFound') {
      return LegacyNotFoundError;
    }
    // Another operation held the mailbox longer than lockTimeoutMs: this one fails, the
    // connection is up.
    if (code === 'LockTimeout') {
      return LegacyTimeoutError;
    }
    if (REQUEST_CODES.has(code) || error.responseStatus === 'BAD') {
      return LegacyRequestError;
    }
    return undefined;
  }

  /** Adds or removes `\Seen` on the messages of a mailbox. */
  private _store(
    op: string,
    mailbox: string,
    uids: readonly number[],
    isSeen: boolean,
  ): Promise<void> {
    return this.run(op, async () => {
      if (uids.length === 0) {
        return;
      }
      const flow = await this._usable();
      await this._locked(flow, mailbox, false, () =>
        this._watched(op, async () => {
          const isDone = isSeen
            ? await flow.messageFlagsAdd([...uids], ['\\Seen'], { uid: true })
            : await flow.messageFlagsRemove([...uids], ['\\Seen'], { uid: true });
          return isDone ? true : undefined;
        }),
      );
    });
  }

  /**
   * Runs a command that imapflow answers with `false` when it fails (`work` gives `undefined`
   * then) and throws the error of that command: the one imapflow logged while it ran (with the
   * server's response code), or a system error without it. Only an error of a STORE, MOVE, COPY
   * or EXPUNGE, or one without a command (the connection's), is taken: the lock of the mailbox
   * keeps the other locked operations out, and the commands that run without it (APPEND, LIST,
   * NOOP) are told apart by their name.
   */
  private async _watched<T>(op: string, work: () => Promise<T | undefined>): Promise<T> {
    let failure: Error | undefined;
    const watcher = (err: Error): void => {
      const command = (err as { executedCommand?: unknown }).executedCommand;
      if (typeof command !== 'string' || WATCHED_COMMAND.test(command)) {
        failure = err;
      }
    };
    this._watchers.add(watcher);
    try {
      const done = await work();
      if (done === undefined) {
        throw failure ?? new LegacySystemError({ connection: this.name, driver: this.tech, op });
      }
      return done;
    } finally {
      this._watchers.delete(watcher);
    }
  }

  /**
   * The logger of imapflow: hands the error of a failed command, which imapflow reports only in
   * its log for MOVE, STORE and EXPUNGE, to the operations that wait for it (`_watched`), and
   * passes everything on to the logger of `.native(...)`.
   */
  private _logger(next: Logger | undefined): Logger {
    return {
      debug: (entry: unknown) => next?.debug(entry),
      info: (entry: unknown) => next?.info(entry),
      warn: (entry: unknown) => {
        const err = (entry as { err?: unknown } | undefined)?.err;
        if (err instanceof Error) {
          for (const watcher of this._watchers) {
            watcher(err);
          }
        }
        next?.warn(entry);
      },
      error: (entry: unknown) => next?.error(entry),
    };
  }

  /** Runs `work` with `mailbox` selected and locked, read-only when it changes nothing. */
  private async _locked<T>(
    flow: ImapFlow,
    mailbox: string,
    isReadOnly: boolean,
    work: () => Promise<T>,
  ): Promise<T> {
    const lock = await this._lock(flow, mailbox, isReadOnly);
    try {
      return await work();
    } finally {
      lock.release();
    }
  }

  /**
   * imapflow's lock of a mailbox, waited for no longer than `lockTimeoutMs` (30 seconds by
   * default, none for `0`); then imapflow fails with `LockTimeout`, a `LegacyTimeoutError`.
   */
  private _lock(
    flow: ImapFlow,
    mailbox: string,
    isReadOnly: boolean,
  ): ReturnType<ImapFlow['getMailboxLock']> {
    const lockTimeoutMs = this.resolved().lockTimeoutMs ?? LOCK_TIMEOUT_MS;
    return flow.getMailboxLock(mailbox, {
      ...(isReadOnly ? { readOnly: true } : {}),
      ...(lockTimeoutMs > 0 ? { acquireTimeout: lockTimeoutMs } : {}),
    });
  }

  /**
   * The stream of a download as the caller gets it: `release` runs once, when imapflow's stream is
   * done (read to its end, failed or destroyed) or the caller's is; a stream nobody reads for
   * `downloadIdleTimeoutMs` is destroyed with `LegacyTimeoutError`.
   */
  private _guarded(content: Readable, release: () => void): Readable {
    return legacyDownloadGuard.wrap(content, {
      connection: this.name,
      driver: this.tech,
      op: 'download',
      idleTimeoutMs: this.resolved().downloadIdleTimeoutMs,
      release,
    });
  }

  /**
   * The client of the connection, connected again when the server dropped it; concurrent
   * operations wait for one new connection.
   */
  private async _usable(): Promise<ImapFlow> {
    const flow = this._flow;
    if (flow?.usable === true) {
      return flow;
    }
    const closes = this._closes;
    this._reconnecting ??= this._connect()
      .then((next) => {
        flow?.close();
        if (this._closes !== closes) {
          // The connection was closed while this one connected: it never stays open.
          next.close();
          throw new LegacyUnavailableError({
            connection: this.name,
            driver: this.tech,
            op: 'connect',
          });
        }
        this._flow = next;
        return next;
      })
      .finally(() => {
        this._reconnecting = undefined;
      });
    return this._reconnecting;
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback it
   * needs IMAPS or a required STARTTLS with the certificate verified, unless it has an exception
   * (`insecure`).
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   * @see RFC 8314
   */
  private _checkTransport(options: LegacyImapOptions, library: Partial<ImapFlowOptions>): void {
    const isSecure = options.secure ?? true;
    const isChecked = library.tls?.rejectUnauthorized !== false;
    // Without `secure` the driver requires STARTTLS unless `.native({ doSTARTTLS: false })`.
    const tls: TransportTls =
      isSecure || library.doSTARTTLS !== false ? (isChecked ? 'verified' : 'unverified') : 'none';
    const { host } = options;
    const port = options.port ?? (isSecure ? 993 : 143);
    transportPolicy.check({
      kind: 'imap',
      name: this.name,
      address: `${host.includes(':') ? `[${host}]` : host}:${String(port)}`,
      tls,
      hasCredentials: true,
      insecure: options.insecure,
      setting:
        'LEGACY_IMAP_SECURE, the tls and doSTARTTLS of .native(...) (a private CA: tls: { ca }), or LEGACY_IMAP_INSECURE_REASON',
    });
  }

  /**
   * A new client of imapflow from the options and `.native(...)`, connected and logged in; `signal`
   * closes it while it connects.
   */
  private async _connect(signal?: AbortSignal): Promise<ImapFlow> {
    const { host, port, secure, user, password, accessToken, connectTimeoutMs, timeoutMs } =
      this.resolved();
    const library = (this.library ?? {}) as LegacyImapNative;
    const isSecure = secure ?? true;
    // The library loads with the first open, so importing the driver loads nothing.
    const { ImapFlow } = await imapflowLibrary.load();
    const flow = new ImapFlow({
      ...library,
      logger: this._logger(library.logger === false ? undefined : library.logger),
      ...(isSecure ? {} : { doSTARTTLS: library.doSTARTTLS ?? true }),
      host,
      port: port ?? (isSecure ? 993 : 143),
      secure: isSecure,
      auth: accessToken ? { user, accessToken } : { user, pass: password ?? '' },
      ...(connectTimeoutMs === undefined ? {} : { connectionTimeout: connectTimeoutMs }),
      ...(timeoutMs === undefined ? {} : { socketTimeout: timeoutMs }),
    });
    // An error of the socket comes with a close; without a listener it would end the process.
    flow.on('error', (e: unknown) => {
      log.warn('The IMAP connection failed', e, { connection: this.name });
    });
    flow.on('close', () => {
      if (this._flow === flow) {
        log.warn('The IMAP connection dropped; the next operation connects again', {
          connection: this.name,
        });
      }
    });
    const giveUp = (): void => {
      flow.close();
    };
    signal?.addEventListener('abort', giveUp, { once: true });
    try {
      await flow.connect();
      signal?.throwIfAborted();
    } catch (e) {
      flow.close();
      throw e;
    } finally {
      signal?.removeEventListener('abort', giveUp);
    }
    return flow;
  }
}
