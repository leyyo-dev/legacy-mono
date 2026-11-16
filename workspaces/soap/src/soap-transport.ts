import type { Agent } from 'node:https';
import { HttpClient, type IExOptions, type IHeaders, type IOptions } from 'soap';

/** What a `SoapTransport` adds to the requests. */
export interface SoapTransportSettings {
  /**
   * HTTP headers (the options' headers, the `Authorization` of Basic), sent only to a trusted
   * origin: that of the WSDL's address and, once `trust` names it, that of the service.
   */
  readonly headers: Readonly<Record<string, string>>;
  /**
   * The address of the WSDL; its origin (scheme, host, port) is trusted. When it is `https`, no
   * plain `http` origin is ever trusted. A local file trusts nothing.
   */
  readonly wsdlUrl: string;
  /** The agent of `https` requests: the client certificate of mutual TLS; Node's when missing. */
  readonly httpsAgent: Agent | undefined;
  /** How long a request may take when it gives no time of its own. */
  readonly timeoutMs: number | undefined;
  /** How many bytes an answer may have; `0` for no limit. */
  readonly maxResponseBytes: number;
  /** The error a WSDL or schema download ends with when the server answers other than 200. */
  readonly downloadError: (status: number) => unknown;
}

/** The answer of a request of the soap library's client, as far as the transport reads it. */
interface SoapResponse {
  readonly status?: number;
}

/** The callback of a request of the soap library's client. */
type SoapCallback = (error: unknown, response?: SoapResponse, body?: unknown) => unknown;

/**
 * The HTTP client of one SOAP connection: the soap library's own client with the connection's
 * agent and timeout on every request, and its headers on those to a trusted origin. The library
 * uses it for the WSDL (and the schemas it imports) as well as for the calls, so the client
 * certificate reaches both; the credentials and the headers reach only the WSDL's origin and the
 * service's, never a schema of another host. The health check sends its `HEAD` through it too.
 */
export class SoapTransport extends HttpClient {
  private readonly _settings: SoapTransportSettings;
  private readonly _origins = new Set<string>();
  private readonly _isSecureOnly: boolean;

  /** Takes the library's options (its `request`, its encoding) and what to add to the requests. */
  constructor(options: IOptions, settings: SoapTransportSettings) {
    super(options);
    this._settings = settings;
    this._isSecureOnly = URL.parse(settings.wsdlUrl)?.protocol === 'https:';
    this.trust(settings.wsdlUrl);
  }

  /**
   * Trusts the origin of an address, the service's: the headers go to it too. A plain `http`
   * address after an `https` WSDL, and anything but `http` and `https`, is not trusted.
   * @returns whether the origin is trusted now.
   */
  trust(url: string): boolean {
    const origin = this._originOf(url);
    if (origin === undefined) {
      return false;
    }
    this._origins.add(origin);
    return true;
  }

  /** A request of the library; a download (no body) other than 200 ends with `downloadError`. */
  override request(
    rurl: string,
    data: unknown,
    callback: SoapCallback,
    exheaders?: IHeaders,
    exoptions?: IExOptions,
  ): ReturnType<HttpClient['request']> {
    const done: SoapCallback =
      data === null || data === undefined
        ? (error, response, body) => {
            if (error === null && response?.status !== undefined && response.status !== 200) {
              return callback(this._settings.downloadError(response.status));
            }
            return callback(error, response, body);
          }
        : callback;
    return super.request(
      rurl,
      data,
      done,
      this._headers(rurl, exheaders),
      this._options(exoptions),
    );
  }

  /** A streamed request of the library (`stream: true` of `.native(...)`). */
  override requestStream(
    rurl: string,
    data: unknown,
    exheaders?: IHeaders,
    exoptions?: IExOptions,
  ): ReturnType<HttpClient['requestStream']> {
    // axios counts the bytes of a streamed answer too and cuts it at `maxContentLength`.
    return super.requestStream(
      rurl,
      data,
      this._headers(rurl, exheaders),
      this._options(exoptions),
    );
  }

  /**
   * Sends a `HEAD` to the address and gives the HTTP status of the answer; no body is read.
   * @throws {Error} the error of the library when the address cannot be reached or does not answer in time.
   */
  async probe(url: string, timeoutMs: number | undefined): Promise<number> {
    const options = this._options({
      method: 'HEAD',
      ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
    });
    // The library answers through the callback and gives back the request's own promise, which
    // rejects with the network error; the answer is read from it.
    const response = await super.request(
      url,
      null,
      () => undefined,
      this._headers(url, undefined),
      options,
    );
    return response.status;
  }

  /**
   * The connection's headers, under those of the library (`Content-Type`, `SOAPAction`), for a
   * trusted origin; the library's alone for any other.
   */
  private _headers(url: string, given: IHeaders | undefined): IHeaders {
    const origin = this._originOf(url);
    const isTrusted = origin !== undefined && this._origins.has(origin);
    return isTrusted ? { ...this._settings.headers, ...given } : { ...given };
  }

  /**
   * The origin of an `http` or `https` address; `undefined` for any other, and for plain `http`
   * after an `https` WSDL.
   */
  private _originOf(url: string): string | undefined {
    const parsed = URL.parse(url);
    if (parsed === null || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) {
      return undefined;
    }
    if (this._isSecureOnly && parsed.protocol === 'http:') {
      return undefined;
    }
    return parsed.origin;
  }

  /** The agent, the timeout and the size limit of an answer, unless the request gives its own. */
  private _options(given: IExOptions | undefined): IExOptions {
    const { httpsAgent, timeoutMs, maxResponseBytes } = this._settings;
    return {
      ...(httpsAgent === undefined ? {} : { httpsAgent }),
      ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
      // axios counts the bytes as they come and stops the answer at the limit; -1 is no limit.
      maxContentLength: maxResponseBytes > 0 ? maxResponseBytes : -1,
      ...given,
    };
  }
}
