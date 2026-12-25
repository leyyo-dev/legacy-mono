import { readFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { soap } from '@leyyo/legacy-soap/sdk';

/** The local file of the test WSDL; its address is a closed port, so tests give an endpoint. */
export const WSDL_FILE = new URL('fixtures/echo.wsdl', import.meta.url).pathname;

/** The user and the password the server takes, for HTTP Basic and WS-Security. */
export const USER = 'ada';
export const PASSWORD = 'secret';

/** The input of every operation of the test WSDL. */
interface TextArgs {
  readonly text?: string;
}

/** A SOAP Fault, thrown the way the soap library's server expects it. */
function fault(value: Readonly<Record<string, unknown>>): Error {
  return Object.assign(new Error('fault'), { Fault: value });
}

/** The text of an element the soap library read: a string, or an object with `$value`. */
function textOf(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (value !== null && typeof value === 'object' && '$value' in value) {
    return String(value.$value);
  }
  return undefined;
}

/**
 * A SOAP server of the test WSDL in the process, on `soap.listen`:
 * - `/echo`: every operation, without credentials;
 * - `/secure`: the same, behind HTTP Basic (the WSDL too, `/secure?wsdl`);
 * - `/status/<n>`: answers HTTP status `n` with an HTML body, as a gateway would.
 *
 * `Echo` answers its text, `ClientFault` (whose fault repeats the text) and `ServerFault` fail with
 * a fault of the client and of the server, `Secure` checks a WS-Security UsernameToken, `Slow` answers after 300 ms.
 */
export class EchoServer {
  /** The SOAP headers of the last call. */
  soapHeaders: unknown;
  /** The HTTP headers of the last request, also a `HEAD`. */
  httpHeaders: IncomingHttpHeaders = {};
  /** The methods of the requests, in order. */
  readonly methods: string[] = [];
  private readonly _server: Server;

  private constructor(server: Server) {
    this._server = server;
  }

  /** Starts a server on a free port of 127.0.0.1. */
  static async start(): Promise<EchoServer> {
    const http = createServer((req, res) => {
      const match = /^\/status\/(\d{3})/.exec(req.url ?? '');
      res.statusCode = match === null ? 404 : Number(match[1]);
      res.setHeader('Content-Type', 'text/html');
      res.end('<html><body>gateway</body></html>');
    });
    const server = new EchoServer(http);
    const soapServer = soap.listen(http, {
      path: /^\/(echo|secure)/,
      xml: readFileSync(WSDL_FILE, 'utf8'),
      services: server._services(),
    });
    const expected = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`;
    // Called first for every request, also those of other paths.
    soapServer.authorizeConnection = (req, res): boolean => {
      server.methods.push(req.method ?? '');
      server.httpHeaders = req.headers;
      if (!(req.url ?? '').startsWith('/secure') || req.headers.authorization === expected) {
        return true;
      }
      if (res !== undefined) {
        res.statusCode = 401;
      }
      return false;
    };
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    return server;
  }

  /** The address of the server: `http://127.0.0.1:<port>`. */
  get url(): string {
    return `http://127.0.0.1:${String((this._server.address() as AddressInfo).port)}`;
  }

  /** Stops the server. */
  stop(): Promise<void> {
    this._server.closeAllConnections();
    return new Promise((resolve) => {
      this._server.close(() => {
        resolve();
      });
    });
  }

  private _services(): soap.IServices {
    const remember = (headers: unknown): void => {
      this.soapHeaders = headers;
    };
    return {
      EchoService: {
        EchoPort: {
          Echo: (args: TextArgs, _callback, headers: unknown) => {
            remember(headers);
            return { text: args.text ?? '' };
          },
          ClientFault: (args: TextArgs) => {
            throw fault({
              faultcode: 'soap:Client',
              faultstring: `The text is wrong: ${args.text ?? ''}`,
              detail: { text: args.text ?? '' },
            });
          },
          ServerFault: () => {
            throw fault({ faultcode: 'soap:Server', faultstring: 'The database is down' });
          },
          Secure: (args: TextArgs, _callback, headers: unknown) => {
            const token = (headers as { Security?: { UsernameToken?: Record<string, unknown> } })
              .Security?.UsernameToken;
            const user = textOf(token?.['Username']);
            const password = textOf(token?.['Password']);
            const nonce = textOf(token?.['Nonce']) ?? '';
            const created = textOf(token?.['Created']) ?? '';
            const isValid =
              user === USER &&
              (password === PASSWORD || password === soap.passwordDigest(nonce, created, PASSWORD));
            if (!isValid) {
              throw fault({
                faultcode: 'wsse:FailedAuthentication',
                faultstring: 'The security token could not be authenticated',
              });
            }
            return { text: `${user}:${args.text ?? ''}` };
          },
          Slow: (args: TextArgs, callback?: (data: unknown) => void) => {
            setTimeout(() => callback?.({ text: args.text ?? '' }), 300);
          },
        },
      },
    };
  }
}
