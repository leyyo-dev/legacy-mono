import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { config, envSource } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  LegacyAuthenticationError,
  LegacyConflictError,
  LegacyNotFoundError,
  LegacyRequestError,
  LegacySystemError,
  LegacyTimeoutError,
  LegacyUnavailableError,
  legacies,
} from '@leyyo/legacy';
import { LEGACY_SFTP_CONFIG, LegacySftp, type LegacySftpOptions } from '@leyyo/legacy-sftp';
import {
  FAKE_PASSWORD,
  FAKE_USER,
  startFakeSshServer,
  type FakeSshServer,
} from '../../ssh/test/server.ts';

// The server suite runs when LEGACY_SFTP_HOST is set (the my-openssh container: localhost, port
// 2222, user yelmer, root leyyo-sftp), with _PORT, _USER, _PASSWORD and _ROOT; skipped otherwise.
// The fake server of the SSH driver's tests runs the same suite always.
const env = testTool.envOf('LEGACY_SFTP');
const host = env['host'];

/** An SFTP error of ssh2: its message and its status code. */
function statusError(code: number): Error {
  return Object.assign(new Error(`status ${String(code)}`), { code });
}

afterEach(() => {
  legacies.$testReset();
});

/** What every SFTP server must do, the fake one and the real one. */
function filesSuite(id: number, attach: (name: string) => LegacySftp, root: string): void {
  const n = String(id);
  // Every run works in a folder of its own under the root, so a shared server is fine.
  const run = `run${String(process.pid)}`;
  const at = (path: string): string => `${run}/${path}`;

  describe(`[${n}.1] files`, () => {
    let sftp: LegacySftp;

    beforeAll(async () => {
      sftp = attach(`files${n}`);
      await sftp.connect();
      await sftp.mkdir(run);
    });

    afterAll(async () => {
      await sftp.exec(`rm -rf '${run}'`, { cwd: root === '' ? undefined : root });
      await sftp.close();
    });

    it(`[${n}.1.1] writes and reads text and bytes`, async () => {
      await sftp.write(at('a.txt'), 'hello');
      expect(Buffer.from(await sftp.read(at('a.txt'))).toString()).toBe('hello');
      await sftp.write(at('b.bin'), new Uint8Array([1, 2, 3]));
      expect([...(await sftp.read(at('b.bin')))]).toEqual([1, 2, 3]);
      expect(await sftp.stat(at('a.txt'))).toMatchObject({
        name: 'a.txt',
        path: at('a.txt'),
        type: 'file',
        size: 5,
      });
      expect((await sftp.stat(at('a.txt')))?.modifiedAt).toBeInstanceOf(Date);
      expect(await sftp.exists(at('a.txt'))).toBe(true);
      expect(await sftp.exists(at('none.txt'))).toBe(false);
      expect(await sftp.stat(at('none.txt'))).toBeUndefined();
    });

    it(`[${n}.1.2] writes a stream and reads one`, async () => {
      await sftp.write(at('s.txt'), Readable.from([Buffer.from('a'), Buffer.from('b')]));
      expect(await text(await sftp.readStream(at('s.txt')))).toBe('ab');
      await expect(sftp.readStream(at('none.txt'))).rejects.toThrow(LegacyNotFoundError);
    });

    it(`[${n}.1.3] replaces a file; with canOverwrite false refuses it`, async () => {
      await sftp.write(at('o.txt'), 'one');
      await sftp.write(at('o.txt'), 'two');
      expect(Buffer.from(await sftp.read(at('o.txt'))).toString()).toBe('two');
      const error = await testTool.rejectionOf(
        sftp.write(at('o.txt'), 'three', { canOverwrite: false }),
      );
      expect(error).toBeInstanceOf(LegacyConflictError);
      expect((error as LegacyConflictError).params).toMatchObject({ op: 'write' });
      expect(Buffer.from(await sftp.read(at('o.txt'))).toString()).toBe('two');
      await sftp.write(at('new.txt'), 'new', { canOverwrite: false });
      expect(Buffer.from(await sftp.read(at('new.txt'))).toString()).toBe('new');
    });

    it(`[${n}.1.4] lists a folder in name order, without temporary files`, async () => {
      await sftp.mkdir(at('list/sub'));
      await sftp.write(at('list/b.txt'), 'bb');
      await sftp.write(at('list/a.txt'), 'a');
      const entries = await sftp.list(at('list'));
      expect(entries.map((i) => [i.name, i.path, i.type, i.size])).toEqual([
        ['a.txt', at('list/a.txt'), 'file', 1],
        ['b.txt', at('list/b.txt'), 'file', 2],
        ['sub', at('list/sub'), 'directory', 0],
      ]);
      expect((await sftp.list('')).some((i) => i.name === run && i.type === 'directory')).toBe(
        true,
      );
      await expect(sftp.list(at('none'))).rejects.toThrow(LegacyNotFoundError);
    });

    it(`[${n}.1.5] creates folders with their parents; a file in the way is a conflict`, async () => {
      await sftp.mkdir(at('m/x/y'));
      await sftp.mkdir(at('m/x/y'));
      expect((await sftp.stat(at('m/x/y')))?.type).toBe('directory');
      await sftp.write(at('m/file'), 'f');
      await expect(sftp.mkdir(at('m/file/z'))).rejects.toThrow(LegacyConflictError);
    });

    it(`[${n}.1.6] renames; an existing target is a conflict, a missing source not found`, async () => {
      await sftp.write(at('r1.txt'), '1');
      await sftp.rename(at('r1.txt'), at('r2.txt'));
      expect(await sftp.exists(at('r1.txt'))).toBe(false);
      await sftp.write(at('r3.txt'), '3');
      await expect(sftp.rename(at('r2.txt'), at('r3.txt'))).rejects.toThrow(LegacyConflictError);
      await expect(sftp.rename(at('none.txt'), at('r4.txt'))).rejects.toThrow(LegacyNotFoundError);
    });

    it(`[${n}.1.7] removes files and empty folders; missing ones are fine`, async () => {
      await sftp.mkdir(at('d'));
      await sftp.write(at('d/f.txt'), 'f');
      await expect(sftp.rmdir(at('d'))).rejects.toThrow(LegacyConflictError);
      await sftp.remove(at('d/f.txt'));
      await sftp.remove(at('d/f.txt'));
      await sftp.rmdir(at('d'));
      await sftp.rmdir(at('d'));
      expect(await sftp.exists(at('d'))).toBe(false);
    });

    it(`[${n}.1.8] a missing file or folder is not found`, async () => {
      await expect(sftp.read(at('none.txt'))).rejects.toThrow(LegacyNotFoundError);
      await expect(sftp.write(at('none/a.txt'), 'a')).rejects.toThrow(LegacyNotFoundError);
    });

    it(`[${n}.1.9] tells a symbolic link apart`, async () => {
      await sftp.write(at('target.txt'), 't');
      const cwd = root === '' ? run : `${root}/${run}`;
      expect((await sftp.exec('ln -s target.txt link.txt', { cwd })).code).toBe(0);
      expect((await sftp.stat(at('link.txt')))?.type).toBe('symlink');
    });

    it(`[${n}.1.10] ping proves the SFTP channel answers`, async () => {
      await expect(sftp.ping()).resolves.toBeUndefined();
    });

    it(`[${n}.1.11] refuses absolute paths and .. as request errors`, async () => {
      await expect(sftp.read('/etc/passwd')).rejects.toThrow(LegacyRequestError);
      await expect(sftp.read('a/../../b')).rejects.toThrow(LegacyRequestError);
      await expect(sftp.write('', 'x')).rejects.toThrow(LegacyRequestError);
      await expect(sftp.remove('./')).rejects.toThrow(LegacyRequestError);
      const error = await testTool.rejectionOf(sftp.read('/etc/passwd'));
      expect((error as LegacyRequestError).params).toMatchObject({
        op: 'read',
        path: '/etc/passwd',
      });
    });
  });
}

describe.skipIf(host === undefined)('[2] SFTP server', () => {
  const root = env['root'] ?? 'leyyo-sftp';
  const options: LegacySftpOptions = {
    host: host ?? 'localhost',
    port: Number(env['port'] ?? '22'),
    user: env['user'] ?? 'yelmer',
    password: env['password'],
    hostFingerprint: env['hostFingerprint'],
    root,
  };
  filesSuite(2, (name) => LegacySftp.create(name).configure(options).attach(), root);
});

describe('[3] fake SFTP server', () => {
  let server: FakeSshServer;
  const optionsOf = (root?: string): LegacySftpOptions => ({
    host: '127.0.0.1',
    port: server.port,
    user: FAKE_USER,
    password: FAKE_PASSWORD,
    hostFingerprint: server.fingerprint,
    root,
  });

  beforeAll(async () => {
    server = await startFakeSshServer();
    await mkdir(join(server.folder, 'files'));
    await writeFile(join(server.folder, 'plain.txt'), 'plain');
  });

  afterAll(async () => {
    await server.stop();
  });

  // The login folder as the root, and a folder under it.
  filesSuite(3, (name) => LegacySftp.create(name).configure(optionsOf()).attach(), '');
  filesSuite(4, (name) => LegacySftp.create(name).configure(optionsOf('files/')).attach(), 'files');

  describe('[3.2] connection', () => {
    it('[3.2.1] opens the SFTP channel again after a drop', async () => {
      const sftp = LegacySftp.create('drop').configure(optionsOf('files')).attach();
      await sftp.connect();
      await sftp.write('d.txt', 'd');
      server.drop();
      await vi.waitFor(async () => {
        expect(Buffer.from(await sftp.read('d.txt')).toString()).toBe('d');
      });
      await sftp.remove('d.txt');
      await sftp.close();
    });

    it('[3.2.2] the root is an existing folder', async () => {
      const missing = LegacySftp.create('missing').configure(optionsOf('none')).attach();
      expect(await testTool.rejectionCodeOf(missing.connect())).toBe(
        'leyyo.legacy.sftp.invalid-root',
      );
      expect(missing.isConnected).toBe(false);
      const file = LegacySftp.create('file').configure(optionsOf('plain.txt')).attach();
      expect(await testTool.rejectionCodeOf(file.connect())).toBe('leyyo.legacy.sftp.invalid-root');
    });

    it('[3.2.3] nothing runs before connect', async () => {
      const sftp = LegacySftp.create('closed').configure(optionsOf()).attach();
      await expect(sftp.list()).rejects.toThrow(LegacyUnavailableError);
    });

    it('[3.2.4] a wrong password is LegacyAuthenticationError', async () => {
      const sftp = LegacySftp.create('wrong')
        .configure({ ...optionsOf(), password: 'wrong' })
        .attach();
      await expect(sftp.connect()).rejects.toThrow(LegacyAuthenticationError);
    });

    it('[3.2.5] a timeout of the connection fails a slow operation', async () => {
      const sftp = LegacySftp.create('slow')
        .configure({ ...optionsOf(), timeoutMs: 1 })
        .attach();
      await sftp.connect();
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          testTool.rejectionOf(sftp.write('slow.txt', 'x'.repeat(1_000_000))),
        ),
      );
      expect(results.some((r) => r instanceof LegacyTimeoutError)).toBe(true);
      await sftp.close();
    });

    it('[3.2.6] $leyyo.channel() gives the SFTP channel, again after a drop', async () => {
      const sftp = LegacySftp.create('channel')
        .configure(optionsOf('files'))
        .native({ keepaliveInterval: 0 })
        .attach();
      await expect(sftp.$leyyo.channel()).rejects.toThrow(LegacyUnavailableError);
      await sftp.connect();
      expect(sftp.$leyyo.options().root).toBe('files');
      expect(sftp.$leyyo.library).toEqual({ keepaliveInterval: 0 });
      const channel = await sftp.$leyyo.channel();
      expect(await sftp.$leyyo.channel()).toBe(channel);
      // Its paths are the server's: the root is not added.
      const isFolder = (wrapper: typeof channel, path: string): Promise<boolean> =>
        new Promise((resolve) => {
          wrapper.stat(path, (e, stats) => {
            resolve(e === undefined && stats.isDirectory());
          });
        });
      expect(await isFolder(channel, 'files')).toBe(true);
      server.drop();
      await vi.waitFor(async () => {
        const again = await sftp.$leyyo.channel();
        expect(again).not.toBe(channel);
        expect(await isFolder(again, 'files')).toBe(true);
      });
      await sftp.close();
      await expect(sftp.$leyyo.channel()).rejects.toThrow(LegacyUnavailableError);
    });

    it('[3.2.7] a timed out write stops its transfer and removes its temporary file', async () => {
      const sftp = LegacySftp.create('stalled')
        .configure({ ...optionsOf('files'), timeoutMs: 300 })
        .attach();
      await sftp.connect();
      // A body that gives one chunk and then never ends, as a stalled upload would.
      const body = new Readable({ read: () => undefined });
      body.push('partial');
      const error = await testTool.rejectionOf(sftp.write('stalled.txt', body));
      expect(error).toBeInstanceOf(LegacyTimeoutError);
      expect((error as LegacyTimeoutError).params).toMatchObject({ op: 'write' });
      await vi.waitFor(async () => {
        const names = await readdir(join(server.folder, 'files'));
        expect(names.filter((i) => i.includes('stalled'))).toEqual([]);
      });
      expect(body.destroyed).toBe(true);
      // Nothing is moved into place later.
      await testTool.settle(100);
      expect(await sftp.exists('stalled.txt')).toBe(false);
      await sftp.close();
    });

    it('[3.2.8] a temporary file left by a dropped connection is removed after the next connect', async () => {
      const sftp = LegacySftp.create('left').configure(optionsOf('files')).attach();
      await sftp.connect();
      const temps = async (): Promise<string[]> =>
        (await readdir(join(server.folder, 'files'))).filter((i) => i.startsWith('.left.txt.'));
      const body = new Readable({ read: () => undefined });
      body.push('partial');
      const pending = testTool.rejectionOf(sftp.write('left.txt', body));
      await vi.waitFor(async () => {
        expect(await temps()).toHaveLength(1);
      });
      server.drop();
      await testTool.settle(100);
      // The body fails once the channel is gone: the write cannot remove its temporary file now.
      body.destroy(new Error('source failed'));
      expect(await pending).toBeInstanceOf(Error);
      expect(await temps()).toHaveLength(1);
      // The next operation connects again and removes it.
      await vi.waitFor(async () => {
        expect(await sftp.exists('left.txt')).toBe(false);
      });
      await vi.waitFor(async () => {
        expect(await temps()).toEqual([]);
      });
      await sftp.close();
    });

    it('[3.2.9] a write on a server that went silent times out; its temporary file goes after the reconnect', async () => {
      const dead = await startFakeSshServer();
      await mkdir(join(dead.folder, 'files'));
      const sftp = LegacySftp.create('silent-cleanup')
        .configure({
          ...optionsOf('files'),
          port: dead.port,
          hostFingerprint: dead.fingerprint,
          timeoutMs: 300,
          keepaliveIntervalMs: 100,
          keepaliveCountMax: 2,
        })
        .attach();
      try {
        await sftp.connect();
        const body = new Readable({ read: () => undefined });
        body.push('partial');
        const pending = testTool.rejectionOf(sftp.write('silent.txt', body));
        await vi.waitFor(async () => {
          expect(await readdir(join(dead.folder, 'files'))).toHaveLength(1);
        });
        dead.freeze();
        expect(await pending).toBeInstanceOf(LegacyTimeoutError);
        // Keepalive drops the silent connection; the next operation connects again (to a socket
        // of its own, which answers) and removes the temporary file.
        await vi.waitFor(
          async () => {
            expect(await sftp.exists('silent.txt')).toBe(false);
            expect(await readdir(join(dead.folder, 'files'))).toEqual([]);
          },
          { timeout: 4_000, interval: 100 },
        );
      } finally {
        await sftp.close();
        await dead.stop();
      }
    });
  });
});

describe('[5.1] errors without a server', () => {
  it('[5.1.1] maps the SFTP status codes, then the errors of SSH', () => {
    const sftp = LegacySftp.create().configure({ host: 'h', user: 'u' }).attach();
    const cases: [Error, unknown][] = [
      [statusError(2), LegacyNotFoundError],
      [statusError(3), LegacyAuthenticationError],
      [statusError(4), LegacySystemError],
      [statusError(6), LegacyUnavailableError],
      [statusError(7), LegacyUnavailableError],
      [statusError(8), LegacyRequestError],
      [
        Object.assign(new Error('auth'), { level: 'client-authentication' }),
        LegacyAuthenticationError,
      ],
      [Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }), LegacyUnavailableError],
    ];
    for (const [error, cls] of cases) {
      expect(sftp.mapError(error), error.message).toBeInstanceOf(cls);
    }
  });
});

describe('[5.2] config', () => {
  afterEach(() => {
    config.$testReset();
    vi.unstubAllEnvs();
  });

  it('[5.2.1] the main connection reads LEGACY_SFTP_*, another name its own keys', () => {
    // The keys of the server suite may be set; the defaults are checked here.
    vi.stubEnv('LEGACY_SFTP_PORT', undefined);
    vi.stubEnv('LEGACY_SFTP_ROOT', undefined);
    vi.stubEnv('LEGACY_SFTP_HOST', 'one');
    vi.stubEnv('LEGACY_SFTP_USER', 'ada');
    vi.stubEnv('LEGACY_SFTP_PASSWORD', 'secret');
    vi.stubEnv('LEGACY_SFTP_INBOX_HOST', 'two');
    vi.stubEnv('LEGACY_SFTP_INBOX_PORT', '2222');
    vi.stubEnv('LEGACY_SFTP_INBOX_USER', 'bob');
    vi.stubEnv('LEGACY_SFTP_INBOX_PRIVATE_KEY', 'key');
    vi.stubEnv('LEGACY_SFTP_INBOX_HOST_FINGERPRINT', 'SHA256:abc');
    vi.stubEnv('LEGACY_SFTP_INBOX_ROOT', '/data/inbox');
    vi.stubEnv('LEGACY_SFTP_INBOX_TIMEOUT_MS', '3000');
    const main = LegacySftp.create().configure(LEGACY_SFTP_CONFIG).attach();
    const inbox = LegacySftp.create('inbox').configure(LEGACY_SFTP_CONFIG).attach();
    config.load({ sources: [envSource()] });
    expect(main.$leyyo.options()).toMatchObject({
      host: 'one',
      port: 22,
      user: 'ada',
      password: 'secret',
    });
    expect(main.$leyyo.options().root).toBeUndefined();
    expect(inbox.$leyyo.options()).toMatchObject({
      host: 'two',
      port: 2222,
      user: 'bob',
      privateKey: 'key',
      hostFingerprint: 'SHA256:abc',
      root: '/data/inbox',
      timeoutMs: 3000,
    });
  });

  it('[5.2.2] never falls back to LEGACY_SSH_*', () => {
    vi.stubEnv('LEGACY_SFTP_HOST', undefined);
    vi.stubEnv('LEGACY_SFTP_USER', undefined);
    vi.stubEnv('LEGACY_SSH_HOST', 'ssh-host');
    vi.stubEnv('LEGACY_SSH_USER', 'ssh-user');
    const sftp = LegacySftp.create().configure(LEGACY_SFTP_CONFIG).attach();
    config.load({ sources: [envSource()] });
    expect(() => sftp.$leyyo.options()).toThrow();
  });
});
