import { createReadStream, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  connections,
  DeveloperError,
  developerWarnings,
  envSource,
  Logger,
  sourceHookTool,
  transportPolicy,
  type SourceOpened,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  LegacyAuthenticationError,
  LegacyHost,
  LegacyQuotaError,
  LegacyRequestError,
  LegacySystemError,
  LegacyTimeoutError,
  LegacyUnavailableError,
  legacies,
} from '@leyyo/legacy';
import { LEGACY_SSH_CONFIG, LegacySsh, shellQuote, type LegacySshOptions } from '@leyyo/legacy-ssh';
import {
  FAKE_PASSWORD,
  FAKE_USER,
  NO_STATUS,
  startFakeSshServer,
  type FakeSshServer,
} from './server.ts';
import { StalledProxy } from '../../base/test/stalled-proxy.ts';
import { vitestKit } from '@leyyo/test/vitest';

// The server suite runs when LEGACY_SSH_HOST is set (the ly-openssh container: localhost, port
// 32222, user leyyo), with _PORT, _USER and _PASSWORD; skipped otherwise. The fake server of
// ./server.ts runs the same suite always.
const env = testTool.envOf('LEGACY_SSH');
const host = env['host'];

/** An error of ssh2 with its own fields. */
function sshError(message: string, fields: Record<string, unknown>): Error {
  return Object.assign(new Error(message), fields);
}

afterEach(() => {
  legacies.$testReset();
  connections.$testReset();
});

/** What every SSH server must do, the fake one and the real one. */
function execSuite(id: number, attach: (name: string) => LegacySsh): void {
  describe(`exec`, () => {
    let ssh: LegacySsh;

    beforeAll(async () => {
      ssh = attach(`exec${String(id)}`);
      await ssh.connect();
    });

    afterAll(async () => {
      await ssh.close();
    });

    test(`[legacy-t174] gives the output, the error output and the exit code`, async () => {
      const result = await ssh.exec('echo out; echo err >&2');
      testMatch.same(result, { stdout: 'out\n', stderr: 'err\n', code: 0 });
    });

    test(`[legacy-t175] a non-zero exit code and a signal are results`, async () => {
      assert.equal((await ssh.exec('exit 3')).code, 3);
      const killed = await ssh.exec('kill -TERM $$');
      assert.equal(killed.code, null);
      assert.equal(killed.signal, 'SIGTERM');
    });

    test(`[legacy-t176] runs in cwd with env`, async () => {
      const result = await ssh.exec('pwd; echo "$LEYYO_A|$LEYYO_B"', {
        cwd: '/tmp',
        env: { LEYYO_A: "it's", LEYYO_B: 'a b' },
      });
      assert.equal(result.stdout, "/tmp\nit's|a b\n");
      const missing = await ssh.exec('pwd', { cwd: '/leyyo-missing-folder' });
      assert.equal(missing.code, 1);
    });

    test(`[legacy-t177] gives the command its stdin: text, bytes or a stream`, async () => {
      assert.equal((await ssh.exec('cat', { stdin: 'text' })).stdout, 'text');
      assert.equal((await ssh.exec('cat', { stdin: new Uint8Array([104, 105]) })).stdout, 'hi');
      assert.equal((await ssh.exec('cat', { stdin: Readable.from(['a', 'b']) })).stdout, 'ab');
      assert.equal((await ssh.exec('cat')).stdout, '');
    });

    test(`[legacy-t178] a command longer than its timeout fails; the connection stays`, async () => {
      const error = await testTool.rejectionOf(ssh.exec('sleep 5', { timeoutMs: 200 }));
      assert.ok(error instanceof LegacyTimeoutError);
      assert.ok(!(error instanceof LegacyUnavailableError));
      testMatch.like(error.params, { op: 'exec' });
      assert.equal((await ssh.exec('echo ok')).stdout, 'ok\n');
    });

    test(`[legacy-t179] ping proves the server answers`, async () => {
      await assert.doesNotReject(ssh.ping());
    });

    test(`[legacy-t180] runs commands side by side on one connection`, async () => {
      const results = await Promise.all(['1', '2', '3', '4'].map((n) => ssh.exec(`echo ${n}`)));
      testMatch.same(
        results.map((r) => r.stdout),
        ['1\n', '2\n', '3\n', '4\n'],
      );
    });
  });
}

describe.skipIf(host === undefined)('SSH server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/legacy-ssh',
    target: 'OpenSSH server (lscr.io/linuxserver/openssh-server:latest)',
    kind: 'container',
  });
  const options: LegacySshOptions = {
    host: host ?? 'localhost',
    port: Number(env['port'] ?? '22'),
    user: env['user'] ?? 'leyyo',
    password: env['password'],
    hostFingerprint: env['hostFingerprint'],
  };
  execSuite(2, (name) => LegacySsh.create(name).configure(options).attach());

  describe('login', () => {
    test('[legacy-t181] a wrong password is LegacyAuthenticationError', async () => {
      const ssh = LegacySsh.create('wrong')
        .configure({ ...options, password: 'wrong' })
        .attach();
      await assert.rejects(ssh.connect(), LegacyAuthenticationError);
    });
  });
});

describe('fake SSH server', () => {
  let server: FakeSshServer;
  const optionsOf = (): LegacySshOptions => ({
    host: '127.0.0.1',
    port: server.port,
    user: FAKE_USER,
    password: FAKE_PASSWORD,
    hostFingerprint: server.fingerprint,
  });

  beforeAll(async () => {
    server = await startFakeSshServer();
  });

  afterAll(async () => {
    await server.stop();
  });

  execSuite(3, (name) => LegacySsh.create(name).configure(optionsOf()).attach());

  test('[legacy-t238] shellQuote makes one word of a value, nothing expanded (legacy-4)', async () => {
    const ssh = LegacySsh.create('quoted').configure(optionsOf()).attach();
    await ssh.connect();
    try {
      const value = "it's $HOME `id` *";
      assert.equal((await ssh.exec(`printf %s ${shellQuote.of(value)}`)).stdout, value);
    } finally {
      await ssh.close();
    }
  });

  describe('a timed-out command (legacy-4)', () => {
    /** ssh2's private protocol of a client, as `LegacySsh` reaches it. */
    const protocolOf = (ssh: LegacySsh): { signal?: unknown } =>
      (ssh.native as unknown as { _protocol: { signal?: unknown } })._protocol;

    test('[legacy-t239] a timeout sends KILL to the command, though its stdin ended', async () => {
      const ssh = LegacySsh.create('killed').configure(optionsOf()).attach();
      try {
        await ssh.connect();
        const before = server.signals.length;
        const error = await testTool.rejectionOf(ssh.exec('sleep 5', { timeoutMs: 200 }));
        assert.ok(error instanceof LegacyTimeoutError);
        await vi.waitFor(() => {
          assert.deepEqual(server.signals.slice(before), ['KILL']);
        });
        assert.equal((await ssh.exec('echo ok')).stdout, 'ok\n');
      } finally {
        await ssh.close();
      }
    });

    test('[legacy-t240] a command that ends in time gets no signal', async () => {
      const ssh = LegacySsh.create('ended').configure(optionsOf()).attach();
      try {
        await ssh.connect();
        const before = server.signals.length;
        assert.equal((await ssh.exec('echo ok', { timeoutMs: 5000 })).stdout, 'ok\n');
        assert.equal((await ssh.exec('echo ok')).stdout, 'ok\n');
        assert.equal(server.signals.length, before);
      } finally {
        await ssh.close();
      }
    });

    test('[legacy-t241] an ssh2 without the private signal only closes the channel and warns the developer once', async () => {
      developerWarnings.$testReset();
      const spy = vi.spyOn(developerWarnings, 'emit');
      const ssh = LegacySsh.create('unsignalled').configure(optionsOf()).attach();
      try {
        await ssh.connect();
        protocolOf(ssh).signal = undefined;
        const before = server.signals.length;
        for (const attempt of [1, 2]) {
          const error = await testTool.rejectionOf(ssh.exec('sleep 5', { timeoutMs: 200 }));
          assert.ok(error instanceof LegacyTimeoutError, String(attempt));
        }
        assert.equal((await ssh.exec('echo ok')).stdout, 'ok\n');
        assert.equal(server.signals.length, before);
        // Asked twice, logged once: the same key and message are never logged again.
        assert.deepEqual(
          spy.mock.calls.map((c) => c[0].key),
          Array.from({ length: 2 }, () => 'leyyo.legacy.ssh.signal.missing'),
        );
        assert.deepEqual(
          spy.mock.results.map((r) => r.value as unknown),
          [true, false],
        );
      } finally {
        spy.mockRestore();
        developerWarnings.$testReset();
        await ssh.close();
      }
    });

    test('[legacy-t242] a signal that ssh2 refuses to send never breaks the timeout', async () => {
      const ssh = LegacySsh.create('refused').configure(optionsOf()).attach();
      try {
        await ssh.connect();
        protocolOf(ssh).signal = (): never => {
          throw new Error('Not connected');
        };
        const error = await testTool.rejectionOf(ssh.exec('sleep 5', { timeoutMs: 200 }));
        assert.ok(error instanceof LegacyTimeoutError);
        testMatch.like(error.params, { op: 'exec' });
      } finally {
        await ssh.close();
      }
    });
  });

  describe('connection', () => {
    test('[legacy-t182] connects again on the next operation after a drop', async () => {
      const ssh = LegacySsh.create('drop').configure(optionsOf()).attach();
      await ssh.connect();
      const client = ssh.native;
      const before = server.logins;
      server.drop();
      await vi.waitFor(async () => {
        assert.equal((await ssh.exec('echo again')).stdout, 'again\n');
      });
      assert.equal(ssh.native, client);
      assert.equal(server.logins, before + 1);
      await ssh.close();
    });

    test('[legacy-t271] a command whose connection drops or closes fails, never a result with half its output', async () => {
      const ssh = LegacySsh.create('cut').configure(optionsOf()).attach();
      await ssh.connect();
      // In an object: an async function would wait for the promise itself.
      const started = async (name: string): Promise<{ failed: Promise<unknown> }> => {
        const failed = testTool.rejectionOf(ssh.exec(`echo part; touch ${name}; exec sleep 30`));
        await vi.waitFor(() => {
          assert.ok(existsSync(join(server.folder, name)));
        });
        await testTool.settle(50);
        return { failed };
      };
      const dropped = await started('dropped');
      server.drop();
      const error = await dropped.failed;
      assert.ok(error instanceof LegacyUnavailableError);
      testMatch.like(error.params, { op: 'exec' });
      await vi.waitFor(async () => {
        assert.equal((await ssh.exec('echo again')).stdout, 'again\n');
      });
      const closed = await started('closed');
      await ssh.close();
      assert.ok((await closed.failed) instanceof LegacyUnavailableError);
    });

    test('[legacy-t275] a password prompt without a password stops the open; nothing empty is sent', async () => {
      const ssh = LegacySsh.create('prompted')
        .configure({ ...optionsOf(), password: undefined })
        .native({ tryKeyboard: true })
        .attach();
      const before = server.answers.length;
      const error = await testTool.rejectionOf(ssh.connect());
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.legacy.ssh.missing-password');
      assert.equal(server.answers.length, before);
      assert.equal(ssh.isConnected, false);
      // An empty password given on purpose is an answer.
      const empty = LegacySsh.create('empty')
        .configure({ ...optionsOf(), password: '' })
        .native({ tryKeyboard: true })
        .attach();
      assert.ok((await testTool.rejectionOf(empty.connect())) instanceof LegacyAuthenticationError);
      testMatch.same(server.answers.slice(before), ['']);
    });

    test('[legacy-t276] a channel closed without an exit status fails the command, never a result without a code', async () => {
      const ssh = LegacySsh.create('no-status').configure(optionsOf()).attach();
      try {
        await ssh.connect();
        const error = await testTool.rejectionOf(ssh.exec(NO_STATUS));
        assert.ok(error instanceof LegacyUnavailableError);
        testMatch.like(error.params, { op: 'exec' });
        assert.equal((await ssh.exec('echo ok')).stdout, 'ok\n');
      } finally {
        await ssh.close();
      }
    });

    test('[legacy-t281] a server that never sends an exit status answers ping, and its commands do not mark the connection down', async () => {
      const own = await startFakeSshServer(true);
      const ssh = LegacySsh.create('statusless')
        .configure({
          ...optionsOf(),
          port: own.port,
          hostFingerprint: own.fingerprint,
          eager: true,
        })
        .optional()
        .attach();
      const host = new LegacyHost();
      try {
        await host.connect();
        const isUp = (): boolean | undefined => connections.find('legacy', 'statusless')?.isUp;
        await ssh.ping();
        assert.ok((await testTool.rejectionOf(ssh.exec('ls'))) instanceof LegacyUnavailableError);
        assert.equal(isUp(), true);
        own.drop();
        await vi.waitFor(async () => {
          await ssh.ping();
        });
        assert.equal(isUp(), true);
        await own.stop();
        assert.ok((await testTool.rejectionOf(ssh.exec('ls'))) instanceof LegacyUnavailableError);
        assert.equal(isUp(), false);
      } finally {
        await host.close();
        await own.stop();
      }
    });

    test('[legacy-t183] logs in with a private key', async () => {
      const ssh = LegacySsh.create('key')
        .configure({ ...optionsOf(), password: undefined, privateKey: server.userKey })
        .attach();
      await ssh.connect();
      assert.equal((await ssh.exec('echo key')).stdout, 'key\n');
      await ssh.close();
    });

    test('[legacy-t184] a wrong password is LegacyAuthenticationError', async () => {
      const ssh = LegacySsh.create('wrong')
        .configure({ ...optionsOf(), password: 'wrong' })
        .attach();
      const error = await testTool.rejectionOf(ssh.connect());
      assert.ok(error instanceof LegacyAuthenticationError);
      testMatch.like(error.params, {
        connection: 'wrong',
        op: 'connect',
      });
    });

    test('[legacy-t185] a host key other than hostFingerprint is LegacyAuthenticationError', async () => {
      const ssh = LegacySsh.create('host')
        .configure({
          ...optionsOf(),
          hostFingerprint: 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        })
        .attach();
      await assert.rejects(ssh.connect(), LegacyAuthenticationError);
    });

    test('[legacy-t186] without hostFingerprint the connection does not open', async () => {
      const ssh = LegacySsh.create('unverified')
        .configure({ ...optionsOf(), hostFingerprint: undefined })
        .attach();
      const error = await testTool.rejectionOf(ssh.connect());
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.legacy.ssh.missing-host-fingerprint');
      assert.equal(ssh.isConnected, false);
    });

    test('[legacy-t187] a refused port is LegacyUnavailableError', async () => {
      const ssh = LegacySsh.create('refused')
        .configure({ ...optionsOf(), port: 1 })
        .attach();
      await assert.rejects(ssh.connect(), LegacyUnavailableError);
    });

    test('[legacy-t188] nothing runs before connect or after close', async () => {
      const ssh = LegacySsh.create('closed').configure(optionsOf()).attach();
      await assert.rejects(ssh.exec('true'), LegacyUnavailableError);
      await assert.rejects(ssh.ping(), LegacyUnavailableError);
      await ssh.connect();
      await ssh.close();
      await assert.rejects(ssh.exec('true'), LegacyUnavailableError);
    });

    test('[legacy-t189] an environment variable of exec has a variable name', async () => {
      const ssh = LegacySsh.create('env').configure(optionsOf()).attach();
      await ssh.connect();
      const error = await testTool.rejectionOf(ssh.exec('true', { env: { 'A-B': 'x' } }));
      assert.ok(error instanceof LegacyRequestError);
      testMatch.like(error.params, { op: 'exec', key: 'A-B' });
      await ssh.close();
    });

    test('[legacy-t191] a stdin stream that fails ends the command with its error', async () => {
      const ssh = LegacySsh.create('stdin').configure(optionsOf()).attach();
      await ssh.connect();
      const missing = createReadStream('/leyyo-missing-folder/stdin.txt');
      const error = await testTool.rejectionOf(ssh.exec('cat', { stdin: missing }));
      assert.ok(error instanceof LegacySystemError);
      testMatch.like(error.params, { op: 'exec' });
      assert.equal((await ssh.exec('echo ok')).stdout, 'ok\n');
      await ssh.close();
    });

    test('[legacy-t192] output over maxOutputBytes stops the command', async () => {
      const ssh = LegacySsh.create('output').configure(optionsOf()).attach();
      await ssh.connect();
      const error = await testTool.rejectionOf(
        ssh.exec('while :; do echo 0123456789; done', { maxOutputBytes: 10_000 }),
      );
      assert.ok(error instanceof LegacyQuotaError);
      testMatch.like(error.params, {
        op: 'exec',
        maxOutputBytes: 10_000,
      });
      assert.equal((await ssh.exec('echo 1234', { maxOutputBytes: 5 })).stdout, '1234\n');
      assert.equal((await ssh.exec('echo ok')).stdout, 'ok\n');
      await ssh.close();
    });

    test('[legacy-t193] a reconnect that a close overtook ends when it is ready; no session stays open', async () => {
      const ssh = LegacySsh.create('overtaken').configure(optionsOf()).attach();
      await ssh.connect();
      const client = ssh.native;
      server.drop();
      await vi.waitFor(() => {
        assert.equal(server.connections, 0);
      });
      await testTool.settle(50);
      const before = server.logins;
      // A close that cannot stop the connect on its way (ssh2's destroy skips a socket it does not
      // see as writable): the connect must end itself once it is ready.
      vi.spyOn(client, 'destroy').mockReturnValue(client);
      const pending = testTool.rejectionOf(ssh.exec('echo late'));
      await ssh.close();
      assert.ok((await pending) instanceof LegacyUnavailableError);
      assert.equal(server.logins, before + 1);
      await vi.waitFor(() => {
        assert.equal(server.connections, 0);
      });
    });

    test('[legacy-t252] an open given up at its deadline leaves the next connection alone when the server answers late', async () => {
      const proxy = await StalledProxy.start(server.port);
      const ssh = LegacySsh.create('given-up')
        .configure({ ...optionsOf(), port: proxy.port })
        .attach();
      try {
        const controller = new AbortController();
        const opening = testTool.rejectionOf(ssh.connect(controller.signal));
        await vi.waitFor(() => {
          assert.equal(proxy.accepted, 1);
        });
        controller.abort();
        assert.ok((await opening) instanceof LegacyUnavailableError);
        await ssh.connect();
        const native = ssh.native;
        proxy.release();
        await testTool.settle(200);
        assert.equal((await ssh.exec('echo live')).stdout, 'live\n');
        assert.equal(ssh.native, native);
        // The one session is the live one, and it did not connect again.
        assert.equal(proxy.accepted, 2);
        await vi.waitFor(() => {
          assert.equal(server.connections, 1);
        });
      } finally {
        await ssh.close();
        await proxy.stop();
      }
    });

    test('[legacy-t194] an error of a ready connection is logged with the error; the next operation connects again', async () => {
      const warned: unknown[][] = [];
      // `warn` is a getter of every logger; it answers a recorder for the test.
      const loggers = Logger.prototype as unknown as Record<'warn', unknown>;
      const spy = vi.spyOn(loggers, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
        warned.push(args);
      });
      const ssh = LegacySsh.create('failed').configure(optionsOf()).attach();
      try {
        await ssh.connect();
        const failure = Object.assign(new Error('Bad packet length'), { level: 'protocol' });
        ssh.native.emit('error', failure);
        assert.deepEqual(
          warned.filter((i) => i[1] === failure),
          [['The SSH connection failed', failure, { connection: 'failed', driver: 'ssh' }]],
        );
        // ssh2 ends the connection after such an error.
        ssh.native.end();
        await vi.waitFor(async () => {
          assert.equal((await ssh.exec('echo again')).stdout, 'again\n');
        });
      } finally {
        spy.mockRestore();
        await ssh.close();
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

    test('[legacy-t211] isHostKeyUnchecked off loopback is refused in every environment; an exception lets it through as unverified', async () => {
      for (const values of [{ DEPLOY_ENV: 'development' }, { IS_LOCAL: 'true' }]) {
        config.load({ sources: [testTool.source(values)] });
        const unchecked = LegacySsh.create('remote')
          .configure({
            ...optionsOf(),
            host: 'batch.invalid',
            hostFingerprint: undefined,
            isHostKeyUnchecked: true,
          })
          .attach();
        const refused = await testTool.rejectionOf(unchecked.connect());
        assert.equal((refused as DeveloperError).code, 'leyyo.core.transport.refused');
        assert.equal(unchecked.isConnected, false);
        legacies.$testReset();
        config.$testReset();
      }
      load('production');
      const excepted = LegacySsh.create('closed-network')
        .configure({
          ...optionsOf(),
          host: 'batch.invalid',
          hostFingerprint: undefined,
          isHostKeyUnchecked: true,
          insecure: { reason: 'batch host on a closed network' },
        })
        .attach();
      // Let through by the policy, it fails on the network: the host does not exist.
      await assert.rejects(excepted.connect(), LegacyUnavailableError);
      testMatch.like(transportPolicy.exceptions(), [
        {
          kind: 'ssh',
          name: 'closed-network',
          address: 'batch.invalid:' + String(server.port),
          tls: 'unverified',
          hasCredentials: true,
          reason: 'batch host on a closed network',
        },
      ]);
    });

    test('[legacy-t212] isHostKeyUnchecked opens to a loopback server in production; a pinned host key is reported verified', async () => {
      load('production');
      const reported: unknown[] = [];
      const check = transportPolicy.check.bind(transportPolicy);
      vi.spyOn(transportPolicy, 'check').mockImplementation((connection) => {
        reported.push(connection);
        return check(connection);
      });
      const local = LegacySsh.create('local')
        .configure({ ...optionsOf(), hostFingerprint: undefined, isHostKeyUnchecked: true })
        .attach();
      await local.connect();
      assert.equal((await local.exec('echo ok')).code, 0);
      await local.close();
      const pinned = LegacySsh.create('pinned').configure(optionsOf()).attach();
      await pinned.connect();
      await pinned.close();
      testMatch.like(reported, [
        { kind: 'ssh', name: 'local', tls: 'unverified' },
        { kind: 'ssh', name: 'pinned', tls: 'verified', hasCredentials: true },
      ]);
      testMatch.same(transportPolicy.exceptions(), []);
    });

    test('[legacy-t213] LEGACY_SSH_INSECURE_REASON is the exception of the config; a blank reason is refused in production', async () => {
      load('production', {
        LEGACY_SSH_HOST: 'batch.invalid',
        LEGACY_SSH_USER: 'deploy',
        LEGACY_SSH_PASSWORD: 'p',
        LEGACY_SSH_IS_HOST_KEY_UNCHECKED: 'true',
        LEGACY_SSH_INSECURE_REASON: 'batch host on a closed network',
      });
      const ssh = LegacySsh.create().configure(LEGACY_SSH_CONFIG).attach();
      testMatch.like(ssh.$leyyo.options(), {
        insecure: { reason: 'batch host on a closed network' },
      });
      await assert.rejects(ssh.connect(), LegacyUnavailableError);
      testMatch.like(transportPolicy.exceptions(), [{ kind: 'ssh', address: 'batch.invalid:22' }]);
      const blank = LegacySsh.create('blank')
        .configure({
          ...optionsOf(),
          host: 'batch.invalid',
          hostFingerprint: undefined,
          isHostKeyUnchecked: true,
          insecure: { reason: '' },
        })
        .attach();
      const refused = await testTool.rejectionOf(blank.connect());
      assert.equal((refused as DeveloperError).code, 'leyyo.core.transport.no-reason');
    });
  });

  describe('a server that stops answering', () => {
    let dead: FakeSshServer;
    const deadOptions = (): LegacySshOptions => ({
      host: '127.0.0.1',
      port: dead.port,
      user: FAKE_USER,
      password: FAKE_PASSWORD,
      hostFingerprint: dead.fingerprint,
    });

    beforeEach(async () => {
      dead = await startFakeSshServer();
    });

    afterEach(async () => {
      vi.useRealTimers();
      await dead.stop();
    });

    test('[legacy-t195] exec fails after the default timeoutMs of 5 minutes; 0 waits without a limit', async () => {
      const ssh = LegacySsh.create('dead-exec').configure(deadOptions()).attach();
      const unlimited = LegacySsh.create('dead-unlimited')
        .configure({ ...deadOptions(), timeoutMs: 0 })
        .attach();
      await ssh.connect();
      await unlimited.connect();
      dead.freeze();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const pending = testTool.rejectionOf(ssh.exec('echo never'));
      let isOpenEnded = true;
      const ended = (): void => {
        isOpenEnded = false;
      };
      void unlimited.exec('echo never').then(ended, ended);
      await vi.advanceTimersByTimeAsync(299_000);
      assert.equal(await Promise.race([pending, Promise.resolve('waiting')]), 'waiting');
      await vi.advanceTimersByTimeAsync(1_000);
      const error = await pending;
      assert.ok(error instanceof LegacyTimeoutError);
      testMatch.like(error.params, {
        op: 'exec',
        timeoutMs: 300_000,
      });
      await vi.advanceTimersByTimeAsync(3_600_000);
      assert.equal(isOpenEnded, true);
      vi.useRealTimers();
      for (const client of [ssh.native, unlimited.native]) {
        client.destroy();
      }
      await ssh.close();
      await unlimited.close();
    });

    test('[legacy-t196] keepalive is on by default (15 s, 3 times) and drops a dead connection', async () => {
      const ssh = LegacySsh.create('dead-keepalive').configure(deadOptions()).attach();
      await ssh.connect();
      const { config: given } = ssh.native as unknown as {
        config: { keepaliveInterval: number; keepaliveCountMax: number };
      };
      testMatch.like(given, { keepaliveInterval: 15_000, keepaliveCountMax: 3 });
      await ssh.close();
      const quick = LegacySsh.create('dead-quick')
        .configure({ ...deadOptions(), keepaliveIntervalMs: 50, keepaliveCountMax: 2 })
        .attach();
      await quick.connect();
      dead.freeze();
      const startedAt = Date.now();
      // Without keepalive the command would wait for the 5 minutes of timeoutMs.
      const error = await testTool.rejectionOf(quick.exec('echo never'));
      assert.ok(error instanceof LegacyUnavailableError);
      assert.ok(Date.now() - startedAt < 3_000);
      await quick.close();
    });

    test('[legacy-t197] keepaliveIntervalMs 0 turns keepalive off', async () => {
      const ssh = LegacySsh.create('no-keepalive')
        .configure({ ...deadOptions(), keepaliveIntervalMs: 0 })
        .attach();
      await ssh.connect();
      const { config: given } = ssh.native as unknown as { config: { keepaliveInterval: number } };
      assert.equal(given.keepaliveInterval, 0);
      await ssh.close();
    });

    test('[legacy-t198] close of a dead connection ends after 5 seconds instead of waiting forever', async () => {
      const ssh = LegacySsh.create('dead-close').configure(deadOptions()).attach();
      await ssh.connect();
      const client = ssh.native;
      dead.freeze();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      let isClosed = false;
      const closing = ssh.close().then(() => {
        isClosed = true;
      });
      await vi.advanceTimersByTimeAsync(4_900);
      assert.equal(isClosed, false);
      await vi.advanceTimersByTimeAsync(100);
      vi.useRealTimers();
      await closing;
      assert.equal(isClosed, true);
      await vi.waitFor(() => {
        assert.equal(
          (client as unknown as { _sock: { destroyed: boolean } })._sock.destroyed,
          true,
        );
      });
    });
  });
});

describe('errors without a server', () => {
  test('[legacy-t199] maps the errors of ssh2 by their level, code and reason', () => {
    const ssh = LegacySsh.create().configure({ host: 'h', user: 'u' }).attach();
    const cases: [Error, abstract new (...args: never[]) => object][] = [
      [
        sshError('All configured authentication methods failed', {
          level: 'client-authentication',
        }),
        LegacyAuthenticationError,
      ],
      [
        sshError('Host denied (verification failed)', { level: 'handshake' }),
        LegacyAuthenticationError,
      ],
      [sshError('Handshake failed: no matching cipher', { level: 'handshake' }), LegacySystemError],
      [
        sshError('connect ECONNREFUSED', { level: 'client-socket', code: 'ECONNREFUSED' }),
        LegacyUnavailableError,
      ],
      [
        sshError('Timed out while waiting for handshake', { level: 'client-timeout' }),
        LegacyUnavailableError,
      ],
      [
        sshError('getaddrinfo ENOTFOUND', { level: 'client-dns', code: 'ENOTFOUND' }),
        LegacyUnavailableError,
      ],
      [sshError('read ECONNRESET', { code: 'ECONNRESET' }), LegacyUnavailableError],
      [new Error('Not connected'), LegacyUnavailableError],
      [new Error('No response from server'), LegacyUnavailableError],
      [new Error('Cannot parse privateKey: bad passphrase?'), LegacyAuthenticationError],
      [sshError('(SSH) Channel open failure: open failed', { reason: 4 }), LegacyQuotaError],
      [sshError('(SSH) Channel open failure: prohibited', { reason: 1 }), LegacySystemError],
      [new Error('something else'), LegacySystemError],
    ];
    for (const [error, cls] of cases) {
      assert.ok(ssh.mapError(error) instanceof cls, error.message);
    }
  });
});

describe('config', () => {
  afterEach(() => {
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[legacy-t200] the main connection reads LEGACY_SSH_*, another name its own keys', () => {
    // The keys of the server suite may be set; the default port is checked here.
    vi.stubEnv('LEGACY_SSH_PORT', undefined);
    vi.stubEnv('LEGACY_SSH_HOST', 'one');
    vi.stubEnv('LEGACY_SSH_USER', 'ada');
    vi.stubEnv('LEGACY_SSH_PASSWORD', 'secret');
    vi.stubEnv('LEGACY_SSH_HOST_FINGERPRINT', 'SHA256:abc');
    vi.stubEnv('LEGACY_SSH_TIMEOUT_MS', '5000');
    vi.stubEnv('LEGACY_SSH_BATCH_HOST', 'two');
    vi.stubEnv('LEGACY_SSH_BATCH_PORT', '2222');
    vi.stubEnv('LEGACY_SSH_BATCH_USER', 'bob');
    vi.stubEnv('LEGACY_SSH_BATCH_PRIVATE_KEY', 'key');
    vi.stubEnv('LEGACY_SSH_BATCH_PASSPHRASE', 'phrase');
    vi.stubEnv('LEGACY_SSH_BATCH_CONNECT_TIMEOUT_MS', '1000');
    const main = LegacySsh.create().configure(LEGACY_SSH_CONFIG).attach();
    const batch = LegacySsh.create('batch').configure(LEGACY_SSH_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(main.$leyyo.options(), {
      host: 'one',
      port: 22,
      user: 'ada',
      password: 'secret',
      hostFingerprint: 'SHA256:abc',
      timeoutMs: 5000,
    });
    testMatch.like(batch.$leyyo.options(), {
      host: 'two',
      port: 2222,
      user: 'bob',
      privateKey: 'key',
      passphrase: 'phrase',
      connectTimeoutMs: 1000,
    });
  });

  test('[legacy-t201] reads the keepalive settings', () => {
    vi.stubEnv('LEGACY_SSH_HOST', 'one');
    vi.stubEnv('LEGACY_SSH_USER', 'ada');
    vi.stubEnv('LEGACY_SSH_KEEPALIVE_INTERVAL_MS', '0');
    vi.stubEnv('LEGACY_SSH_KEEPALIVE_COUNT_MAX', '5');
    const main = LegacySsh.create().configure(LEGACY_SSH_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(main.$leyyo.options(), { keepaliveIntervalMs: 0, keepaliveCountMax: 5 });
  });
});

describe('hooks', () => {
  let server: FakeSshServer;

  beforeAll(async () => {
    server = await startFakeSshServer();
  });

  afterAll(async () => {
    await server.stop();
  });

  afterEach(() => {
    legacies.$testReset();
  });

  test('[legacy-t202] a @Secret field given in options goes out as a digest, never in clear', async () => {
    const key = { id: 'k1', secret: 'hook-key' };
    const opened: SourceOpened[] = [];
    legacies.hook({ opened: (e) => void opened.push(e) }, { digestKey: key });
    const ssh = LegacySsh.create('hooked')
      .configure({
        host: '127.0.0.1',
        port: server.port,
        user: FAKE_USER,
        password: FAKE_PASSWORD,
        hostFingerprint: server.fingerprint,
      })
      .attach();
    await ssh.connect();
    await ssh.close();
    await testTool.settle();
    testMatch.like(opened[0], {
      area: 'legacy',
      tech: 'ssh',
      name: 'hooked',
      given: 'options',
      fields: { host: '127.0.0.1', user: FAKE_USER },
    });
    testMatch.same(opened[0]?.fields['password'], sourceHookTool.digest(FAKE_PASSWORD, key));
    assert.ok(!JSON.stringify(opened).includes(`"${FAKE_PASSWORD}"`));
  });

  test('[legacy-t231] a connection of the config reports where its keys came from and that .native was given, never their values', async () => {
    const opened: SourceOpened[] = [];
    legacies.hook({ opened: (e) => void opened.push(e) });
    config.load({
      sources: [
        testTool.source({
          LEGACY_SSH_HOST: '127.0.0.1',
          LEGACY_SSH_PORT: String(server.port),
          LEGACY_SSH_USER: FAKE_USER,
          LEGACY_SSH_PASSWORD: FAKE_PASSWORD,
          LEGACY_SSH_HOST_FINGERPRINT: server.fingerprint,
        }),
      ],
    });
    try {
      const ssh = LegacySsh.create()
        .configure(LEGACY_SSH_CONFIG)
        .native({ localHostname: 'native-only-value' })
        .attach();
      await ssh.connect();
      await ssh.close();
      await testTool.settle();
      testMatch.like(opened[0], { given: 'config', hasNative: true });
      assert.ok((opened[0]?.config?.keys.length ?? 0) > 0);
      // Without a digest key the secret is left out.
      assert.equal(opened[0]?.fields['password'], undefined);
      assert.ok(opened[0]?.omitted.includes('password'));
      const sent = JSON.stringify(opened);
      assert.ok(!sent.includes(FAKE_PASSWORD));
      assert.ok(!sent.includes('native-only-value'));
    } finally {
      config.$testReset();
    }
  });
});
