import type { Agent } from 'node:https';
import { HttpClient, type IExOptions, type IHeaders, type IOptions } from 'soap';

/** What a `SoapTransport` adds to every request. */
export interface SoapTransportSettings {
  /** HTTP headers of every request (the options' headers, the `Authorization` of Basic). */
  readonly headers: Readonly<Record<string, string>>;
  /** The agent of `https` requests: the client certificate of mutual TLS; Node's when missing. */
  readonly httpsAgent: Agent | undefined;
  /** How long a request may take when it gives no time of its own. */
  readonly timeoutMs: number | undefined;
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
 * headers, agent and timeout on every request. The library uses it for the WSDL (and the schemas
 * it imports) as well as for the calls, so the client certificate and the credentials reach both;
 * the health check sends its `HEAD` through it too.
 */
export class SoapTransport extends HttpClient {
  private readonly _settings: SoapTransportSettings;

  /** Takes the library's options (its `request`, its encoding) and what to add to each request. */
  constructor(options: IOptions, settings: SoapTransportSettings) {
    super(options);
    this._settings = settings;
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
    return super.request(rurl, data, done, this._headers(exheaders), this._options(exoptions));
  }

  /** A streamed request of the library (`stream: true` of `.native(...)`). */
  override requestStream(
    rurl: string,
    data: unknown,
    exheaders?: IHeaders,
    exoptions?: IExOptions,
  ): ReturnType<HttpClient['requestStream']> {
    return super.requestStream(rurl, data, this._headers(exheaders), this._options(exoptions));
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
      this._headers(undefined),
      options,
    );
    return response.status;
  }

  /** The connection's headers, under those of the library (`Content-Type`, `SOAPAction`). */
  private _headers(given: IHeaders | undefined): IHeaders {
    return { ...this._settings.headers, ...given };
  }

  /** The agent and the timeout, unless the request gives its own. */
  private _options(given: IExOptions | undefined): IExOptions {
    const { httpsAgent, timeoutMs } = this._settings;
    return {
      ...(httpsAgent === undefined ? {} : { httpsAgent }),
      ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
      ...given,
    };
  }
}
