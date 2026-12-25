import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';

/**
 * A TCP proxy in front of a test server that holds its first connection until `release`, as a
 * server that hangs while a connection opens; the later ones pass at once.
 */
export class StalledProxy {
  private readonly _server: Server;
  private readonly _sockets = new Set<Socket>();
  private readonly _gate = Promise.withResolvers<undefined>();
  private _accepted = 0;

  private constructor(target: number) {
    this._server = createServer((socket) => {
      const isFirst = this._accepted++ === 0;
      this._track(socket);
      const pipe = (): void => {
        const upstream = connect(target, '127.0.0.1');
        this._track(upstream);
        socket.on('close', () => upstream.destroy());
        upstream.on('close', () => socket.destroy());
        socket.pipe(upstream).pipe(socket);
      };
      if (isFirst) {
        void this._gate.promise.then(pipe);
      } else {
        pipe();
      }
    });
  }

  /** Starts a proxy of the server on the port `target` of localhost. */
  static async start(target: number): Promise<StalledProxy> {
    const proxy = new StalledProxy(target);
    await new Promise<void>((resolve) => proxy._server.listen(0, '127.0.0.1', resolve));
    return proxy;
  }

  get port(): number {
    return (this._server.address() as AddressInfo).port;
  }

  /** How many connections it took. */
  get accepted(): number {
    return this._accepted;
  }

  /** Lets the first connection through. */
  release(): void {
    this._gate.resolve(undefined);
  }

  async stop(): Promise<void> {
    for (const socket of this._sockets) {
      socket.destroy();
    }
    await new Promise((resolve) => this._server.close(resolve));
  }

  private _track(socket: Socket): void {
    this._sockets.add(socket);
    // A side that goes away on purpose resets the other one.
    socket.on('error', () => undefined);
    socket.on('close', () => this._sockets.delete(socket));
  }
}
