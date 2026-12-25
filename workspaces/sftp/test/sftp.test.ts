import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, DeveloperError, envSource, Logger, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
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
import { StalledProxy } from '../../base/test/stalled-proxy.ts';
import { vitestKit } from '@leyyo/test/vitest';

// The server suite runs when LEGACY_SFTP_HOST is set (the ly-openssh container: localhost, port
// 32222, user leyyo, root leyyo-sftp), with _PORT, _USER, _PASSWORD and _ROOT; skipped otherwise.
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

  describe(`files`, () => {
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

    test(`[legacy-t120] writes and reads text and bytes`, async () => {
      await sftp.write(at('a.txt'), 'hello');
      assert.equal(Buffer.from(await sftp.read(at('a.txt'))).toString(), 'hello');
      await sftp.write(at('b.bin'), new Uint8Array([1, 2, 3]));
      testMatch.same([...(await sftp.read(at('b.bin')))], [1, 2, 3]);
      testMatch.like(await sftp.stat(at('a.txt')), {
        name: 'a.txt',
        path: at('a.txt'),
        type: 'file',
        size: 5,
      });
      assert.ok((await sftp.stat(at('a.txt')))?.modifiedAt instanceof Date);
      assert.equal(await sftp.exists(at('a.txt')), true);
      assert.equal(await sftp.exists(at('none.txt')), false);
      assert.equal(await sftp.stat(at('none.txt')), undefined);
    });

    test(`[legacy-t121] writes a stream and reads one`, async () => {
      await sftp.write(at('s.txt'), Readable.from([Buffer.from('a'), Buffer.from('b')]));
      assert.equal(await text(await sftp.readStream(at('s.txt'))), 'ab');
      await assert.rejects(sftp.readStream(at('none.txt')), LegacyNotFoundError);
    });

    test(`[legacy-t122] replaces a file; with canOverwrite false refuses it`, async () => {
      await sftp.write(at('o.txt'), 'one');
      await sftp.write(at('o.txt'), 'two');
      assert.equal(Buffer.from(await sftp.read(at('o.txt'))).toString(), 'two');
      const error = await testTool.rejectionOf(
        sftp.write(at('o.txt'), 'three', { canOverwrite: false }),
      );
      assert.ok(error instanceof LegacyConflictError);
      testMatch.like(error.params, { op: 'write' });
      assert.equal(Buffer.from(await sftp.read(at('o.txt'))).toString(), 'two');
      await sftp.write(at('new.txt'), 'new', { canOverwrite: false });
      assert.equal(Buffer.from(await sftp.read(at('new.txt'))).toString(), 'new');
    });

    test(`[legacy-t123] lists a folder in name order, without temporary files`, async () => {
      await sftp.mkdir(at('list/sub'));
      await sftp.write(at('list/b.txt'), 'bb');
      await sftp.write(at('list/a.txt'), 'a');
      const entries = await sftp.list(at('list'));
      testMatch.same(
        entries.map((i) => [i.name, i.path, i.type, i.size]),
        [
          ['a.txt', at('list/a.txt'), 'file', 1],
          ['b.txt', at('list/b.txt'), 'file', 2],
          ['sub', at('list/sub'), 'directory', 0],
        ],
      );
      assert.equal(
        (await sftp.list('')).some((i) => i.name === run && i.type === 'directory'),
        true,
      );
      await assert.rejects(sftp.list(at('none')), LegacyNotFoundError);
    });

    test(`[legacy-t124] creates folders with their parents; a file in the way is a conflict`, async () => {
      await sftp.mkdir(at('m/x/y'));
      await sftp.mkdir(at('m/x/y'));
      assert.equal((await sftp.stat(at('m/x/y')))?.type, 'directory');
      await sftp.write(at('m/file'), 'f');
      await assert.rejects(sftp.mkdir(at('m/file/z')), LegacyConflictError);
    });

    test(`[legacy-t125] renames; an existing target is a conflict, a missing source not found`, async () => {
      await sftp.write(at('r1.txt'), '1');
      await sftp.rename(at('r1.txt'), at('r2.txt'));
      assert.equal(await sftp.exists(at('r1.txt')), false);
      await sftp.write(at('r3.txt'), '3');
      await assert.rejects(sftp.rename(at('r2.txt'), at('r3.txt')), LegacyConflictError);
      await assert.rejects(sftp.rename(at('none.txt'), at('r4.txt')), LegacyNotFoundError);
    });

    test(`[legacy-t126] removes files and empty folders; missing ones are fine`, async () => {
      await sftp.mkdir(at('d'));
      await sftp.write(at('d/f.txt'), 'f');
      await assert.rejects(sftp.rmdir(at('d')), LegacyConflictError);
      await sftp.remove(at('d/f.txt'));
      await sftp.remove(at('d/f.txt'));
      await sftp.rmdir(at('d'));
      await sftp.rmdir(at('d'));
      assert.equal(await sftp.exists(at('d')), false);
    });

    test(`[legacy-t127] a missing file or folder is not found`, async () => {
      await assert.rejects(sftp.read(at('none.txt')), LegacyNotFoundError);
      await assert.rejects(sftp.write(at('none/a.txt'), 'a'), LegacyNotFoundError);
    });

    test(`[legacy-t128] tells a symbolic link apart`, async () => {
      await sftp.write(at('target.txt'), 't');
      const cwd = root === '' ? run : `${root}/${run}`;
      assert.equal((await sftp.exec('ln -s target.txt link.txt', { cwd })).code, 0);
      assert.equal((await sftp.stat(at('link.txt')))?.type, 'symlink');
    });

    test(`[legacy-t129] ping proves the SFTP channel answers`, async () => {
      await assert.doesNotReject(sftp.ping());
    });

    test(`[legacy-t130] refuses absolute paths and .. as request errors`, async () => {
      await assert.rejects(sftp.read('/etc/passwd'), LegacyRequestError);
      await assert.rejects(sftp.read('a/../../b'), LegacyRequestError);
      await assert.rejects(sftp.write('', 'x'), LegacyRequestError);
      await assert.rejects(sftp.remove('./'), LegacyRequestError);
      const error = await testTool.rejectionOf(sftp.read('/etc/passwd'));
      testMatch.like((error as LegacyRequestError).params, {
        op: 'read',
        path: '/etc/passwd',
      });
    });
  });
}

describe.skipIf(host === undefined)('SFTP server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/legacy-sftp',
    target: 'OpenSSH server (lscr.io/linuxserver/openssh-server:latest)',
    kind: 'container',
  });
  const root = env['root'] ?? 'leyyo-sftp';
  const options: LegacySftpOptions = {
    host: host ?? 'localhost',
    port: Number(env['port'] ?? '22'),
    user: env['user'] ?? 'leyyo',
    password: env['password'],
    hostFingerprint: env['hostFingerprint'],
    root,
  };
  filesSuite(2, (name) => LegacySftp.create(name).configure(options).attach(), root);
});

describe('fake SFTP server', () => {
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

  describe('connection', () => {
    test('[legacy-t131] opens the SFTP channel again after a drop', async () => {
      const sftp = LegacySftp.create('drop').configure(optionsOf('files')).attach();
      await sftp.connect();
      await sftp.write('d.txt', 'd');
      server.drop();
      await vi.waitFor(async () => {
        assert.equal(Buffer.from(await sftp.read('d.txt')).toString(), 'd');
      });
      await sftp.remove('d.txt');
      await sftp.close();
    });

    test('[legacy-t253] an open given up at its deadline leaves the next connection alone when the server answers late', async () => {
      const proxy = await StalledProxy.start(server.port);
      const sftp = LegacySftp.create('given-up')
        .configure({ ...optionsOf('files'), port: proxy.port })
        .attach();
      try {
        const controller = new AbortController();
        const opening = testTool.rejectionOf(sftp.connect(controller.signal));
        await vi.waitFor(() => {
          assert.equal(proxy.accepted, 1);
        });
        controller.abort();
        assert.ok((await opening) instanceof LegacyUnavailableError);
        await sftp.connect();
        proxy.release();
        await testTool.settle(200);
        await sftp.write('late.txt', 'live');
        assert.equal(Buffer.from(await sftp.read('late.txt')).toString(), 'live');
        await sftp.remove('late.txt');
        assert.equal(proxy.accepted, 2);
        await vi.waitFor(() => {
          assert.equal(server.connections, 1);
        });
      } finally {
        await sftp.close();
        await proxy.stop();
      }
    });

    test('[legacy-t132] the root is an existing folder', async () => {
      const missing = LegacySftp.create('missing').configure(optionsOf('none')).attach();
      assert.equal(
        await testTool.rejectionCodeOf(missing.connect()),
        'leyyo.legacy.sftp.invalid-root',
      );
      assert.equal(missing.isConnected, false);
      const file = LegacySftp.create('file').configure(optionsOf('plain.txt')).attach();
      assert.equal(
        await testTool.rejectionCodeOf(file.connect()),
        'leyyo.legacy.sftp.invalid-root',
      );
    });

    test('[legacy-t258] a .. between backslashes is refused too: a Windows server reads it as a folder', async () => {
      const sftp = LegacySftp.create('windows').configure(optionsOf('files')).attach();
      await sftp.connect();
      for (const path of ['x\\..\\..\\secret.txt', '..\\secret.txt', 'a/..\\b', 'a\\../b']) {
        await assert.rejects(async () => sftp.read(path), LegacyRequestError, path);
        await assert.rejects(async () => sftp.write(path, 'x'), LegacyRequestError, path);
      }
      // A backslash is part of a name on a POSIX server: only the .. is refused.
      await sftp.write('a\\b..txt', 'x');
      await sftp.remove('a\\b..txt');
      await sftp.close();
    });

    test('[legacy-t133] nothing runs before connect', async () => {
      const sftp = LegacySftp.create('closed').configure(optionsOf()).attach();
      await assert.rejects(sftp.list(), LegacyUnavailableError);
    });

    test('[legacy-t134] a wrong password is LegacyAuthenticationError', async () => {
      const sftp = LegacySftp.create('wrong')
        .configure({ ...optionsOf(), password: 'wrong' })
        .attach();
      await assert.rejects(sftp.connect(), LegacyAuthenticationError);
    });

    test('[legacy-t135] a timeout of the connection fails a slow operation', async () => {
      const sftp = LegacySftp.create('slow')
        .configure({ ...optionsOf(), timeoutMs: 1 })
        .attach();
      await sftp.connect();
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          testTool.rejectionOf(sftp.write('slow.txt', 'x'.repeat(1_000_000))),
        ),
      );
      assert.equal(
        results.some((r) => r instanceof LegacyTimeoutError),
        true,
      );
      await sftp.close();
    });

    test('[legacy-t136] $leyyo.channel() gives the SFTP channel, again after a drop', async () => {
      const sftp = LegacySftp.create('channel')
        .configure(optionsOf('files'))
        .native({ keepaliveInterval: 0 })
        .attach();
      await assert.rejects(sftp.$leyyo.channel(), LegacyUnavailableError);
      await sftp.connect();
      assert.equal(sftp.$leyyo.options().root, 'files');
      testMatch.same(sftp.$leyyo.library, { keepaliveInterval: 0 });
      const channel = await sftp.$leyyo.channel();
      assert.equal(await sftp.$leyyo.channel(), channel);
      // Its paths are the server's: the root is not added.
      const isFolder = (wrapper: typeof channel, path: string): Promise<boolean> =>
        new Promise((resolve) => {
          wrapper.stat(path, (e, stats) => {
            resolve(e === undefined && stats.isDirectory());
          });
        });
      assert.equal(await isFolder(channel, 'files'), true);
      server.drop();
      await vi.waitFor(async () => {
        const again = await sftp.$leyyo.channel();
        assert.notEqual(again, channel);
        assert.equal(await isFolder(again, 'files'), true);
      });
      await sftp.close();
      await assert.rejects(sftp.$leyyo.channel(), LegacyUnavailableError);
    });

    test('[legacy-t137] a timed out write stops its transfer and removes its temporary file', async () => {
      const sftp = LegacySftp.create('stalled')
        .configure({ ...optionsOf('files'), timeoutMs: 300 })
        .attach();
      await sftp.connect();
      // A body that gives one chunk and then never ends, as a stalled upload would.
      const body = new Readable({ read: () => undefined });
      body.push('partial');
      const error = await testTool.rejectionOf(sftp.write('stalled.txt', body));
      assert.ok(error instanceof LegacyTimeoutError);
      testMatch.like(error.params, { op: 'write' });
      await vi.waitFor(async () => {
        const names = await readdir(join(server.folder, 'files'));
        testMatch.same(
          names.filter((i) => i.includes('stalled')),
          [],
        );
      });
      assert.equal(body.destroyed, true);
      // Nothing is moved into place later.
      await testTool.settle(100);
      assert.equal(await sftp.exists('stalled.txt'), false);
      await sftp.close();
    });

    test('[legacy-t235] with canOverwrite false a file written in between is refused too, and kept', async () => {
      const sftp = LegacySftp.create('race').configure(optionsOf('files')).attach();
      await sftp.connect();
      const folder = join(server.folder, 'files');
      // The check finds no file; another writer puts one in place while the upload runs.
      const body = new Readable({ read: () => undefined });
      body.push('mine');
      const pending = testTool.rejectionOf(sftp.write('race.txt', body, { canOverwrite: false }));
      await vi.waitFor(async () => {
        assert.ok((await readdir(folder)).some((i) => i.startsWith('.race.txt.')));
      });
      await writeFile(join(folder, 'race.txt'), 'theirs');
      body.push(null);
      const error = await pending;
      assert.ok(error instanceof LegacyConflictError);
      testMatch.like(error.params, { op: 'write' });
      assert.equal(await readFile(join(folder, 'race.txt'), 'utf8'), 'theirs');
      await vi.waitFor(async () => {
        testMatch.same(
          (await readdir(folder)).filter((i) => i.startsWith('.race.txt.')),
          [],
        );
      });
      await sftp.remove('race.txt');
      await sftp.close();
    });

    test('[legacy-t268] without posix-rename, a file that cannot be replaced keeps its content, and nothing else stays', async () => {
      const sftp = LegacySftp.create('replace').configure(optionsOf('files')).attach();
      await sftp.connect();
      const folder = join(server.folder, 'files');
      await sftp.write('keep.txt', 'old');
      const channel = await sftp.$leyyo.channel();
      const rename = channel.rename.bind(channel);
      let isRefused = true;
      const spy = vi.spyOn(channel, 'rename').mockImplementation((from, to, done) => {
        if (isRefused && from.endsWith('.tmp')) {
          done(Object.assign(new Error('Permission denied'), { code: 3 }));
        } else {
          rename(from, to, done);
        }
        return true;
      });
      const kept = async (): Promise<string[]> =>
        (await readdir(folder)).filter((i) => i.includes('keep.txt'));
      try {
        assert.ok((await testTool.rejectionOf(sftp.write('keep.txt', 'new'))) instanceof Error);
        testMatch.same(await kept(), ['keep.txt']);
        assert.equal(await readFile(join(folder, 'keep.txt'), 'utf8'), 'old');
        isRefused = false;
        await sftp.write('keep.txt', 'new');
        testMatch.same(await kept(), ['keep.txt']);
        assert.equal(await readFile(join(folder, 'keep.txt'), 'utf8'), 'new');
      } finally {
        spy.mockRestore();
        await sftp.remove('keep.txt');
        await sftp.close();
      }
    });

    test('[legacy-t278] a connection that drops between the two renames is told at once, with the names that hold the contents', async () => {
      const own = await startFakeSshServer();
      const folder = join(own.folder, 'files');
      await mkdir(folder);
      const sftp = LegacySftp.create('cut')
        .configure({ ...optionsOf('files'), port: own.port, hostFingerprint: own.fingerprint })
        .attach();
      const error = vi.fn();
      const loggers = Logger.prototype as unknown as Record<'error', unknown>;
      try {
        await sftp.connect();
        await sftp.write('cut.txt', 'old');
        const channel = await sftp.$leyyo.channel();
        const rename = channel.rename.bind(channel);
        vi.spyOn(channel, 'rename').mockImplementation((from, to, done) => {
          if (from.endsWith('.tmp')) {
            own.drop();
          }
          rename(from, to, done);
          return true;
        });
        vi.spyOn(loggers, 'error', 'get').mockReturnValue(error);
        const failed = await testTool.rejectionOf(sftp.write('cut.txt', 'new'));
        assert.ok(failed instanceof LegacyUnavailableError);
        assert.equal(error.mock.calls.length, 1);
        const names = error.mock.calls[0]?.[2] as { old: string; new: string };
        assert.ok(names.old.endsWith('.bak') && names.new.endsWith('.tmp'));
        assert.equal((await readdir(folder)).length, 2);
      } finally {
        vi.restoreAllMocks();
        await sftp.close();
        await own.stop();
      }
    });

    test('[legacy-t279] two overwrites at once end in one of the contents; the loser gets a conflict, never a missing file, and nothing else stays', async () => {
      const [a, b] = ['a', 'b'].map((name) =>
        LegacySftp.create(`both-${name}`).configure(optionsOf('files')).attach(),
      ) as [LegacySftp, LegacySftp];
      const failures: unknown[] = [];
      try {
        await Promise.all([a.connect(), b.connect()]);
        for (let round = 0; round < 40; round++) {
          await a.write('both.txt', 'old');
          const ended = await Promise.allSettled([
            a.write('both.txt', 'A'),
            b.write('both.txt', 'B'),
          ]);
          for (const i of ended) {
            if (i.status === 'rejected') {
              failures.push(i.reason);
            }
          }
          const now = await readFile(join(server.folder, 'files', 'both.txt'), 'utf8');
          assert.ok(now === 'A' || now === 'B', now);
        }
        testMatch.same(
          failures.filter((e) => !(e instanceof LegacyConflictError)),
          [],
        );
        testMatch.same(
          (await readdir(join(server.folder, 'files'))).filter((i) => i.includes('both.txt')),
          ['both.txt'],
        );
      } finally {
        await a.remove('both.txt');
        await Promise.all([a.close(), b.close()]);
      }
    });

    test('[legacy-t138] a temporary file left by a dropped connection is removed after the next connect', async () => {
      const sftp = LegacySftp.create('left').configure(optionsOf('files')).attach();
      await sftp.connect();
      const temps = async (): Promise<string[]> =>
        (await readdir(join(server.folder, 'files'))).filter((i) => i.startsWith('.left.txt.'));
      const body = new Readable({ read: () => undefined });
      body.push('partial');
      const pending = testTool.rejectionOf(sftp.write('left.txt', body));
      await vi.waitFor(async () => {
        assert.equal((await temps()).length, 1);
      });
      server.drop();
      await testTool.settle(100);
      // The body fails once the channel is gone: the write cannot remove its temporary file now.
      body.destroy(new Error('source failed'));
      assert.ok((await pending) instanceof Error);
      assert.equal((await temps()).length, 1);
      // The next operation connects again and removes it.
      await vi.waitFor(async () => {
        assert.equal(await sftp.exists('left.txt'), false);
      });
      await vi.waitFor(async () => {
        testMatch.same(await temps(), []);
      });
      await sftp.close();
    });

    test('[legacy-t139] a write on a server that went silent times out; its temporary file goes after the reconnect', async () => {
      const dead = await startFakeSshServer();
      await mkdir(join(dead.folder, 'files'));
      const sftp = LegacySftp.create('silent-cleanup')
        .configure({
          ...optionsOf('files'),
          port: dead.port,
          hostFingerprint: dead.fingerprint,
          timeoutMs: 300,
          // Keepalive gives up after about 750 ms, well after the 300 ms of the write, so the
          // write always ends with its time limit, never with the dropped connection.
          keepaliveIntervalMs: 250,
          keepaliveCountMax: 2,
        })
        .attach();
      try {
        await sftp.connect();
        const body = new Readable({ read: () => undefined });
        body.push('partial');
        const pending = testTool.rejectionOf(sftp.write('silent.txt', body));
        await vi.waitFor(async () => {
          assert.equal((await readdir(join(dead.folder, 'files'))).length, 1);
        });
        dead.freeze();
        assert.ok((await pending) instanceof LegacyTimeoutError);
        // Keepalive drops the silent connection; the next operation connects again (to a socket
        // of its own, which answers) and removes the temporary file.
        await vi.waitFor(
          async () => {
            assert.equal(await sftp.exists('silent.txt'), false);
            testMatch.same(await readdir(join(dead.folder, 'files')), []);
          },
          { timeout: 4_000, interval: 100 },
        );
      } finally {
        await sftp.close();
        await dead.stop();
      }
    });

    test('[legacy-t140] a protocol error of the channel fails a pending operation at once, logged; the next one opens a new channel', async () => {
      const warned: unknown[][] = [];
      // `warn` is a getter of every logger; it answers a recorder for the test.
      const loggers = Logger.prototype as unknown as Record<'warn', unknown>;
      const spy = vi.spyOn(loggers, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
        warned.push(args);
      });
      // The default timeout (5 minutes): only the channel's error can end the write in time.
      const sftp = LegacySftp.create('protocol').configure(optionsOf('files')).attach();
      try {
        await sftp.connect();
        const channel = await sftp.$leyyo.channel();
        const body = new Readable({ read: () => undefined });
        body.push('partial');
        const pending = testTool.rejectionOf(sftp.write('protocol.txt', body));
        const temps = async (): Promise<string[]> =>
          (await readdir(join(server.folder, 'files'))).filter((i) =>
            i.startsWith('.protocol.txt.'),
          );
        await vi.waitFor(async () => {
          assert.equal((await temps()).length, 1);
        });
        // What ssh2 does on a malformed packet: an error on the channel, then its end.
        const failure = Object.assign(new Error('Bad packet length'), { level: 'sftp-protocol' });
        const startedAt = Date.now();
        channel.emit('error', failure);
        const error = await pending;
        assert.ok(Date.now() - startedAt < 1_000);
        assert.ok(error instanceof LegacyUnavailableError);
        testMatch.like(error.params, { connection: 'protocol', op: 'write' });
        assert.equal(error.$causes[0], failure);
        assert.deepEqual(
          warned.filter((i) => i[1] === failure),
          [
            [
              'The SFTP channel failed; the next operation opens a new one',
              failure,
              { connection: 'protocol' },
            ],
          ],
        );
        // A new channel answers and removes the temporary file of the failed write.
        assert.notEqual(await sftp.$leyyo.channel(), channel);
        await sftp.write('protocol.txt', 'whole');
        assert.equal(Buffer.from(await sftp.read('protocol.txt')).toString(), 'whole');
        await vi.waitFor(async () => {
          testMatch.same(await temps(), []);
        });
        await sftp.remove('protocol.txt');
      } finally {
        spy.mockRestore();
        await sftp.close();
      }
    });

    test('[legacy-t141] a readStream nobody reads is destroyed after downloadIdleTimeoutMs; the connection goes on', async () => {
      const sftp = LegacySftp.create('unread')
        .configure({ ...optionsOf('files'), downloadIdleTimeoutMs: 100 })
        .attach();
      try {
        await sftp.connect();
        await sftp.write('unread.txt', 'x'.repeat(1024 * 1024));
        const stream = await sftp.readStream('unread.txt');
        await vi.waitFor(() => {
          assert.equal(stream.destroyed, true);
        });
        const error = await testTool.rejectionOf(text(stream));
        assert.ok(error instanceof LegacyTimeoutError);
        testMatch.like(error.params, {
          connection: 'unread',
          op: 'read-stream',
          idleTimeoutMs: 100,
        });
        // A stream that is read is never cut, however long the whole read takes.
        const read = await sftp.readStream('unread.txt');
        assert.equal((await text(read)).length, 1024 * 1024);
        await sftp.remove('unread.txt');
      } finally {
        await sftp.close();
      }
    });
  });
});

describe('errors without a server', () => {
  test('[legacy-t142] maps the SFTP status codes, then the errors of SSH', () => {
    const sftp = LegacySftp.create().configure({ host: 'h', user: 'u' }).attach();
    const cases: [Error, abstract new (...args: never[]) => object][] = [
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
      assert.ok(sftp.mapError(error) instanceof cls, error.message);
    }
  });
});

describe('config', () => {
  afterEach(() => {
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[legacy-t143] the main connection reads LEGACY_SFTP_*, another name its own keys', () => {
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
    testMatch.like(main.$leyyo.options(), {
      host: 'one',
      port: 22,
      user: 'ada',
      password: 'secret',
    });
    assert.equal(main.$leyyo.options().root, undefined);
    testMatch.like(inbox.$leyyo.options(), {
      host: 'two',
      port: 2222,
      user: 'bob',
      privateKey: 'key',
      hostFingerprint: 'SHA256:abc',
      root: '/data/inbox',
      timeoutMs: 3000,
    });
  });

  test('[legacy-t144] never falls back to LEGACY_SSH_*', () => {
    vi.stubEnv('LEGACY_SFTP_HOST', undefined);
    vi.stubEnv('LEGACY_SFTP_USER', undefined);
    vi.stubEnv('LEGACY_SSH_HOST', 'ssh-host');
    vi.stubEnv('LEGACY_SSH_USER', 'ssh-user');
    const sftp = LegacySftp.create().configure(LEGACY_SFTP_CONFIG).attach();
    config.load({ sources: [envSource()] });
    assert.throws(() => sftp.$leyyo.options());
  });

  test('[legacy-t214] reports sftp to the transport policy: an unchecked host key off loopback needs LEGACY_SFTP_INSECURE_REASON', async () => {
    try {
      config.load({
        sources: [
          testTool.source({
            DEPLOY_ENV: 'production',
            LEGACY_SFTP_HOST: 'exchange.invalid',
            LEGACY_SFTP_USER: 'ada',
            LEGACY_SFTP_PASSWORD: 'secret',
            LEGACY_SFTP_IS_HOST_KEY_UNCHECKED: 'true',
            LEGACY_SFTP_OPEN_HOST: 'exchange.invalid',
            LEGACY_SFTP_OPEN_USER: 'ada',
            LEGACY_SFTP_OPEN_IS_HOST_KEY_UNCHECKED: 'true',
            LEGACY_SFTP_OPEN_INSECURE_REASON: 'exchange on a closed network',
          }),
        ],
      });
      const refused = LegacySftp.create().configure(LEGACY_SFTP_CONFIG).attach();
      const error = await testTool.rejectionOf(refused.connect());
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.core.transport.refused');
      testMatch.like(error.params, { kind: 'sftp', tls: 'unverified', hasCredentials: true });
      const excepted = LegacySftp.create('open').configure(LEGACY_SFTP_CONFIG).attach();
      await assert.rejects(excepted.connect(), LegacyUnavailableError);
      testMatch.like(transportPolicy.exceptions(), [
        {
          kind: 'sftp',
          name: 'open',
          address: 'exchange.invalid:22',
          reason: 'exchange on a closed network',
        },
      ]);
    } finally {
      transportPolicy.$testReset();
    }
  });
});
