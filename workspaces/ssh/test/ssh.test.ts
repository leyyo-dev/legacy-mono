import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config, DeveloperError, envSource, sourceHookTool, type SourceOpened } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  LegacyAuthenticationError,
  LegacyQuotaError,
  LegacyRequestError,
  LegacySystemError,
  LegacyTimeoutError,
  LegacyUnavailableError,
  legacies,
} from '@leyyo/legacy';
import { LEGACY_SSH_CONFIG, LegacySsh, type LegacySshOptions } from '@leyyo/legacy-ssh';
import { FAKE_PASSWORD, FAKE_USER, startFakeSshServer, type FakeSshServer } from './server.ts';

// The server suite runs when LEGACY_SSH_HOST is set (the my-openssh container: localhost, port
// 2222, user yelmer), with _PORT, _USER and _PASSWORD; skipped otherwise. The fake server of
// ./server.ts runs the same suite always.
const env = testTool.envOf('LEGACY_SSH');
const host = env['host'];

/** An error of ssh2 with its own fields. */
function sshError(message: string, fields: Record<string, unknown>): Error {
  return Object.assign(new Error(message), fields);
}

afterEach(() => {
  legacies.$testReset();
});

/** What every SSH server must do, the fake one and the real one. */
function execSuite(id: number, attach: (name: string) => LegacySsh): void {
  describe(`[${String(id)}.1] exec`, () => {
    let ssh: LegacySsh;

    beforeAll(async () => {
      ssh = attach(`exec${String(id)}`);
      await ssh.connect();
    });

    afterAll(async () => {
      await ssh.close();
    });

    it(`[${String(id)}.1.1] gives the output, the error output and the exit code`, async () => {
      const result = await ssh.exec('echo out; echo err >&2');
      expect(result).toEqual({ stdout: 'out\n', stderr: 'err\n', code: 0 });
    });

    it(`[${String(id)}.1.2] a non-zero exit code and a signal are results`, async () => {
      expect((await ssh.exec('exit 3')).code).toBe(3);
      const killed = await ssh.exec('kill -TERM $$');
      expect(killed.code).toBeNull();
      expect(killed.signal).toBe('SIGTERM');
    });

    it(`[${String(id)}.1.3] runs in cwd with env`, async () => {
      const result = await ssh.exec('pwd; echo "$LEYYO_A|$LEYYO_B"', {
        cwd: '/tmp',
        env: { LEYYO_A: "it's", LEYYO_B: 'a b' },
      });
      expect(result.stdout).toBe("/tmp\nit's|a b\n");
      const missing = await ssh.exec('pwd', { cwd: '/leyyo-missing-folder' });
      expect(missing.code).toBe(1);
    });

    it(`[${String(id)}.1.4] gives the command its stdin: text, bytes or a stream`, async () => {
      expect((await ssh.exec('cat', { stdin: 'text' })).stdout).toBe('text');
      expect((await ssh.exec('cat', { stdin: new Uint8Array([104, 105]) })).stdout).toBe('hi');
      expect((await ssh.exec('cat', { stdin: Readable.from(['a', 'b']) })).stdout).toBe('ab');
      expect((await ssh.exec('cat')).stdout).toBe('');
    });

    it(`[${String(id)}.1.5] a command longer than its timeout fails; the connection stays`, async () => {
      const error = await testTool.rejectionOf(ssh.exec('sleep 5', { timeoutMs: 200 }));
      expect(error).toBeInstanceOf(LegacyTimeoutError);
      expect(error).not.toBeInstanceOf(LegacyUnavailableError);
      expect((error as LegacyTimeoutError).params).toMatchObject({ op: 'exec' });
      expect((await ssh.exec('echo ok')).stdout).toBe('ok\n');
    });

    it(`[${String(id)}.1.6] ping proves the server answers`, async () => {
      await expect(ssh.ping()).resolves.toBeUndefined();
    });

    it(`[${String(id)}.1.7] runs commands side by side on one connection`, async () => {
      const results = await Promise.all(['1', '2', '3', '4'].map((n) => ssh.exec(`echo ${n}`)));
      expect(results.map((r) => r.stdout)).toEqual(['1\n', '2\n', '3\n', '4\n']);
    });
  });
}

describe.skipIf(host === undefined)('[2] SSH server', () => {
  const options: LegacySshOptions = {
    host: host ?? 'localhost',
    port: Number(env['port'] ?? '22'),
    user: env['user'] ?? 'yelmer',
    password: env['password'],
    hostFingerprint: env['hostFingerprint'],
  };
  execSuite(2, (name) => LegacySsh.create(name).configure(options).attach());

  describe('[2.2] login', () => {
    it('[2.2.1] a wrong password is LegacyAuthenticationError', async () => {
      const ssh = LegacySsh.create('wrong')
        .configure({ ...options, password: 'wrong' })
        .attach();
      await expect(ssh.connect()).rejects.toThrow(LegacyAuthenticationError);
    });
  });
});

describe('[3] fake SSH server', () => {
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

  describe('[3.2] connection', () => {
    it('[3.2.1] connects again on the next operation after a drop', async () => {
      const ssh = LegacySsh.create('drop').configure(optionsOf()).attach();
      await ssh.connect();
      const client = ssh.native;
      const before = server.logins;
      server.drop();
      await vi.waitFor(async () => {
        expect((await ssh.exec('echo again')).stdout).toBe('again\n');
      });
      expect(ssh.native).toBe(client);
      expect(server.logins).toBe(before + 1);
      await ssh.close();
    });

    it('[3.2.2] logs in with a private key', async () => {
      const ssh = LegacySsh.create('key')
        .configure({ ...optionsOf(), password: undefined, privateKey: server.userKey })
        .attach();
      await ssh.connect();
      expect((await ssh.exec('echo key')).stdout).toBe('key\n');
      await ssh.close();
    });

    it('[3.2.3] a wrong password is LegacyAuthenticationError', async () => {
      const ssh = LegacySsh.create('wrong')
        .configure({ ...optionsOf(), password: 'wrong' })
        .attach();
      const error = await testTool.rejectionOf(ssh.connect());
      expect(error).toBeInstanceOf(LegacyAuthenticationError);
      expect((error as LegacyAuthenticationError).params).toMatchObject({
        connection: 'wrong',
        op: 'connect',
      });
    });

    it('[3.2.4] a host key other than hostFingerprint is LegacyAuthenticationError', async () => {
      const ssh = LegacySsh.create('host')
        .configure({
          ...optionsOf(),
          hostFingerprint: 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        })
        .attach();
      await expect(ssh.connect()).rejects.toThrow(LegacyAuthenticationError);
    });

    it('[3.2.5] without hostFingerprint the connection does not open', async () => {
      const ssh = LegacySsh.create('unverified')
        .configure({ ...optionsOf(), hostFingerprint: undefined })
        .attach();
      const error = await testTool.rejectionOf(ssh.connect());
      expect(error).toBeInstanceOf(DeveloperError);
      expect((error as DeveloperError).code).toBe('leyyo.legacy.ssh.missing-host-fingerprint');
      expect(ssh.isConnected).toBe(false);
      // isHostKeyUnchecked is refused outside a developer machine (no config loaded here).
      const unchecked = LegacySsh.create('unchecked')
        .configure({ ...optionsOf(), hostFingerprint: undefined, isHostKeyUnchecked: true })
        .attach();
      const refused = await testTool.rejectionOf(unchecked.connect());
      expect((refused as DeveloperError).code).toBe('leyyo.legacy.ssh.host-key-unchecked');
    });

    it('[3.2.6] a refused port is LegacyUnavailableError', async () => {
      const ssh = LegacySsh.create('refused')
        .configure({ ...optionsOf(), port: 1 })
        .attach();
      await expect(ssh.connect()).rejects.toThrow(LegacyUnavailableError);
    });

    it('[3.2.7] nothing runs before connect or after close', async () => {
      const ssh = LegacySsh.create('closed').configure(optionsOf()).attach();
      await expect(ssh.exec('true')).rejects.toThrow(LegacyUnavailableError);
      await expect(ssh.ping()).rejects.toThrow(LegacyUnavailableError);
      await ssh.connect();
      await ssh.close();
      await expect(ssh.exec('true')).rejects.toThrow(LegacyUnavailableError);
    });

    it('[3.2.8] an environment variable of exec has a variable name', async () => {
      const ssh = LegacySsh.create('env').configure(optionsOf()).attach();
      await ssh.connect();
      const error = await testTool.rejectionOf(ssh.exec('true', { env: { 'A-B': 'x' } }));
      expect(error).toBeInstanceOf(LegacyRequestError);
      expect((error as LegacyRequestError).params).toMatchObject({ op: 'exec', key: 'A-B' });
      await ssh.close();
    });

    it('[3.2.9] isHostKeyUnchecked connects on a developer machine without hostFingerprint', async () => {
      vi.stubEnv('IS_LOCAL', 'true');
      vi.stubEnv('DEPLOY_ENV', 'production');
      config.load({ sources: [envSource()] });
      try {
        const ssh = LegacySsh.create('local')
          .configure({ ...optionsOf(), hostFingerprint: undefined, isHostKeyUnchecked: true })
          .attach();
        await ssh.connect();
        expect((await ssh.exec('echo ok')).code).toBe(0);
        await ssh.close();
      } finally {
        config.$testReset();
        vi.unstubAllEnvs();
      }
    });

    it('[3.2.10] a stdin stream that fails ends the command with its error', async () => {
      const ssh = LegacySsh.create('stdin').configure(optionsOf()).attach();
      await ssh.connect();
      const missing = createReadStream('/leyyo-missing-folder/stdin.txt');
      const error = await testTool.rejectionOf(ssh.exec('cat', { stdin: missing }));
      expect(error).toBeInstanceOf(LegacySystemError);
      expect((error as LegacySystemError).params).toMatchObject({ op: 'exec' });
      expect((await ssh.exec('echo ok')).stdout).toBe('ok\n');
      await ssh.close();
    });

    it('[3.2.11] output over maxOutputBytes stops the command', async () => {
      const ssh = LegacySsh.create('output').configure(optionsOf()).attach();
      await ssh.connect();
      const error = await testTool.rejectionOf(
        ssh.exec('while :; do echo 0123456789; done', { maxOutputBytes: 10_000 }),
      );
      expect(error).toBeInstanceOf(LegacyQuotaError);
      expect((error as LegacyQuotaError).params).toMatchObject({
        op: 'exec',
        maxOutputBytes: 10_000,
      });
      expect((await ssh.exec('echo 1234', { maxOutputBytes: 5 })).stdout).toBe('1234\n');
      expect((await ssh.exec('echo ok')).stdout).toBe('ok\n');
      await ssh.close();
    });

    it('[3.2.12] a reconnect that a close overtook ends when it is ready; no session stays open', async () => {
      const ssh = LegacySsh.create('overtaken').configure(optionsOf()).attach();
      await ssh.connect();
      const client = ssh.native;
      server.drop();
      await vi.waitFor(() => {
        expect(server.connections).toBe(0);
      });
      await testTool.settle(50);
      const before = server.logins;
      // A close that cannot stop the connect on its way (ssh2's destroy skips a socket it does not
      // see as writable): the connect must end itself once it is ready.
      vi.spyOn(client, 'destroy').mockReturnValue(client);
      const pending = testTool.rejectionOf(ssh.exec('echo late'));
      await ssh.close();
      expect(await pending).toBeInstanceOf(LegacyUnavailableError);
      expect(server.logins).toBe(before + 1);
      await vi.waitFor(() => {
        expect(server.connections).toBe(0);
      });
    });
  });

  describe('[3.3] a server that stops answering', () => {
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

    it('[3.3.1] exec fails after the default timeoutMs of 5 minutes; 0 waits without a limit', async () => {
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
      expect(await Promise.race([pending, Promise.resolve('waiting')])).toBe('waiting');
      await vi.advanceTimersByTimeAsync(1_000);
      const error = await pending;
      expect(error).toBeInstanceOf(LegacyTimeoutError);
      expect((error as LegacyTimeoutError).params).toMatchObject({
        op: 'exec',
        timeoutMs: 300_000,
      });
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(isOpenEnded).toBe(true);
      vi.useRealTimers();
      for (const client of [ssh.native, unlimited.native]) {
        client.destroy();
      }
      await ssh.close();
      await unlimited.close();
    });

    it('[3.3.2] keepalive is on by default (15 s, 3 times) and drops a dead connection', async () => {
      const ssh = LegacySsh.create('dead-keepalive').configure(deadOptions()).attach();
      await ssh.connect();
      const { config: given } = ssh.native as unknown as {
        config: { keepaliveInterval: number; keepaliveCountMax: number };
      };
      expect(given).toMatchObject({ keepaliveInterval: 15_000, keepaliveCountMax: 3 });
      await ssh.close();
      const quick = LegacySsh.create('dead-quick')
        .configure({ ...deadOptions(), keepaliveIntervalMs: 50, keepaliveCountMax: 2 })
        .attach();
      await quick.connect();
      dead.freeze();
      const startedAt = Date.now();
      // Without keepalive the command would wait for the 5 minutes of timeoutMs.
      const error = await testTool.rejectionOf(quick.exec('echo never'));
      expect(error).toBeInstanceOf(LegacyUnavailableError);
      expect(Date.now() - startedAt).toBeLessThan(3_000);
      await quick.close();
    });

    it('[3.3.3] keepaliveIntervalMs 0 turns keepalive off', async () => {
      const ssh = LegacySsh.create('no-keepalive')
        .configure({ ...deadOptions(), keepaliveIntervalMs: 0 })
        .attach();
      await ssh.connect();
      const { config: given } = ssh.native as unknown as { config: { keepaliveInterval: number } };
      expect(given.keepaliveInterval).toBe(0);
      await ssh.close();
    });

    it('[3.3.4] close of a dead connection ends after 5 seconds instead of waiting forever', async () => {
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
      expect(isClosed).toBe(false);
      await vi.advanceTimersByTimeAsync(100);
      vi.useRealTimers();
      await closing;
      expect(isClosed).toBe(true);
      await vi.waitFor(() => {
        expect((client as unknown as { _sock: { destroyed: boolean } })._sock.destroyed).toBe(true);
      });
    });
  });
});

describe('[4.1] errors without a server', () => {
  it('[4.1.1] maps the errors of ssh2 by their level, code and reason', () => {
    const ssh = LegacySsh.create().configure({ host: 'h', user: 'u' }).attach();
    const cases: [Error, unknown][] = [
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
      expect(ssh.mapError(error), error.message).toBeInstanceOf(cls);
    }
  });
});

describe('[4.2] config', () => {
  afterEach(() => {
    config.$testReset();
    vi.unstubAllEnvs();
  });

  it('[4.2.1] the main connection reads LEGACY_SSH_*, another name its own keys', () => {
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
    expect(main.$leyyo.options()).toMatchObject({
      host: 'one',
      port: 22,
      user: 'ada',
      password: 'secret',
      hostFingerprint: 'SHA256:abc',
      timeoutMs: 5000,
    });
    expect(batch.$leyyo.options()).toMatchObject({
      host: 'two',
      port: 2222,
      user: 'bob',
      privateKey: 'key',
      passphrase: 'phrase',
      connectTimeoutMs: 1000,
    });
  });

  it('[4.2.2] reads the keepalive settings', () => {
    vi.stubEnv('LEGACY_SSH_HOST', 'one');
    vi.stubEnv('LEGACY_SSH_USER', 'ada');
    vi.stubEnv('LEGACY_SSH_KEEPALIVE_INTERVAL_MS', '0');
    vi.stubEnv('LEGACY_SSH_KEEPALIVE_COUNT_MAX', '5');
    const main = LegacySsh.create().configure(LEGACY_SSH_CONFIG).attach();
    config.load({ sources: [envSource()] });
    expect(main.$leyyo.options()).toMatchObject({ keepaliveIntervalMs: 0, keepaliveCountMax: 5 });
  });
});

describe('[4.3] hooks', () => {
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

  it('[4.3.1] a @Secret field given in options goes out as a digest, never in clear', async () => {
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
    expect(opened[0]).toMatchObject({
      area: 'legacy',
      tech: 'ssh',
      name: 'hooked',
      given: 'options',
      fields: { host: '127.0.0.1', user: FAKE_USER },
    });
    expect(opened[0]?.fields['password']).toEqual(sourceHookTool.digest(FAKE_PASSWORD, key));
    expect(JSON.stringify(opened)).not.toContain(`"${FAKE_PASSWORD}"`);
  });
});
