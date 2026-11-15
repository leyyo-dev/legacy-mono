import { createServer, type Server, type Socket } from 'node:net';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { config, ConfigLoadError, envSource, ServiceUnavailableError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  legacies,
  LegacyAuthenticationError,
  LegacyConflictError,
  LegacyNotFoundError,
  LegacyQuotaError,
  LegacyRequestError,
  LegacySystemError,
  LegacyTimeoutError,
  LegacyUnavailableError,
} from '@leyyo/legacy';
import { basicFtp, LEGACY_FTP_CONFIG, LegacyFtp, type LegacyFtpOptions } from '@leyyo/legacy-ftp';

// The server tests run when LEGACY_FTP_HOST is set (my-ftp: 127.0.0.1, port 2121, yelmer), with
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

describe.skipIf(host === undefined)('[2] FTP server', () => {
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

  describe('[2.1] files', () => {
    it('[2.1.1] starts with an empty root; ping answers', async () => {
      await ftp.ping();
      expect(await ftp.list()).toEqual([]);
      expect(await ftp.stat('')).toEqual({ name: '', path: '', type: 'directory', size: 0 });
    });

    it('[2.1.2] writes text, bytes and a stream, and reads them back', async () => {
      await ftp.mkdir('in/2026');
      await ftp.write('in/2026/a.txt', 'hello');
      await ftp.write('in/2026/b.bin', new Uint8Array([1, 2, 3]));
      await ftp.write('in/2026/c.txt', Readable.from(['str', 'eam']));
      expect(Buffer.from(await ftp.read('in/2026/a.txt')).toString()).toBe('hello');
      expect([...(await ftp.read('in/2026/b.bin'))]).toEqual([1, 2, 3]);
      expect(await text(await ftp.readStream('in/2026/c.txt'))).toBe('stream');
      const entries = await ftp.list('in/2026');
      expect(entries.map((i) => [i.name, i.path, i.type, i.size])).toEqual([
        ['a.txt', 'in/2026/a.txt', 'file', 5],
        ['b.bin', 'in/2026/b.bin', 'file', 3],
        ['c.txt', 'in/2026/c.txt', 'file', 6],
      ]);
      expect(await ftp.list('in')).toMatchObject([
        { name: '2026', path: 'in/2026', type: 'directory', size: 0 },
      ]);
    });

    it('[2.1.3] stat and exists know files, folders and missing paths', async () => {
      await ftp.mkdir('stat');
      await ftp.write('stat/a.txt', 'abc');
      const file = await ftp.stat('stat/a.txt');
      expect(file).toMatchObject({ name: 'a.txt', path: 'stat/a.txt', type: 'file', size: 3 });
      expect(file?.modifiedAt).toBeInstanceOf(Date);
      expect(await ftp.stat('./stat/')).toMatchObject({ name: 'stat', type: 'directory' });
      expect(await ftp.stat('stat/missing.txt')).toBeUndefined();
      expect(await ftp.stat('missing/a.txt')).toBeUndefined();
      expect(await ftp.exists('stat/a.txt')).toBe(true);
      expect(await ftp.exists('stat')).toBe(true);
      expect(await ftp.exists('stat/missing.txt')).toBe(false);
    });

    it('[2.1.4] write replaces a file (vsftpd renames onto it), or refuses with canOverwrite false', async () => {
      await ftp.write('over.txt', 'one');
      await ftp.write('over.txt', 'two');
      expect(Buffer.from(await ftp.read('over.txt')).toString()).toBe('two');
      await expect(ftp.write('over.txt', 'three', { canOverwrite: false })).rejects.toThrow(
        LegacyConflictError,
      );
      await ftp.write('fresh.txt', 'new', { canOverwrite: false });
      // No temporary file stays behind.
      expect((await ftp.list()).map((i) => i.name).filter((i) => i.endsWith('.part'))).toEqual([]);
    });

    it('[2.1.5] renames files and folders; a missing source is not found', async () => {
      await ftp.mkdir('ren');
      await ftp.write('ren/a.txt', 'x');
      await ftp.rename('ren/a.txt', 'ren/b.txt');
      expect(await ftp.exists('ren/a.txt')).toBe(false);
      expect(await ftp.exists('ren/b.txt')).toBe(true);
      await ftp.rename('ren', 'ren2');
      expect(await ftp.exists('ren2/b.txt')).toBe(true);
      await expect(ftp.rename('ren/missing', 'ren/x')).rejects.toThrow(LegacyNotFoundError);
      await expect(ftp.rename('ren2/b.txt', 'nope/b.txt')).rejects.toThrow(LegacyNotFoundError);
    });

    it('[2.1.6] remove and rmdir ignore missing items and refuse the wrong ones', async () => {
      await ftp.mkdir('rm/sub');
      await ftp.write('rm/a.txt', 'x');
      await expect(ftp.remove('rm/sub')).rejects.toThrow(LegacyConflictError);
      await expect(ftp.rmdir('rm')).rejects.toThrow(LegacyConflictError);
      await ftp.remove('rm/a.txt');
      await ftp.remove('rm/a.txt');
      await ftp.rmdir('rm/sub');
      await ftp.rmdir('rm/sub');
      await ftp.rmdir('rm');
      expect(await ftp.exists('rm')).toBe(false);
    });

    it('[2.1.7] mkdir is idempotent and refuses a file in the way', async () => {
      await ftp.mkdir('mk/a/b');
      await ftp.mkdir('mk/a/b');
      await ftp.write('mk/file', 'x');
      await expect(ftp.mkdir('mk/file/c')).rejects.toThrow(LegacyConflictError);
    });

    it('[2.1.8] missing files and folders are not found', async () => {
      await expect(ftp.read('missing.txt')).rejects.toThrow(LegacyNotFoundError);
      await expect(ftp.readStream('missing.txt')).rejects.toThrow(LegacyNotFoundError);
      await expect(ftp.list('missing')).rejects.toThrow(LegacyNotFoundError);
      await expect(ftp.write('missing/a.txt', 'x')).rejects.toThrow(LegacyNotFoundError);
    });

    it('[2.1.9] runs operations called together one after another', async () => {
      await ftp.mkdir('many');
      const names = Array.from({ length: 12 }, (_, i) => `many/${String(i)}.txt`);
      await Promise.all(names.map((i) => ftp.write(i, i)));
      const read = await Promise.all(names.map(async (i) => Buffer.from(await ftp.read(i))));
      expect(read.map((i) => i.toString())).toEqual(names);
      expect(await ftp.list('many')).toHaveLength(12);
    });

    it('[2.1.10] connects again after the control connection dropped', async () => {
      ftp.native.close();
      expect(ftp.native.closed).toBe(true);
      expect(await ftp.exists('many')).toBe(true);
      expect(ftp.native.closed).toBe(false);
    });

    it('[2.1.11] a stream destroyed early frees the connection for the next operation', async () => {
      await ftp.write('big.bin', new Uint8Array(2 * 1024 * 1024));
      const stream = await ftp.readStream('big.bin');
      stream.destroy();
      expect(await ftp.exists('big.bin')).toBe(true);
    });
  });

  describe('[2.2] connecting', () => {
    it('[2.2.1] a missing root is not found when it opens', async () => {
      const ftp = LegacyFtp.create('no-root')
        .configure({ ...base, root: `${scoped.root ?? ''}/missing` })
        .attach();
      await expect(ftp.connect()).rejects.toThrow(LegacyNotFoundError);
    });

    it('[2.2.2] a wrong password is an authentication error', async () => {
      const ftp = LegacyFtp.create('wrong')
        .configure({ ...base, password: 'wrong' })
        .attach();
      await expect(ftp.connect()).rejects.toThrow(LegacyAuthenticationError);
    }, 15_000);

    it('[2.2.3] a closed connection runs nothing', async () => {
      const ftp = LegacyFtp.create('closing').configure(scoped).attach();
      await ftp.connect();
      await ftp.close();
      await expect(ftp.list()).rejects.toThrow(LegacyUnavailableError);
    });
  });
});

describe('[3.1] FTP without a server', () => {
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

  it('[3.1.1] paths with .. and the root where an item is needed are request errors', async () => {
    const ftp = LegacyFtp.create('paths').configure({ host: 'localhost' }).attach();
    for (const call of [
      () => ftp.list('../up'),
      () => ftp.stat('a/../../b'),
      () => ftp.read(''),
      () => ftp.write('/', 'x'),
      () => ftp.rmdir('.'),
    ]) {
      expect(call).toThrow(LegacyRequestError);
    }
    await expect(ftp.list('a')).rejects.toThrow(LegacyUnavailableError);
  });

  it('[3.1.2] maps FTP replies, socket errors and dropped connections', () => {
    const ftp = LegacyFtp.create('errors').configure({ host: 'localhost' }).attach();
    const reply = (code: number): Error => new basicFtp.FTPError({ code, message: String(code) });
    const socket = (code: string): Error => Object.assign(new Error(code), { code });
    const cases: [Error, unknown][] = [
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
      expect(ftp.mapError(error), error.message).toBeInstanceOf(cls);
    }
  });

  it('[3.1.3] a refused connection is unavailable', async () => {
    const ftp = LegacyFtp.create('refused').configure({ host: '127.0.0.1', port: 1 }).attach();
    await expect(ftp.connect()).rejects.toThrow(LegacyUnavailableError);
    expect(ftp.isConnected).toBe(false);
  });

  it('[3.1.4] connectTimeoutMs limits a server that never answers', async () => {
    const ftp = LegacyFtp.create('silent')
      .configure({ host: '127.0.0.1', port: silentPort, connectTimeoutMs: 200 })
      .attach();
    const startedAt = Date.now();
    await expect(ftp.connect()).rejects.toThrow(LegacyUnavailableError);
    expect(Date.now() - startedAt).toBeLessThan(5000);
  });

  it('[3.1.5] a timeoutMs limits a server that never answers too', async () => {
    const ftp = LegacyFtp.create('silent-op')
      .configure({ host: '127.0.0.1', port: silentPort, timeoutMs: 200 })
      .native({ maxListingBytes: 1024 })
      .attach();
    await expect(ftp.connect()).rejects.toThrow(LegacyUnavailableError);
  });

  it('[3.1.6] an absolute path is refused like SFTP refuses it, as a request error', () => {
    const ftp = LegacyFtp.create('absolute').configure({ host: 'localhost' }).attach();
    for (const call of [
      () => ftp.list('/'),
      () => ftp.read('/etc/passwd'),
      () => ftp.write('/a.txt', 'x'),
      () => ftp.rename('a.txt', '/b.txt'),
    ]) {
      expect(call).toThrow(LegacyRequestError);
    }
    let error: unknown;
    try {
      void ftp.read('/etc/passwd');
    } catch (e) {
      error = e;
    }
    expect((error as LegacyRequestError).params).toMatchObject({
      connection: 'absolute',
      op: 'read',
      path: '/etc/passwd',
    });
  });

  it('[3.1.7] a failed data connection (425, 426) fails that transfer only; 421 marks the connection down', () => {
    const ftp = LegacyFtp.create('data').configure({ host: 'localhost' }).attach();
    const reply = (code: number): Error => new basicFtp.FTPError({ code, message: String(code) });
    for (const code of [425, 426]) {
      const mapped = ftp.mapError(reply(code));
      expect(mapped, String(code)).toBeInstanceOf(LegacyTimeoutError);
      expect(mapped, String(code)).not.toBeInstanceOf(ServiceUnavailableError);
    }
    expect(ftp.mapError(reply(421))).toBeInstanceOf(LegacyUnavailableError);
  });

  it('[3.1.8] an idle timeout of a socket or a temporary reply (450, 451) fails that operation only', () => {
    const ftp = LegacyFtp.create('idle').configure({ host: 'localhost' }).attach();
    const reply = (code: number): Error => new basicFtp.FTPError({ code, message: String(code) });
    for (const error of [
      new Error('Timeout (control socket)'),
      new Error('Timeout (data socket)'),
      reply(450),
      reply(451),
    ]) {
      const mapped = ftp.mapError(error);
      expect(mapped, error.message).toBeInstanceOf(LegacyTimeoutError);
      expect(mapped, error.message).not.toBeInstanceOf(ServiceUnavailableError);
    }
  });

  it('[3.1.9] a temporary file a dropped upload left is removed after the next login', async () => {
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
      await expect(ftp.write('a.txt', 'x')).rejects.toThrow(LegacyUnavailableError);
      const temp = upload.mock.calls[0]?.[1];
      expect(temp).toMatch(/^\/\.a\.txt\.[0-9a-f]{8}\.part$/);
      expect(commands.filter((c) => c.startsWith('DELE'))).toEqual([]);
      await ftp.remove('b.txt');
      expect(commands.filter((c) => c.startsWith('DELE'))).toEqual([
        `DELE ${String(temp)}`,
        'DELE /b.txt',
      ]);
    } finally {
      await ftp.close();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('[3.2] config', () => {
  afterEach(() => {
    config.$testReset();
    vi.unstubAllEnvs();
  });

  it('[3.2.1] the main connection reads LEGACY_FTP_*, another name its own keys', () => {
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
    expect(main.$leyyo.options()).toMatchObject({
      host: 'ftp.example.com',
      port: 2121,
      user: 'ada',
      password: 'secret',
      root: '/data/in',
      connectTimeoutMs: 5000,
      timeoutMs: 20000,
    });
    expect(bank.$leyyo.options()).toMatchObject({ host: 'bank.example.com', security: 'implicit' });
    expect(bank.$leyyo.options().user).toBeUndefined();
  });

  it('[3.2.2] the security of the config is checked against its literal', async () => {
    vi.stubEnv('LEGACY_FTP_HOST', 'ftp.example.com');
    vi.stubEnv('LEGACY_FTP_SECURITY', 'sometimes');
    const ftp = LegacyFtp.create().configure(LEGACY_FTP_CONFIG).attach();
    config.load({ sources: [envSource()] });
    await expect(ftp.connect()).rejects.toBeInstanceOf(ConfigLoadError);
  });
});
