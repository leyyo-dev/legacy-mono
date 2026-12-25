import { createServer, type Server, type Socket } from 'node:net';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  ConfigLoadError,
  connections,
  DeveloperError,
  envSource,
  Logger,
  ServiceUnavailableError,
  transportPolicy,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  legacies,
  LegacyHost,
  LegacyAuthenticationError,
  LegacyConflictError,
  LegacyNotFoundError,
  LegacyQuotaError,
  LegacyRequestError,
  LegacySystemError,
  LegacyTimeoutError,
  LegacyUnavailableError,
} from '@leyyo/legacy';
import { LEGACY_FTP_CONFIG, LegacyFtp, type LegacyFtpOptions } from '@leyyo/legacy-ftp';
import { basicFtp } from '@leyyo/legacy-ftp/sdk';
import { LegacyFtpMemory } from '@leyyo/legacy-ftp/testing';
import { vitestKit } from '@leyyo/test/vitest';

// The server tests run when LEGACY_FTP_HOST is set (ly-ftp: 127.0.0.1, port 32121, leyyo), with
// _PORT, _USER, _PASSWORD, _SECURITY and _ROOT as the server needs; skipped otherwise. They work
// in a folder of their own below the root, which they create and remove.
const env = testTool.envOf('LEGACY_FTP');
const host = env['host'];
const port = env['port'];
const security = env['security'] as LegacyFtpOptions['security'];
const base: LegacyFtpOptions = {
  host: host ?? 'localhost',
  ...(port === undefined ? {} : { port: Number(port) }),
  user: env['user'],
  password: env['password'],
  security,
  root: env['root'],
};
const scope = `leyyo-ftp-${String(process.pid)}`;
const scoped: LegacyFtpOptions = {
  ...base,
  root: base.root === undefined || base.root === '' ? scope : `${base.root}/${scope}`,
};

afterEach(() => {
  legacies.$testReset();
});

describe.skipIf(host === undefined)('FTP server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/legacy-ftp',
    target: 'vsftpd (delfer/alpine-ftp-server)',
    kind: 'container',
  });
  let ftp: LegacyFtp;

  beforeAll(async () => {
    const setup = LegacyFtp.create('setup').configure(base).attach();
    await setup.connect();
    await setup.mkdir(scope);
    await setup.close();
    ftp = LegacyFtp.create('files').configure(scoped).$leyyo.build();
    await ftp.connect();
  }, 30_000);

  afterAll(async () => {
    await ftp.close();
    const setup = LegacyFtp.create('teardown').configure(base).$leyyo.build();
    await setup.connect();
    const clear = async (path: string): Promise<void> => {
      for (const entry of await setup.list(path)) {
        if (entry.type === 'directory') {
          await clear(entry.path);
          await setup.rmdir(entry.path);
        } else {
          await setup.remove(entry.path);
        }
      }
    };
    await clear(scope);
    await setup.rmdir(scope);
    await setup.close();
  }, 30_000);

  describe('files', () => {
    test('[legacy-t46] starts with an empty root; ping answers', async () => {
      await ftp.ping();
      testMatch.same(await ftp.list(), []);
      testMatch.same(await ftp.stat(''), { name: '', path: '', type: 'directory', size: 0 });
    });

    test('[legacy-t47] writes text, bytes and a stream, and reads them back', async () => {
      await ftp.mkdir('in/2026');
      await ftp.write('in/2026/a.txt', 'hello');
      await ftp.write('in/2026/b.bin', new Uint8Array([1, 2, 3]));
      await ftp.write('in/2026/c.txt', Readable.from(['str', 'eam']));
      assert.equal(Buffer.from(await ftp.read('in/2026/a.txt')).toString(), 'hello');
      testMatch.same([...(await ftp.read('in/2026/b.bin'))], [1, 2, 3]);
      assert.equal(await text(await ftp.readStream('in/2026/c.txt')), 'stream');
      const entries = await ftp.list('in/2026');
      testMatch.same(
        entries.map((i) => [i.name, i.path, i.type, i.size]),
        [
          ['a.txt', 'in/2026/a.txt', 'file', 5],
          ['b.bin', 'in/2026/b.bin', 'file', 3],
          ['c.txt', 'in/2026/c.txt', 'file', 6],
        ],
      );
      testMatch.like(await ftp.list('in'), [
        { name: '2026', path: 'in/2026', type: 'directory', size: 0 },
      ]);
    });

    test('[legacy-t48] stat and exists know files, folders and missing paths', async () => {
      await ftp.mkdir('stat');
      await ftp.write('stat/a.txt', 'abc');
      const file = await ftp.stat('stat/a.txt');
      testMatch.like(file, { name: 'a.txt', path: 'stat/a.txt', type: 'file', size: 3 });
      assert.ok(file?.modifiedAt instanceof Date);
      testMatch.like(await ftp.stat('./stat/'), { name: 'stat', type: 'directory' });
      assert.equal(await ftp.stat('stat/missing.txt'), undefined);
      assert.equal(await ftp.stat('missing/a.txt'), undefined);
      assert.equal(await ftp.exists('stat/a.txt'), true);
      assert.equal(await ftp.exists('stat'), true);
      assert.equal(await ftp.exists('stat/missing.txt'), false);
    });

    test('[legacy-t49] write replaces a file (vsftpd renames onto it), or refuses with canOverwrite false', async () => {
      await ftp.write('over.txt', 'one');
      await ftp.write('over.txt', 'two');
      assert.equal(Buffer.from(await ftp.read('over.txt')).toString(), 'two');
      await assert.rejects(
        ftp.write('over.txt', 'three', { canOverwrite: false }),
        LegacyConflictError,
      );
      await ftp.write('fresh.txt', 'new', { canOverwrite: false });
      // No temporary file stays behind.
      testMatch.same(
        (await ftp.list()).map((i) => i.name).filter((i) => i.endsWith('.part')),
        [],
      );
    });

    test('[legacy-t50] renames files and folders; a missing source is not found', async () => {
      await ftp.mkdir('ren');
      await ftp.write('ren/a.txt', 'x');
      await ftp.rename('ren/a.txt', 'ren/b.txt');
      assert.equal(await ftp.exists('ren/a.txt'), false);
      assert.equal(await ftp.exists('ren/b.txt'), true);
      await ftp.rename('ren', 'ren2');
      assert.equal(await ftp.exists('ren2/b.txt'), true);
      await assert.rejects(ftp.rename('ren/missing', 'ren/x'), LegacyNotFoundError);
      await assert.rejects(ftp.rename('ren2/b.txt', 'nope/b.txt'), LegacyNotFoundError);
    });

    test('[legacy-t51] remove and rmdir ignore missing items and refuse the wrong ones', async () => {
      await ftp.mkdir('rm/sub');
      await ftp.write('rm/a.txt', 'x');
      await assert.rejects(ftp.remove('rm/sub'), LegacyConflictError);
      await assert.rejects(ftp.rmdir('rm'), LegacyConflictError);
      await ftp.remove('rm/a.txt');
      await ftp.remove('rm/a.txt');
      await ftp.rmdir('rm/sub');
      await ftp.rmdir('rm/sub');
      await ftp.rmdir('rm');
      assert.equal(await ftp.exists('rm'), false);
    });

    test('[legacy-t52] mkdir is idempotent and refuses a file in the way', async () => {
      await ftp.mkdir('mk/a/b');
      await ftp.mkdir('mk/a/b');
      await ftp.write('mk/file', 'x');
      await assert.rejects(ftp.mkdir('mk/file/c'), LegacyConflictError);
    });

    test('[legacy-t53] missing files and folders are not found', async () => {
      await assert.rejects(ftp.read('missing.txt'), LegacyNotFoundError);
      await assert.rejects(ftp.readStream('missing.txt'), LegacyNotFoundError);
      await assert.rejects(ftp.list('missing'), LegacyNotFoundError);
      await assert.rejects(ftp.write('missing/a.txt', 'x'), LegacyNotFoundError);
    });

    test('[legacy-t54] runs operations called together one after another', async () => {
      await ftp.mkdir('many');
      const names = Array.from({ length: 12 }, (_, i) => `many/${String(i)}.txt`);
      await Promise.all(names.map((i) => ftp.write(i, i)));
      const read = await Promise.all(names.map(async (i) => Buffer.from(await ftp.read(i))));
      testMatch.same(
        read.map((i) => i.toString()),
        names,
      );
      assert.equal((await ftp.list('many')).length, 12);
    });

    test('[legacy-t55] connects again after the control connection dropped', async () => {
      ftp.native.close();
      assert.equal(ftp.native.closed, true);
      assert.equal(await ftp.exists('many'), true);
      assert.equal(ftp.native.closed, false);
    });

    test('[legacy-t56] a stream destroyed early frees the connection for the next operation', async () => {
      await ftp.write('big.bin', new Uint8Array(2 * 1024 * 1024));
      const stream = await ftp.readStream('big.bin');
      stream.destroy();
      assert.equal(await ftp.exists('big.bin'), true);
    });

    test('[legacy-t57] a stream nobody reads is destroyed after downloadIdleTimeoutMs and frees the connection', async () => {
      const unread = LegacyFtp.create('unread')
        .configure({ ...scoped, downloadIdleTimeoutMs: 200 })
        .$leyyo.build();
      await unread.connect();
      try {
        const stream = await unread.readStream('big.bin');
        await vi.waitFor(() => {
          assert.equal(stream.destroyed, true);
        });
        const error = await testTool.rejectionOf(text(stream));
        assert.ok(error instanceof LegacyTimeoutError);
        testMatch.like(error.params, { connection: 'unread', op: 'read-stream' });
        assert.equal(await unread.exists('big.bin'), true);
        assert.equal((await unread.read('big.bin')).length, 2 * 1024 * 1024);
      } finally {
        await unread.close();
      }
    }, 30_000);
  });

  describe('connecting', () => {
    test('[legacy-t58] a missing root is not found when it opens', async () => {
      const ftp = LegacyFtp.create('no-root')
        .configure({ ...base, root: `${scoped.root ?? ''}/missing` })
        .attach();
      await assert.rejects(ftp.connect(), LegacyNotFoundError);
    });

    test('[legacy-t59] a wrong password is an authentication error', async () => {
      const ftp = LegacyFtp.create('wrong')
        .configure({ ...base, password: 'wrong' })
        .attach();
      await assert.rejects(ftp.connect(), LegacyAuthenticationError);
    }, 15_000);

    test('[legacy-t60] a closed connection runs nothing', async () => {
      const ftp = LegacyFtp.create('closing').configure(scoped).attach();
      await ftp.connect();
      await ftp.close();
      await assert.rejects(ftp.list(), LegacyUnavailableError);
    });
  });
});

describe('FTP without a server', () => {
  // The driver loads basic-ftp on its first open (a refused one here); the errors of the library
  // that the mapping tests create exist for the driver from then on.
  beforeAll(async () => {
    const loader = LegacyFtp.create('library-load')
      .configure({ host: '127.0.0.1', port: 1 })
      .attach();
    await loader.connect().catch(() => undefined);
    legacies.$testReset();
  });

  let silent: Server;
  let silentPort = 0;
  const sockets = new Set<Socket>();

  beforeAll(async () => {
    // Accepts connections and never answers.
    silent = createServer((socket) => sockets.add(socket));
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const address = silent.address();
    silentPort = typeof address === 'object' && address !== null ? address.port : 0;
  });

  afterAll(async () => {
    for (const socket of sockets) {
      socket.destroy();
    }
    await new Promise((resolve) => silent.close(resolve));
  });

  test('[legacy-t61] paths with .. and the root where an item is needed are request errors', async () => {
    const ftp = LegacyFtp.create('paths').configure({ host: 'localhost' }).attach();
    for (const call of [
      () => ftp.list('../up'),
      () => ftp.stat('a/../../b'),
      () => ftp.read(''),
      () => ftp.write('/', 'x'),
      () => ftp.rmdir('.'),
    ]) {
      assert.throws(call, LegacyRequestError);
    }
    await assert.rejects(ftp.list('a'), LegacyUnavailableError);
  });

  test('[legacy-t255] a client given up at the deadline of the open is closed and never moves the root of the live one', async () => {
    const proto = basicFtp.Client.prototype;
    const gate = Promise.withResolvers<undefined>();
    const clients: unknown[] = [];
    vi.spyOn(proto, 'access').mockImplementation(async function (this: unknown) {
      clients.push(this);
      if (clients.length === 1) {
        await gate.promise;
      }
      return { code: 230, message: 'in' };
    });
    vi.spyOn(proto, 'pwd').mockImplementation(function (this: unknown) {
      return Promise.resolve(this === clients[0] ? '/late' : '/live');
    });
    const close = vi.spyOn(proto, 'close').mockImplementation(() => undefined);
    vi.spyOn(proto, 'closed', 'get').mockReturnValue(false);
    const remove = vi.spyOn(proto, 'remove').mockResolvedValue({ code: 250, message: 'removed' });
    const ftp = LegacyFtp.create('given-up').configure({ host: 'localhost' }).attach();
    try {
      const controller = new AbortController();
      const opening = testTool.rejectionOf(ftp.connect(controller.signal));
      await vi.waitFor(() => {
        assert.equal(clients.length, 1);
      });
      controller.abort();
      assert.ok((await opening) instanceof LegacyUnavailableError);
      await ftp.connect();
      gate.resolve(undefined);
      await testTool.settle(10);
      assert.ok(close.mock.contexts.includes(clients[0]));
      await ftp.remove('a.txt');
      assert.equal(remove.mock.calls[0]?.[0], '/live/a.txt');
    } finally {
      await ftp.close();
      vi.restoreAllMocks();
    }
  });

  describe('replacing a file on a server that refuses a rename onto it', () => {
    /** A refused reply of the server. */
    const refusal = (code: number): Error =>
      new basicFtp.FTPError({ code, message: `${String(code)} refused` });

    /**
     * A server in memory with `a.txt`; `refuse` says which renames it refuses (or drops the
     * connection on, with an error of its own).
     */
    const serve = (
      refuse: (from: string, to: string, files: ReadonlyMap<string, string>) => Error | undefined,
    ): Map<string, string> => {
      const files = new Map([['/a.txt', 'old']]);
      const proto = basicFtp.Client.prototype;
      const done = { code: 250, message: 'done' };
      vi.spyOn(proto, 'access').mockResolvedValue({ code: 230, message: 'in' });
      vi.spyOn(proto, 'pwd').mockResolvedValue('/');
      vi.spyOn(proto, 'closed', 'get').mockReturnValue(false);
      vi.spyOn(proto, 'lastMod').mockResolvedValue(new Date(0));
      vi.spyOn(proto, 'size').mockImplementation((path) => {
        const body = files.get(path);
        return body === undefined ? Promise.reject(refusal(550)) : Promise.resolve(body.length);
      });
      vi.spyOn(proto, 'uploadFrom').mockImplementation(async (source, path) => {
        files.set(path, await text(source as Readable));
        return done;
      });
      vi.spyOn(proto, 'remove').mockImplementation((path) => {
        files.delete(path);
        return Promise.resolve(done);
      });
      vi.spyOn(proto, 'rename').mockImplementation((from, to) => {
        const error = refuse(from, to, files);
        if (error !== undefined) {
          return Promise.reject(error);
        }
        files.set(to, files.get(from) ?? '');
        files.delete(from);
        return Promise.resolve(done);
      });
      return files;
    };

    afterEach(() => {
      vi.restoreAllMocks();
    });

    const open = async (): Promise<LegacyFtp> => {
      const ftp = LegacyFtp.create('replace').configure({ host: 'localhost' }).attach();
      await ftp.connect();
      return ftp;
    };

    test('[legacy-t265] without the right to rename onto or away from a name, the old file stays and only the temporary one goes', async () => {
      const files = serve(() => refusal(550));
      const ftp = await open();
      assert.ok((await testTool.rejectionOf(ftp.write('a.txt', 'new'))) instanceof Error);
      testMatch.same([...files], [['/a.txt', 'old']]);
      await ftp.close();
    });

    test('[legacy-t266] the old file is moved away, and back when the new one cannot take its place', async () => {
      let isRefused = true;
      const files = serve((from, to, all) =>
        all.has(to) || (isRefused && from.endsWith('.part')) ? refusal(550) : undefined,
      );
      const ftp = await open();
      assert.ok((await testTool.rejectionOf(ftp.write('a.txt', 'new'))) instanceof Error);
      testMatch.same([...files], [['/a.txt', 'old']]);
      isRefused = false;
      await ftp.write('a.txt', 'new');
      testMatch.same([...files], [['/a.txt', 'new']]);
      await ftp.close();
    });

    test('[legacy-t280] another writer replacing the same file at once: the write goes on or is a conflict, never a missing file', async () => {
      // The other writer moved the old file away before this one could.
      let files = serve((from, to, all) => {
        if (from === '/a.txt') {
          files.delete('/a.txt');
        }
        return all.has(to) || !all.has(from) ? refusal(550) : undefined;
      });
      const ftp = await open();
      await ftp.write('a.txt', 'new');
      testMatch.same([...files], [['/a.txt', 'new']]);
      const isTaken = (to: string): Error | undefined => (files.has(to) ? refusal(550) : undefined);
      for (const refuse of [
        // It put its own file in place before this one moved the old one away ...
        (from: string, to: string): Error | undefined => {
          if (from === '/a.txt') {
            files.set('/a.txt', 'theirs');
            return refusal(550);
          }
          return isTaken(to);
        },
        // ... or right after.
        (from: string, to: string): Error | undefined => {
          if (from.endsWith('.part') && !files.has('/a.txt')) {
            files.set('/a.txt', 'theirs');
          }
          return isTaken(to);
        },
      ]) {
        files = serve(refuse);
        const error = await testTool.rejectionOf(ftp.write('a.txt', 'new'));
        assert.ok(error instanceof LegacyConflictError);
        testMatch.same([...files], [['/a.txt', 'theirs']]);
      }
      await ftp.close();
    });

    test('[legacy-t267] when neither can take the name, both contents stay and the log says where', async () => {
      const error = vi.fn();
      const loggers = Logger.prototype as unknown as Record<'error', unknown>;
      vi.spyOn(loggers, 'error', 'get').mockReturnValue(error);
      const files = serve((_from, to, all) =>
        all.has(to) || !to.endsWith('.bak') ? refusal(550) : undefined,
      );
      const ftp = await open();
      assert.ok((await testTool.rejectionOf(ftp.write('a.txt', 'new'))) instanceof Error);
      const names = [...files.keys()];
      const old = names.find((n) => n.endsWith('.bak'));
      const fresh = names.find((n) => n.endsWith('.part'));
      testMatch.same([files.get(old ?? ''), files.get(fresh ?? '')], ['old', 'new']);
      assert.equal(error.mock.calls.length, 1);
      testMatch.like(error.mock.calls[0]?.[2], { path: '/a.txt', old, new: fresh });
      await ftp.close();
    });
  });

  test('[legacy-t257] a .. between backslashes is refused too: a Windows server reads it as a folder', async () => {
    const ftp = LegacyFtp.create('windows').configure({ host: 'localhost' }).attach();
    for (const path of ['x\\..\\..\\secret.txt', '..\\secret.txt', 'a/..\\b', 'a\\../b', 'a\\..']) {
      assert.throws(() => ftp.read(path), LegacyRequestError, path);
      assert.throws(() => ftp.remove(path), LegacyRequestError, path);
    }
    // A backslash is part of a name on a POSIX server: only the .. is refused.
    await assert.rejects(ftp.read('a\\b..txt'), LegacyUnavailableError);
  });

  test('[legacy-t62] maps FTP replies, socket errors and dropped connections', () => {
    const ftp = LegacyFtp.create('errors').configure({ host: 'localhost' }).attach();
    const reply = (code: number): Error => new basicFtp.FTPError({ code, message: String(code) });
    const socket = (code: string): Error => Object.assign(new Error(code), { code });
    const cases: [Error, abstract new (...args: never[]) => object][] = [
      [reply(530), LegacyAuthenticationError],
      [reply(550), LegacyNotFoundError],
      [reply(421), LegacyUnavailableError],
      [reply(425), LegacyTimeoutError],
      [reply(426), LegacyTimeoutError],
      [reply(452), LegacyQuotaError],
      [reply(552), LegacyQuotaError],
      [reply(501), LegacyRequestError],
      [reply(502), LegacyRequestError],
      [reply(504), LegacyRequestError],
      [reply(450), LegacyTimeoutError],
      [reply(451), LegacyTimeoutError],
      [reply(500), LegacySystemError],
      [socket('ECONNREFUSED'), LegacyUnavailableError],
      [socket('ECONNRESET'), LegacyUnavailableError],
      [new Error('Timeout (control socket)'), LegacyTimeoutError],
      [new Error('Timeout (data socket)'), LegacyTimeoutError],
      [new Error('Server closed connection unexpectedly.'), LegacyUnavailableError],
      [new Error('Client is closed because x'), LegacyUnavailableError],
      [new Error('other'), LegacySystemError],
    ];
    for (const [error, cls] of cases) {
      assert.ok(ftp.mapError(error) instanceof cls, error.message);
    }
  });

  test('[legacy-t63] a refused connection is unavailable', async () => {
    const ftp = LegacyFtp.create('refused').configure({ host: '127.0.0.1', port: 1 }).attach();
    await assert.rejects(ftp.connect(), LegacyUnavailableError);
    assert.equal(ftp.isConnected, false);
  });

  test('[legacy-t64] connectTimeoutMs limits a server that never answers', async () => {
    const ftp = LegacyFtp.create('silent')
      .configure({ host: '127.0.0.1', port: silentPort, connectTimeoutMs: 200 })
      .attach();
    const startedAt = Date.now();
    await assert.rejects(ftp.connect(), LegacyUnavailableError);
    assert.ok(Date.now() - startedAt < 5000);
  });

  test('[legacy-t65] a timeoutMs limits a server that never answers too', async () => {
    const ftp = LegacyFtp.create('silent-op')
      .configure({ host: '127.0.0.1', port: silentPort, timeoutMs: 200 })
      .native({ maxListingBytes: 1024 })
      .attach();
    await assert.rejects(ftp.connect(), LegacyUnavailableError);
  });

  test('[legacy-t66] an absolute path is refused like SFTP refuses it, as a request error', () => {
    const ftp = LegacyFtp.create('absolute').configure({ host: 'localhost' }).attach();
    for (const call of [
      () => ftp.list('/'),
      () => ftp.read('/etc/passwd'),
      () => ftp.write('/a.txt', 'x'),
      () => ftp.rename('a.txt', '/b.txt'),
    ]) {
      assert.throws(call, LegacyRequestError);
    }
    let error: unknown;
    try {
      void ftp.read('/etc/passwd');
    } catch (e) {
      error = e;
    }
    testMatch.like((error as LegacyRequestError).params, {
      connection: 'absolute',
      op: 'read',
      path: '/etc/passwd',
    });
  });

  test('[legacy-t67] a failed data connection (425, 426) fails that transfer only; 421 marks the connection down', () => {
    const ftp = LegacyFtp.create('data').configure({ host: 'localhost' }).attach();
    const reply = (code: number): Error => new basicFtp.FTPError({ code, message: String(code) });
    for (const code of [425, 426]) {
      const mapped = ftp.mapError(reply(code));
      assert.ok(mapped instanceof LegacyTimeoutError, String(code));
      assert.ok(!(mapped instanceof ServiceUnavailableError), String(code));
    }
    assert.ok(ftp.mapError(reply(421)) instanceof LegacyUnavailableError);
  });

  test('[legacy-t68] an idle timeout of a socket or a temporary reply (450, 451) fails that operation only', () => {
    const ftp = LegacyFtp.create('idle').configure({ host: 'localhost' }).attach();
    const reply = (code: number): Error => new basicFtp.FTPError({ code, message: String(code) });
    for (const error of [
      new Error('Timeout (control socket)'),
      new Error('Timeout (data socket)'),
      reply(450),
      reply(451),
    ]) {
      const mapped = ftp.mapError(error);
      assert.ok(mapped instanceof LegacyTimeoutError, error.message);
      assert.ok(!(mapped instanceof ServiceUnavailableError), error.message);
    }
  });

  test('[legacy-t69] a temporary file a dropped upload left is removed after the next login', async () => {
    // A control connection that logs in and answers every command; it keeps what it was sent.
    const commands: string[] = [];
    const server = createServer((socket) => {
      sockets.add(socket);
      // The client drops the connection on purpose; a reset is expected, not a failure.
      socket.on('error', () => undefined);
      socket.write('220 ready\r\n');
      let buffer = '';
      socket.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          commands.push(line);
          const verb = line.split(' ')[0]?.toUpperCase();
          const answer =
            verb === 'USER'
              ? '331 password'
              : verb === 'PASS'
                ? '230 in'
                : verb === 'PWD'
                  ? '257 "/"'
                  : verb === 'FEAT'
                    ? '211 end'
                    : verb === 'DELE'
                      ? '250 removed'
                      : '200 ok';
          socket.write(`${answer}\r\n`);
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const serverPort = typeof address === 'object' && address !== null ? address.port : 0;
    // The upload drops the control connection, as a network failure in the middle would.
    const upload = vi.spyOn(basicFtp.Client.prototype, 'uploadFrom').mockImplementation(function (
      this: InstanceType<typeof basicFtp.Client>,
    ) {
      this.close();
      return Promise.reject(new Error('Server closed connection unexpectedly.'));
    });
    const ftp = LegacyFtp.create('leftover')
      .configure({ host: '127.0.0.1', port: serverPort, user: 'u', password: 'p' })
      .attach();
    try {
      await ftp.connect();
      await assert.rejects(ftp.write('a.txt', 'x'), LegacyUnavailableError);
      const temp = upload.mock.calls[0]?.[1];
      assert.match(temp ?? '', /^\/\.a\.txt\.[0-9a-f]{8}\.part$/);
      testMatch.same(
        commands.filter((c) => c.startsWith('DELE')),
        [],
      );
      await ftp.remove('b.txt');
      testMatch.same(
        commands.filter((c) => c.startsWith('DELE')),
        [`DELE ${String(temp)}`, 'DELE /b.txt'],
      );
    } finally {
      await ftp.close();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('transport policy (common-1660)', () => {
  afterEach(() => {
    config.$testReset();
    transportPolicy.$testReset();
    vi.restoreAllMocks();
  });

  /** Loads a config of `environment` with `values`. */
  const load = (environment: string, values: Record<string, string> = {}): void => {
    config.load({ sources: [testTool.source({ DEPLOY_ENV: environment, ...values })] });
  };

  /** Records what basic-ftp is asked to connect with; no server is reached. */
  const recordAccess = (): unknown[] => {
    const given: unknown[] = [];
    vi.spyOn(basicFtp.Client.prototype, 'access').mockImplementation((options) => {
      given.push(options);
      return Promise.reject(new Error('no server in this test'));
    });
    return given;
  };

  test('[legacy-t215] without security, basic-ftp gets explicit FTPS off loopback and plain FTP on loopback', async () => {
    load('test');
    const given = recordAccess();
    for (const [name, host] of [
      ['remote', 'ftp.bank.example'],
      ['local', '127.0.0.1'],
    ] as const) {
      const ftp = LegacyFtp.create(name).configure({ host, user: 'u', password: 'p' }).attach();
      await assert.rejects(ftp.connect());
    }
    testMatch.like(given, [
      { host: 'ftp.bank.example', port: 21, secure: true },
      { host: '127.0.0.1', port: 21, secure: false },
    ]);
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[legacy-t233] an exception never changes the default: without security a server off loopback still gets explicit FTPS', async () => {
    load('production');
    const given = recordAccess();
    const ftp = LegacyFtp.create('excepted-default')
      .configure({
        host: 'ftp.bank.example',
        user: 'u',
        password: 'p',
        insecure: { reason: 'bank line on a closed network' },
      })
      .attach();
    await assert.rejects(ftp.connect());
    testMatch.like(given, [{ host: 'ftp.bank.example', port: 21, secure: true }]);
  });

  test('[legacy-t216] off loopback plain FTP or unverified FTPS is refused in production; an exception lets it through', async () => {
    load('production');
    const given = recordAccess();
    for (const [name, security, secureOptions, tls] of [
      ['plain', 'none', undefined, 'none'],
      ['unchecked', 'implicit', { rejectUnauthorized: false }, 'unverified'],
    ] as const) {
      const ftp = LegacyFtp.create(name)
        .configure({ host: 'ftp.bank.example', password: 'p', security })
        .native(secureOptions === undefined ? {} : { secureOptions })
        .attach();
      const error = await testTool.rejectionOf(ftp.connect());
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.core.transport.refused');
      testMatch.like(error.params, { kind: 'ftp', name, tls, hasCredentials: true });
    }
    assert.equal(given.length, 0);
    const verified = LegacyFtp.create('verified')
      .configure({ host: 'ftp.bank.example', security: 'implicit' })
      .native({ secureOptions: { ca: 'a private CA' } })
      .attach();
    await assert.rejects(verified.connect(), LegacySystemError);
    const excepted = LegacyFtp.create('excepted')
      .configure({
        host: 'ftp.bank.example',
        password: 'p',
        security: 'none',
        insecure: { reason: 'bank line on a closed network' },
      })
      .attach();
    await assert.rejects(excepted.connect(), LegacySystemError);
    testMatch.like(given, [{ secure: 'implicit', port: 990 }, { secure: false }]);
    testMatch.like(transportPolicy.exceptions(), [
      {
        kind: 'ftp',
        name: 'excepted',
        address: 'ftp.bank.example:21',
        tls: 'none',
        reason: 'bank line on a closed network',
      },
    ]);
  });

  test('[legacy-t217] LEGACY_FTP_INSECURE_REASON is the exception of the config; a blank reason is refused in production', async () => {
    load('production', {
      LEGACY_FTP_HOST: 'ftp.bank.example',
      LEGACY_FTP_SECURITY: 'none',
      LEGACY_FTP_INSECURE_REASON: 'bank line on a closed network',
    });
    recordAccess();
    const ftp = LegacyFtp.create().configure(LEGACY_FTP_CONFIG).attach();
    testMatch.like(ftp.$leyyo.options(), { insecure: { reason: 'bank line on a closed network' } });
    await assert.rejects(ftp.connect(), LegacySystemError);
    testMatch.like(transportPolicy.exceptions(), [{ kind: 'ftp', name: 'main', tls: 'none' }]);
    const blank = LegacyFtp.create('blank')
      .configure({ host: 'ftp.bank.example', security: 'none', insecure: { reason: '' } })
      .attach();
    const error = await testTool.rejectionOf(blank.connect());
    assert.equal((error as DeveloperError).code, 'leyyo.core.transport.no-reason');
  });
});

describe('config', () => {
  afterEach(() => {
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[legacy-t70] the main connection reads LEGACY_FTP_*, another name its own keys', () => {
    vi.stubEnv('LEGACY_FTP_HOST', 'ftp.example.com');
    vi.stubEnv('LEGACY_FTP_PORT', '2121');
    vi.stubEnv('LEGACY_FTP_USER', 'ada');
    vi.stubEnv('LEGACY_FTP_PASSWORD', 'secret');
    vi.stubEnv('LEGACY_FTP_ROOT', '/data/in');
    vi.stubEnv('LEGACY_FTP_CONNECT_TIMEOUT_MS', '5000');
    vi.stubEnv('LEGACY_FTP_TIMEOUT_MS', '20000');
    vi.stubEnv('LEGACY_FTP_BANK_HOST', 'bank.example.com');
    vi.stubEnv('LEGACY_FTP_BANK_SECURITY', 'implicit');
    const main = LegacyFtp.create().configure(LEGACY_FTP_CONFIG).attach();
    const bank = LegacyFtp.create('bank').configure(LEGACY_FTP_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(main.$leyyo.options(), {
      host: 'ftp.example.com',
      port: 2121,
      user: 'ada',
      password: 'secret',
      root: '/data/in',
      connectTimeoutMs: 5000,
      timeoutMs: 20000,
    });
    testMatch.like(bank.$leyyo.options(), { host: 'bank.example.com', security: 'implicit' });
    assert.equal(bank.$leyyo.options().user, undefined);
  });

  test('[legacy-t71] the security of the config is checked against its literal', async () => {
    vi.stubEnv('LEGACY_FTP_HOST', 'ftp.example.com');
    vi.stubEnv('LEGACY_FTP_SECURITY', 'sometimes');
    const ftp = LegacyFtp.create().configure(LEGACY_FTP_CONFIG).attach();
    config.load({ sources: [envSource()] });
    await assert.rejects(ftp.connect(), ConfigLoadError);
  });

  test('[legacy-t210] LEGACY_FTP_EAGER makes a connection eager; the memory double opens at start by default', async () => {
    vi.stubEnv('LEGACY_FTP_HOST', 'ftp.example.com');
    vi.stubEnv('LEGACY_FTP_EAGER', 'true');
    vi.stubEnv('LEGACY_FTP_LAZY_HOST', 'ftp.example.com');
    const eager = LegacyFtp.create().configure(LEGACY_FTP_CONFIG).attach();
    const lazy = LegacyFtp.create('lazy').configure(LEGACY_FTP_CONFIG).attach();
    const memory = LegacyFtpMemory.create('memory').configure({ host: 'memory' }).attach();
    const held = LegacyFtpMemory.create('held')
      .configure({ host: 'memory', eager: false })
      .attach();
    config.load({ sources: [envSource()] });
    assert.equal(eager.$leyyo.isEager(), true);
    assert.equal(lazy.$leyyo.isEager(), false);
    assert.equal(memory.$leyyo.isEager(), true);
    assert.equal(held.$leyyo.isEager(), false);
    // The FTP connections are left out of the start here: no server is asked.
    legacies.$testReset();
    const opened = LegacyFtpMemory.create('memory').configure({ host: 'memory' }).attach();
    const idle = LegacyFtpMemory.create('held')
      .configure({ host: 'memory', eager: false })
      .attach();
    const host = new LegacyHost();
    await host.connect();
    assert.equal(opened.isConnected, true);
    assert.equal(idle.isConnected, false);
    assert.equal(connections.find('legacy', 'held')?.isIdle, true);
    await host.close();
    connections.$testReset();
  });
});
