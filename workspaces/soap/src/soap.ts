import { AsyncLocalStorage } from 'node:async_hooks';
import { Agent } from 'node:https';
import {
  BaseError,
  DeveloperError,
  logger,
  transportPolicy,
  type HookSet,
  type TransportTls,
} from '@leyyo/core';
import {
  LegacyAuthenticationError,
  LegacyBase,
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
import type { Client, IOptions } from 'soap';
import {
  LegacySoapConfig,
  type LegacySoapConf,
  type LegacySoapHeader,
  type LegacySoapOptions,
} from './config/soap.config.ts';
import { soapLibrary } from './library.ts';
import type { SoapTransport } from './soap-transport.ts';

/**
 * The client certificate of mutual TLS and the authorities the server's certificate is checked
 * against, as Node's `tls` takes them: a PFX (PKCS#12) with its passphrase, or a key and a
 * certificate in PEM.
 */
export interface LegacySoapTls {
  /** The PFX (PKCS#12) of the client certificate. */
  readonly pfx?: string | Buffer | undefined;
  /** The passphrase of the PFX or of the key. */
  readonly passphrase?: string | undefined;
  /** The private key of the client certificate, PEM. */
  readonly key?: string | Buffer | undefined;
  /** The client certificate, PEM. */
  readonly cert?: string | Buffer | undefined;
  /** The authorities of the server's certificate, PEM; Node's own list when missing. */
  readonly ca?: string | Buffer | readonly (string | Buffer)[] | undefined;
}

/**
 * The library's own options of `.native(...)`: the client options of the soap library (namespaces,
 * SOAP 1.2, `wsdl_options`, `wsdl_headers`, its own axios instance as `request`, ...), the client
 * certificate of mutual TLS (`tls`) or a whole `httpsAgent` (a proxy, an agent made by the
 * application). The address of the service and the HTTP client are the driver's.
 */
export type LegacySoapNative = Omit<IOptions, 'endpoint' | 'httpClient'> & {
  /**
   * The client certificate of mutual TLS; the driver makes one `https.Agent` of it for the WSDL,
   * its schemas, the calls and the health check. It wins over `httpsAgent`.
   */
  readonly tls?: LegacySoapTls | undefined;
  /** The agent of every `https` request, when `tls` is not given. */
  readonly httpsAgent?: Agent | undefined;
};

/** What one call may add: HTTP headers, SOAP headers, its own timeout. */
export interface LegacySoapCallOptions {
  /** HTTP headers of this call, over those of the options. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** SOAP headers of this call, after those of the options. */
  readonly soapHeaders?: readonly LegacySoapHeader[] | undefined;
  /** How long this call may take, instead of `timeoutMs` of the options. */
  readonly timeoutMs?: number | undefined;
}

/** What a call gives back. */
export interface LegacySoapResult<R> {
  /** The body of the answer, as the soap library reads it from the XML. */
  readonly result: R;
  /** The XML of the answer as the server sent it. */
  readonly rawResponse?: string | undefined;
}

/** An operation of the WSDL, by its service and its port. */
export interface LegacySoapOperation {
  /** The service of the WSDL. */
  readonly service: string;
  /** The port of the service. */
  readonly port: string;
  /** The name of the operation, as `call` takes it. */
  readonly operation: string;
  /** The shape of its input, as the soap library describes it. */
  readonly input: unknown;
  /** The shape of its output, as the soap library describes it. */
  readonly output: unknown;
}

/**
 * The setup of `LegacySoap`: `.configure(...)`, `.native(...)` with the client options of the soap
 * library, `.attach()`.
 */
export class LegacySoapSetup extends LegacySetup<
  LegacySoap,
  LegacySoapOptions,
  LegacySoapConf,
  LegacySoapNative
> {}

const log = logger.named('leyyo.legacy.LegacySoap');

/** The keys of `.native(...)` the driver sets itself. */
const OWN_KEYS = ['endpoint', 'httpClient'] as const;

/** HTTP statuses that say what went wrong; any other error status is a failure of the service. */
const STATUSES: Readonly<Record<number, LegacyErrorClass>> = {
  400: LegacyRequestError,
  401: LegacyAuthenticationError,
  403: LegacyAuthenticationError,
  404: LegacyNotFoundError,
  408: LegacyTimeoutError,
  429: LegacyQuotaError, // throttled: a 429, never a timeout (2026-11-15)
  502: LegacyUnavailableError,
  503: LegacyUnavailableError,
  504: LegacyTimeoutError,
};

/**
 * How long a request may take when the options give no `timeoutMs`: 60 seconds. It covers the
 * calls, and the WSDL download and the health check unless `connectTimeoutMs` is given.
 */
const TIMEOUT_MS = 60 * 1000;

/** How many bytes an answer may have when the options give no `maxResponseBytes`: 10 MiB. */
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

/** The start of axios' message for an answer over `maxContentLength`. */
const TOO_LARGE = 'maxContentLength size of';

/** The code axios gives a call that ran over its `timeout`: that call fails, the service stays up. */
const CALL_TIMEOUT = 'ECONNABORTED';

/** The codes of axios and Node, besides those of the sockets, that mean the service cannot be reached. */
const UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  'ERR_NETWORK',
  'ERR_SOCKET_CONNECTION_TIMEOUT',
]);

/** Fault codes (local names, also of a SOAP 1.2 subcode) that refuse the credentials. */
const AUTH_FAULTS = new Set([
  'FailedAuthentication',
  'InvalidSecurityToken',
  'InvalidSecurity',
  'FailedCheck',
  'AuthenticationFailure',
]);

/** Fault codes of the server: SOAP 1.1 and 1.2. */
const SERVER_FAULTS = new Set(['Server', 'Receiver']);

/** A SOAP Fault of an answer: its code (and the subcode of SOAP 1.2) and its text. */
interface SoapFault {
  readonly code: string;
  readonly subcode: string | undefined;
  readonly text: string | undefined;
}

/**
 * A SOAP service of a WSDL, on the soap library: e-Fatura, KPS / MERNİS, the services of a bank.
 * `LegacySoap.create().configure(LEGACY_SOAP_CONFIG).attach()` reads `LEGACY_SOAP_*`,
 * `.configure({ wsdlUrl, endpoint, security, user, password })` takes the options. Opening loads
 * the WSDL, so a wrong WSDL stops the start; one connection is the client of one WSDL.
 */
export class LegacySoap extends LegacyBase<Client, LegacySoapOptions, LegacySoapConf> {
  private readonly _library: LegacySoapNative;
  private readonly _callHeaders = new AsyncLocalStorage<readonly LegacySoapHeader[]>();
  private _transport: SoapTransport | undefined;
  private _ownAgent: Agent | undefined;
  private _probeUrl: string | undefined;
  private _operations: readonly LegacySoapOperation[] = [];

  /** The setup of a SOAP connection. */
  static create(name?: string): LegacySoapSetup {
    return new LegacySoapSetup(
      name,
      (settings, n, library, hooks) => new LegacySoap(n, settings, library, hooks),
      LegacySoapConfig,
    );
  }

  protected constructor(
    name: string,
    settings: LegacySettings<LegacySoapOptions, LegacySoapConf>,
    library: LegacySoapNative | undefined,
    hooks: HookSet<LegacyHook> | undefined,
  ) {
    super('soap', name, settings, library, hooks);
    this._library = library ?? {};
  }

  /**
   * Calls an operation of the WSDL with its arguments and gives back the body of the answer. The
   * operation is named as in the WSDL (`operations()` lists them); when two ports have one of the
   * same name, the last port's is called, and `native` reaches the others
   * (`native.Service.Port.Operation`).
   * @throws {DeveloperError} `leyyo.legacy.soap.unknown-operation`.
   * @throws {LegacyRequestError} for a fault of the client, {LegacySystemError} for a fault of the
   * server, and the other error classes, mapped from the HTTP status or the network error.
   */
  call<R = unknown>(
    operation: string,
    args: unknown,
    options: LegacySoapCallOptions = {},
  ): Promise<LegacySoapResult<R>> {
    return this.run('call', async (native) => {
      const method = this._methodOf(native, operation);
      const { headers, soapHeaders, timeoutMs } = options;
      const callOptions = {
        ...(headers === undefined ? {} : { headers }),
        ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
      };
      // The SOAP header function registered at open reads the headers of this call from here.
      const answer = await this._callHeaders.run(soapHeaders ?? [], () =>
        method.call(native, args ?? {}, callOptions),
      );
      const [result, rawResponse] = answer as [unknown, unknown];
      return {
        result: result as R,
        ...(typeof rawResponse === 'string' ? { rawResponse } : {}),
      };
    });
  }

  /**
   * The services, ports and operations of the WSDL, with the shapes of their input and output.
   * Synchronous, so it never opens the connection: it reads the WSDL of a connection that opened
   * (a first `call`, `await connect()`, or `eager: true`).
   * @throws {LegacyUnavailableError} when the connection is not open.
   */
  operations(): readonly LegacySoapOperation[] {
    this.getOpenNative('operations');
    return this._operations;
  }

  /**
   * Turns an error of the library into an error class of the package, the original as its cause;
   * the code of a SOAP Fault and the HTTP status go into its params. The text of the Fault is the
   * other system's free text and may name a person or a server: it is `sensitive.faultString`.
   */
  override mapError(e: unknown, op = 'native'): BaseError {
    if (e instanceof BaseError) {
      return e;
    }
    const cls = this.errorClassOf(e) ?? LegacySystemError;
    const fault = this._faultOf(e);
    const status = this._statusOf(e);
    return cls.from(fault === undefined ? e : this._withoutText(e, fault), {
      connection: this.name,
      driver: this.tech,
      op,
      ...(fault === undefined ? {} : { faultCode: fault.code }),
      ...(fault?.subcode === undefined ? {} : { faultSubcode: fault.subcode }),
      ...(fault?.text === undefined ? {} : { $sensitive: { faultString: fault.text } }),
      ...(status === undefined ? {} : { status }),
    });
  }

  /**
   * Loads the WSDL and creates the client; the options win over `.native(...)`, and its `tls`
   * over its `httpsAgent`.
   * @throws {DeveloperError} `leyyo.legacy.soap.missing-user`,
   * `leyyo.legacy.soap.missing-password`; `leyyo.core.transport.refused` for
   * an `http://` WSDL or service address off loopback without an exception,
   * `leyyo.core.transport.no-reason` for an exception without a reason in `staging` or
   * `production`.
   */
  protected async open(signal?: AbortSignal): Promise<Client> {
    const options = this.resolved();
    const { wsdlUrl, endpoint, user, password, connectTimeoutMs, timeoutMs, maxResponseBytes } =
      options;
    const security = options.security ?? 'none';
    if (security !== 'none' && (user === undefined || user === '')) {
      throw new DeveloperError(
        'leyyo.legacy.soap.missing-user',
        'SOAP security basic and ws-security need a user',
        {
          connection: this.name,
          driver: this.tech,
          security,
          hint: 'Basic authentication and the WS-Security UsernameToken both send a user and a password.',
          fix: "Set user and password (LEGACY_SOAP_USER, LEGACY_SOAP_PASSWORD), or security: 'none'.",
        },
      );
    }
    if (security !== 'none' && password === undefined) {
      throw new DeveloperError(
        'leyyo.legacy.soap.missing-password',
        'SOAP security basic and ws-security need a password',
        {
          connection: this.name,
          driver: this.tech,
          security,
          hint: 'Without one the driver would send an empty password, which the service answers as a wrong one.',
          fix: "Set password (LEGACY_SOAP_PASSWORD), or security: 'none'. A user whose password is empty needs password: '' in the options in code.",
        },
      );
    }
    this.warnOwned(this._library, OWN_KEYS);
    const { httpsAgent: givenAgent, tls, ...library } = this._library;
    if (tls !== undefined && givenAgent !== undefined) {
      log.warn('httpsAgent of .native(...) is overridden by its tls', {
        connection: this.name,
      });
    }
    const agent = tls === undefined ? givenAgent : undefined;
    this._checkTransport(wsdlUrl, options, agent);
    if (endpoint !== undefined) {
      this._checkTransport(endpoint, options, agent);
    }
    const ownAgent = tls === undefined ? undefined : this._agentOf(tls);
    const basic =
      security === 'basic'
        ? {
            Authorization: `Basic ${Buffer.from(`${user ?? ''}:${password ?? ''}`).toString('base64')}`,
          }
        : {};
    // The library (and the transport built on its HTTP client) loads with the first open, so
    // importing the driver loads nothing.
    const { createClientAsync, WSSecurity } = await soapLibrary.load();
    const { SoapTransport } = await import('./soap-transport.ts');
    const transport = new SoapTransport(library, {
      headers: { ...options.headers, ...basic },
      wsdlUrl,
      httpsAgent: ownAgent ?? givenAgent,
      // axios waits without a limit when it is missing; 0 keeps that.
      timeoutMs: timeoutMs ?? TIMEOUT_MS,
      maxResponseBytes: maxResponseBytes ?? MAX_RESPONSE_BYTES,
      downloadError: (status) => {
        const cls = STATUSES[status] ?? LegacySystemError;
        return new cls({ connection: this.name, driver: this.tech, op: 'connect', status });
      },
    });
    try {
      const client = await createClientAsync(
        wsdlUrl,
        {
          ...library,
          disableCache: library.disableCache ?? true,
          httpClient: transport,
          wsdl_options: {
            ...library.wsdl_options,
            ...(connectTimeoutMs === undefined ? {} : { timeout: connectTimeoutMs }),
          },
        },
        endpoint,
      );
      if (security === 'ws-security') {
        client.setSecurity(
          new WSSecurity(user ?? '', password ?? '', {
            passwordType: options.passwordType === 'digest' ? 'PasswordDigest' : 'PasswordText',
          }),
        );
      }
      const shared = options.soapHeaders ?? [];
      client.addSoapHeader(() =>
        [...shared, ...(this._callHeaders.getStore() ?? [])]
          .map((h) => this._headerXml(client, h))
          .join(''),
      );
      // Without an endpoint a call goes to the address of its own port in the WSDL: each is checked
      // once it is known, before any call.
      const locations = endpoint === undefined ? this._locationsOf(client) : [];
      for (const location of locations) {
        this._checkTransport(location, options, agent);
      }
      // An open given up keeps no state: another one may run already.
      signal?.throwIfAborted();
      this._transport = transport;
      this._ownAgent = ownAgent;
      this._probeUrl = endpoint ?? locations[0];
      // The calls go to the service: the origin of each address gets the headers and the
      // credentials too.
      const addresses = endpoint === undefined ? locations : [endpoint];
      if (addresses.filter((i) => !transport.trust(i)).length > 0) {
        log.warn(
          'The service is plain http after an https WSDL; its calls go without the headers',
          {
            connection: this.name,
          },
        );
      }
      this._operations = this._describe(client);
      return client;
    } catch (e) {
      ownAgent?.destroy();
      throw e;
    }
  }

  protected shut(): Promise<void> {
    // HTTP holds no connection of its own; only an agent made here keeps sockets.
    this._ownAgent?.destroy();
    this._ownAgent = undefined;
    this._transport = undefined;
    this._operations = [];
    return Promise.resolve();
  }

  /**
   * A `HEAD` of the service's address: any answer but an error status of `STATUSES` proves the
   * service answers. Cheaper and safer than loading the WSDL again: no body, no schemas, no
   * operation run, and it reaches the address the calls go to, not the one the WSDL came from.
   */
  protected async check(): Promise<void> {
    const url = this._probeUrl;
    if (this._transport === undefined || url === undefined) {
      return;
    }
    const status = await this._transport.probe(url, this.resolved().connectTimeoutMs);
    const cls = STATUSES[status];
    if (cls !== undefined) {
      throw new cls({ connection: this.name, driver: this.tech, op: 'ping', status });
    }
  }

  protected errorClassOf(e: unknown): LegacyErrorClass | undefined {
    const status = this._statusOf(e);
    if (status === 401 || status === 403) {
      return LegacyAuthenticationError;
    }
    const fault = this._faultOf(e);
    if (fault !== undefined) {
      return this._faultClassOf(fault);
    }
    if (status !== undefined && status >= 400) {
      return STATUSES[status] ?? LegacySystemError;
    }
    const code = this._codeOf(e);
    if (code === 'ENOENT') {
      return LegacyNotFoundError;
    }
    if (e instanceof Error && e.message.startsWith(TOO_LARGE)) {
      // An answer over maxResponseBytes: that call fails, the service stays up.
      return LegacyQuotaError;
    }
    if (code === CALL_TIMEOUT) {
      return LegacyTimeoutError;
    }
    return this.isNetworkCode(code) || (code !== undefined && UNAVAILABLE_CODES.has(code))
      ? LegacyUnavailableError
      : undefined;
  }

  /**
   * The promise method of an operation of the WSDL.
   * @throws {DeveloperError} `leyyo.legacy.soap.unknown-operation`.
   */
  private _methodOf(
    native: Client,
    operation: string,
  ): (args: unknown, options: object) => Promise<unknown> {
    const suffix = this._library.overridePromiseSuffix ?? 'Async';
    const method = (native as unknown as Record<string, unknown>)[`${operation}${suffix}`];
    if (!this._operations.some((o) => o.operation === operation) || typeof method !== 'function') {
      throw new DeveloperError(
        'leyyo.legacy.soap.unknown-operation',
        'The WSDL has no such operation',
        {
          connection: this.name,
          driver: this.tech,
          operation,
          hint: 'An operation is called by its name in the WSDL of the connection.',
          fix: 'Call one of connection.operations() by its operation name, or check the WSDL the connection reads.',
        },
      );
    }
    return method as (args: unknown, options: object) => Promise<unknown>;
  }

  /** The operations of the client's WSDL, flat. */
  private _describe(client: Client): LegacySoapOperation[] {
    const tree = client.describe() as Record<
      string,
      Record<string, Record<string, { input?: unknown; output?: unknown } | undefined>>
    >;
    const list: LegacySoapOperation[] = [];
    for (const [service, ports] of Object.entries(tree)) {
      for (const [port, operations] of Object.entries(ports)) {
        for (const [operation, shape] of Object.entries(operations)) {
          const name = this._library.normalizeNames
            ? operation.replace(/[^a-z$_0-9]/gi, '_')
            : operation;
          list.push({
            service,
            port,
            operation: name,
            input: shape?.input,
            output: shape?.output,
          });
        }
      }
    }
    return list;
  }

  /** An agent with the client certificate of mutual TLS, keeping its sockets. */
  private _agentOf(tls: LegacySoapTls): Agent {
    const { pfx, passphrase, key, cert, ca } = tls;
    return new Agent({
      keepAlive: true,
      ...(pfx === undefined ? {} : { pfx }),
      ...(passphrase === undefined ? {} : { passphrase }),
      ...(key === undefined ? {} : { key }),
      ...(cert === undefined ? {} : { cert }),
      ...(ca === undefined
        ? {}
        : { ca: typeof ca === 'string' || Buffer.isBuffer(ca) ? ca : [...ca] }),
    });
  }

  /**
   * Reports an address the connection opens (the WSDL's, the service's) to the transport policy of
   * `@leyyo/core` (common-1660): off loopback it is `https://` with the certificate verified,
   * unless the connection has an exception (`insecure`). A local file opens no connection.
   * @param address the WSDL's or the service's address.
   * @param options the options of the connection.
   * @param agent the `httpsAgent` of `.native(...)`, whose `rejectUnauthorized: false` makes TLS
   * unverified; the agent of `tls` always verifies.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(address: string, options: LegacySoapOptions, agent?: Agent): void {
    const protocol = URL.parse(address)?.protocol;
    if (protocol !== 'http:' && protocol !== 'https:') {
      return;
    }
    const tls: TransportTls =
      protocol === 'http:'
        ? 'none'
        : agent?.options.rejectUnauthorized === false
          ? 'unverified'
          : 'verified';
    const hasAuthorization = Object.keys(options.headers ?? {}).some(
      (i) => i.toLowerCase() === 'authorization',
    );
    transportPolicy.check({
      kind: 'soap',
      name: this.name,
      address,
      tls,
      hasCredentials: (options.security ?? 'none') !== 'none' || hasAuthorization,
      insecure: options.insecure,
      setting:
        'LEGACY_SOAP_WSDL_URL and LEGACY_SOAP_ENDPOINT (https://; a private CA: .native({ tls: { ca } })), or LEGACY_SOAP_INSECURE_REASON',
    });
  }

  /** The addresses of the ports of the WSDL, each once, in its order. */
  private _locationsOf(client: Client): string[] {
    const locations = new Set<string>();
    for (const service of Object.values(client.wsdl.definitions.services)) {
      for (const port of Object.values(service.ports)) {
        if (typeof port.location === 'string' && /^https?:/i.test(port.location)) {
          locations.add(port.location);
        }
      }
    }
    return [...locations];
  }

  /** A SOAP header as XML. */
  private _headerXml(client: Client, header: LegacySoapHeader): string {
    if (typeof header === 'string') {
      return header;
    }
    return String(client.wsdl.objectToXML(header, '', undefined, '', true));
  }

  /** The SOAP Fault an error of the library carries; `undefined` for any other error. */
  private _faultOf(e: unknown): SoapFault | undefined {
    const fault = this._path(e, 'root', 'Envelope', 'Body', 'Fault');
    if (fault === undefined || fault === null || typeof fault !== 'object') {
      return undefined;
    }
    const code11 = this._text(this._path(fault, 'faultcode'));
    if (code11 !== undefined) {
      return {
        code: code11,
        subcode: undefined,
        text: this._text(this._path(fault, 'faultstring')),
      };
    }
    const code12 = this._text(this._path(fault, 'Code', 'Value'));
    if (code12 === undefined) {
      return undefined;
    }
    return {
      code: code12,
      subcode: this._text(this._path(fault, 'Code', 'Subcode', 'Value')),
      text: this._text(this._path(fault, 'Reason', 'Text')),
    };
  }

  /**
   * The library's error of a Fault as the cause of the mapped one: the library writes the text and
   * the detail of the Fault into its message, which the log would print with the stack.
   */
  private _withoutText(e: unknown, fault: SoapFault): unknown {
    if (!(e instanceof Error)) {
      return e;
    }
    const message = `SOAP Fault ${fault.code}`;
    // A function, so a `$&` in the text is no pattern.
    const stack = e.stack?.replace(e.message, () => message);
    const copy = Object.create(
      Object.getPrototypeOf(e) as object,
      Object.getOwnPropertyDescriptors(e),
    ) as Error;
    const hidden = { configurable: true, enumerable: false, writable: true };
    Object.defineProperty(copy, 'message', { ...hidden, value: message });
    Object.defineProperty(copy, 'stack', { ...hidden, value: stack });
    return copy;
  }

  /** The error class of a SOAP Fault, by the local names of its code and subcode. */
  private _faultClassOf(fault: SoapFault): LegacyErrorClass {
    const code = this._localName(fault.code);
    const subcode = fault.subcode === undefined ? undefined : this._localName(fault.subcode);
    if (AUTH_FAULTS.has(code) || (subcode !== undefined && AUTH_FAULTS.has(subcode))) {
      return LegacyAuthenticationError;
    }
    // Client / Sender, and VersionMismatch / MustUnderstand: the request was not understood.
    return SERVER_FAULTS.has(code) ? LegacySystemError : LegacyRequestError;
  }

  /** A qualified name without its prefix: `soap:Client` -> `Client`; `Client.Auth` -> `Client`. */
  private _localName(name: string): string {
    const local = name.slice(name.lastIndexOf(':') + 1);
    const dot = local.indexOf('.');
    return dot < 0 ? local : local.slice(0, dot);
  }

  /** The HTTP status of the answer an error of the library carries. */
  private _statusOf(e: unknown): number | undefined {
    const status = this._path(e, 'response', 'status');
    return typeof status === 'number' ? status : undefined;
  }

  /** The `code` of an error of Node or axios. */
  private _codeOf(e: unknown): string | undefined {
    const code = this._path(e, 'code');
    return typeof code === 'string' ? code : undefined;
  }

  /** The text of an element the soap library read: a string, or an object with `$value`. */
  private _text(value: unknown): string | undefined {
    if (typeof value === 'string') {
      return value;
    }
    const inner = this._path(value, '$value');
    return typeof inner === 'string' ? inner : undefined;
  }

  /** A value deep in an object, `undefined` where a step is missing. */
  private _path(value: unknown, ...keys: string[]): unknown {
    let current = value;
    for (const key of keys) {
      if (current === null || typeof current !== 'object') {
        return undefined;
      }
      current = (current as Record<string, unknown>)[key];
    }
    return current;
  }
}
