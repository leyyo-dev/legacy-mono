import { readFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { TLSSocket } from 'node:tls';

const KEY = readFileSync(new URL('fixtures/key.pem', import.meta.url), 'utf8');

/** The self-signed certificate of the server (test/fixtures); the client takes it as its CA. */
export const CERT = readFileSync(new URL('fixtures/cert.pem', import.meta.url), 'utf8');

/** The protocol operations the server knows, with the tag of its answer (RFC 4511). */
const ANSWERS: Readonly<Record<number, number>> = {
  // Bind, search (an empty result) and the extended operation of StartTLS.
  0x60: 0x61,
  0x63: 0x65,
  0x77: 0x78,
};

/**
 * An LDAP server in the process that takes StartTLS, every bind and every search (without a
 * result), and closes its connections when told.
 */
export class StartTlsServer {
  /** The tags of the operations it got, in order; those before StartTLS came in plain text. */
  readonly operations: number[] = [];
  /** Whether searches stay without an answer. */
  isSilent = false;
  /** Whether it says yes to StartTLS and then never shakes hands. */
  isDeaf = false;
  private readonly _server: Server;
  private readonly _sockets = new Set<Socket>();

  private constructor() {
    this._server = createServer((socket) => {
      this._serve(socket);
    });
  }

  static async start(): Promise<StartTlsServer> {
    const server = new StartTlsServer();
    await new Promise<void>((resolve) => server._server.listen(0, '127.0.0.1', resolve));
    return server;
  }

  get url(): string {
    return `ldap://127.0.0.1:${String((this._server.address() as AddressInfo).port)}`;
  }

  /** How many connections are open. */
  get connections(): number {
    return this._sockets.size;
  }

  /** Closes every connection, as a directory does with idle ones. */
  drop(): void {
    for (const socket of this._sockets) {
      socket.end();
    }
  }

  async stop(): Promise<void> {
    for (const socket of this._sockets) {
      socket.destroy();
    }
    await new Promise((resolve) => this._server.close(resolve));
  }

  private _serve(socket: Socket): void {
    this._sockets.add(socket);
    socket.on('close', () => this._sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.on('data', (data: Buffer) => {
      // The messages of these tests are short: one length byte, then the message id, then the tag.
      const idLength = data[3] ?? 0;
      const tag = data[4 + idLength] ?? 0;
      this.operations.push(tag);
      const answer = ANSWERS[tag];
      if (answer === undefined || (this.isSilent && tag === 0x63)) {
        return;
      }
      const id = data.subarray(2, 4 + idLength);
      const result = Buffer.from([answer, 7, 0x0a, 1, 0, 4, 0, 4, 0]);
      socket.write(Buffer.concat([Buffer.from([0x30, id.length + result.length]), id, result]));
      if (tag === 0x77) {
        socket.removeAllListeners('data');
        if (this.isDeaf) {
          return;
        }
        this._sockets.delete(socket);
        this._serve(new TLSSocket(socket, { isServer: true, key: KEY, cert: CERT }));
      }
    });
  }
}
