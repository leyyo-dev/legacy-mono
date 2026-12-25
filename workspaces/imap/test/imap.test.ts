import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { PassThrough, Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { config, DeveloperError, envSource, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  LegacyAuthenticationError,
  LegacyConflictError,
  LegacyNotFoundError,
  LegacyQuotaError,
  LegacyRequestError,
  LegacySystemError,
  LegacyTimeoutError,
  LegacyUnavailableError,
  legacies,
} from '@leyyo/legacy';
import { LEGACY_IMAP_CONFIG, LegacyImap, type LegacyImapOptions } from '@leyyo/legacy-imap';
import { imapflow } from '@leyyo/legacy-imap/sdk';
import { vitestKit } from '@leyyo/test/vitest';

// The server tests run when LEGACY_IMAP_HOST is set (ly-greenmail: 127.0.0.1, port 33993 with
// _SECURE=true, or 33143 with _SECURE=false), with _PORT, _SECURE, _USER and _PASSWORD of the leyyo
// catalog's "Env" block; skipped otherwise. GreenMail's certificate is self-signed and its port
// 33143 offers no STARTTLS, so the tests relax both through .native(...).
const env = testTool.envOf('LEGACY_IMAP');
const host = env['host'];
const server: LegacyImapOptions = {
  host: host ?? '127.0.0.1',
  port: Number(env['port'] ?? '33993'),
  secure: env['secure'] !== 'false',
  user: env['user'] ?? 'leyyo',
  password: env['password'],
};
const relaxed = { tls: { rejectUnauthorized: false }, doSTARTTLS: false } as const;

const offline: LegacyImapOptions = { host: '127.0.0.1', port: 1, user: 'u', password: 'p' };

/** An RFC 5322 message with a text part and an attachment. */
const message = (subject: string): string =>
  [
    'From: Ada <ada@example.com>',
    'To: leyyo@localhost',
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="b1"',
    '',
    '--b1',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Hello from leyyo',
    '--b1',
    'Content-Type: text/plain; name="note.txt"',
    'Content-Disposition: attachment; filename="note.txt"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('attached text').toString('base64'),
    '--b1--',
    '',
  ].join('\r\n');

afterEach(() => {
  legacies.$testReset();
  // restoreMocks runs before each test, not before the beforeAll of the server suite.
  vi.restoreAllMocks();
});

describe('IMAP without a server', () => {
  // The driver loads imapflow on its first open (a refused one here); the errors of the library
  // that the mapping tests create exist for the driver from then on.
  beforeAll(async () => {
    const loader = LegacyImap.create('library-load').configure(offline).attach();
    await loader.connect().catch(() => undefined);
    legacies.$testReset();
  });

  test('[legacy-t76] a password or an access token is required', async () => {
    const db = LegacyImap.create('no-credentials').configure({ host: 'x', user: 'u' }).attach();
    await assert.rejects(
      db.connect(),
      testMatch.error({
        code: 'leyyo.legacy.imap.missing-credentials',
      }),
    );
    await assert.rejects(db.connect(), DeveloperError);
  });

  test('[legacy-t77] runs nothing before connect; a refused connection is unavailable', async () => {
    const db = LegacyImap.create('closed').configure(offline).attach();
    await assert.rejects(db.mailboxes(), LegacyUnavailableError);
    await assert.rejects(db.connect(), LegacyUnavailableError);
    assert.throws(() => db.native, DeveloperError);
  });

  test('[legacy-t254] a client given up at the deadline of the open is closed and never replaces the live one', async () => {
    const gate = Promise.withResolvers<undefined>();
    const flows: unknown[] = [];
    vi.spyOn(imapflow.ImapFlow.prototype, 'connect').mockImplementation(async function (
      this: InstanceType<typeof imapflow.ImapFlow>,
    ) {
      flows.push(this);
      if (flows.length === 1) {
        await gate.promise;
      }
      this.usable = true;
    });
    vi.spyOn(imapflow.ImapFlow.prototype, 'list').mockResolvedValue([]);
    const closed: unknown[] = [];
    vi.spyOn(imapflow.ImapFlow.prototype, 'close').mockImplementation(function (this: unknown) {
      closed.push(this);
    });
    vi.spyOn(imapflow.ImapFlow.prototype, 'logout').mockImplementation(function (this: unknown) {
      closed.push(this);
      return Promise.resolve();
    });
    const db = LegacyImap.create('given-up').configure(offline).attach();
    const controller = new AbortController();
    const opening = testTool.rejectionOf(db.connect(controller.signal));
    await vi.waitFor(() => {
      assert.equal(flows.length, 1);
    });
    controller.abort();
    assert.ok((await opening) instanceof LegacyUnavailableError);
    await db.connect();
    gate.resolve(undefined);
    await vi.waitFor(() => {
      assert.ok(closed.includes(flows[0]));
    });
    await testTool.settle(10);
    assert.equal(db.native, flows[1]);
    assert.ok(!closed.includes(flows[1]));
    await db.mailboxes();
    assert.equal(flows.length, 2, 'the live client is still in use');
    await db.close();
  });

  test('[legacy-t78] maps the errors of imapflow by their code, response code and status', () => {
    const db = LegacyImap.create('errors').configure(offline).attach();
    const error = (fields: Record<string, unknown>): Error =>
      Object.assign(new Error('imap'), fields);
    const cases: [Error, abstract new (...args: never[]) => object][] = [
      [new imapflow.AuthenticationFailure('no'), LegacyAuthenticationError],
      [error({ authenticationFailed: true }), LegacyAuthenticationError],
      [error({ serverResponseCode: 'AUTHENTICATIONFAILED' }), LegacyAuthenticationError],
      [error({ mailboxMissing: true, responseStatus: 'NO' }), LegacyNotFoundError],
      [error({ serverResponseCode: 'NONEXISTENT' }), LegacyNotFoundError],
      [error({ serverResponseCode: 'TRYCREATE' }), LegacyNotFoundError],
      [error({ serverResponseCode: 'ALREADYEXISTS' }), LegacyConflictError],
      [error({ serverResponseCode: 'OVERQUOTA' }), LegacyQuotaError],
      [error({ serverResponseCode: 'LIMIT' }), LegacyQuotaError],
      [error({ code: 'ETHROTTLE' }), LegacyQuotaError],
      [error({ code: 'ECONNREFUSED' }), LegacyUnavailableError],
      [error({ code: 'NoConnection' }), LegacyUnavailableError],
      [error({ code: 'CONNECT_TIMEOUT' }), LegacyUnavailableError],
      [error({ tlsFailed: true }), LegacyUnavailableError],
      [error({ serverResponseCode: 'UNAVAILABLE' }), LegacyTimeoutError],
      [error({ responseStatus: 'BAD' }), LegacyRequestError],
      [error({ code: 'InvalidSequenceSet' }), LegacyRequestError],
      [error({ responseStatus: 'NO' }), LegacySystemError],
      [new Error('other'), LegacySystemError],
    ];
    for (const [e, cls] of cases) {
      assert.ok(db.mapError(e) instanceof cls, JSON.stringify(e));
    }
  });

  test('[legacy-t79] the options win over .native(...); the access token over the password', async () => {
    const connect = vi.spyOn(imapflow.ImapFlow.prototype, 'connect').mockResolvedValue();
    const db = LegacyImap.create('native')
      .configure({ ...offline, secure: false, accessToken: 'token', connectTimeoutMs: 1000 })
      .native({ port: 2, clientInfo: { name: 'app' } } as never)
      .attach();
    await db.connect();
    assert.equal(connect.mock.calls.length, 1);
    const { options } = db.native as unknown as { options: Record<string, unknown> };
    testMatch.like(options, {
      host: '127.0.0.1',
      port: 1,
      secure: false,
      doSTARTTLS: true,
      connectionTimeout: 1000,
      clientInfo: { name: 'app' },
      auth: { user: 'u', accessToken: 'token' },
    });
    const secure = LegacyImap.create('secure').configure({ host: 'h', user: 'u', password: 'p' });
    const attached = secure.attach();
    await attached.connect();
    testMatch.like((attached.native as unknown as { options: Record<string, unknown> }).options, {
      port: 993,
      secure: true,
      auth: { user: 'u', pass: 'p' },
    });
  });

  test('[legacy-t80] empty UID lists ask nothing of the server', async () => {
    vi.spyOn(imapflow.ImapFlow.prototype, 'connect').mockResolvedValue();
    const db = LegacyImap.create('empty').configure(offline).attach();
    await db.connect();
    // The client is not usable (never really connected): any call to the server would reconnect.
    const reconnect = vi.spyOn(imapflow.ImapFlow.prototype, 'getMailboxLock');
    testMatch.same(await db.fetch('INBOX', []), []);
    assert.equal((await db.move('INBOX', [], 'Archive')).size, 0);
    await db.delete('INBOX', []);
    await db.markSeen('INBOX', []);
    await db.markUnseen('INBOX', []);
    assert.equal(reconnect.mock.calls.length, 0);
  });

  test('[legacy-t81] a reconnect that ends after close is closed, never kept', async () => {
    const proto = imapflow.ImapFlow.prototype;
    let release: (() => void) | undefined;
    const flows: unknown[] = [];
    vi.spyOn(proto, 'connect').mockImplementation(function (this: unknown) {
      flows.push(this);
      // The first connect (the open) ends at once, the reconnect when the test says.
      return flows.length === 1
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            release = resolve;
          });
    });
    const closes = vi.spyOn(proto, 'close').mockImplementation(() => undefined);
    const db = LegacyImap.create('late').configure(offline).attach();
    await db.connect();
    // The client never really connected, so it is not usable: the operation connects again.
    const pending = testTool.rejectionOf(db.mailboxes());
    await vi.waitFor(() => {
      assert.equal(typeof release, 'function');
    });
    await db.close();
    release?.();
    assert.ok((await pending) instanceof LegacyUnavailableError);
    assert.equal(flows.length, 2);
    assert.ok(closes.mock.contexts.includes(flows[1]));
  });

  /** A connection on a fake client: usable, with its lock and download replaced. */
  const fakeOpen = async (
    name: string,
    options: Partial<LegacyImapOptions> = {},
  ): Promise<{ db: LegacyImap; release: ReturnType<typeof vi.fn>; lockOptions: unknown[] }> => {
    const proto = imapflow.ImapFlow.prototype;
    vi.spyOn(proto, 'connect').mockResolvedValue();
    const release = vi.fn();
    const lockOptions: unknown[] = [];
    vi.spyOn(proto, 'getMailboxLock').mockImplementation((_path, given) => {
      lockOptions.push(given);
      return Promise.resolve({ path: 'INBOX', release } as never);
    });
    const db = LegacyImap.create(name)
      .configure({ ...offline, ...options })
      .attach();
    await db.connect();
    (db.native as unknown as { usable: boolean }).usable = true;
    return { db, release, lockOptions };
  };

  test('[legacy-t82] a download nobody reads is destroyed after 60 seconds and frees the mailbox', async () => {
    const { db, release } = await fakeOpen('idle');
    // A message larger than what the streams buffer, so it waits for a reader.
    const content = new PassThrough();
    content.write(Buffer.alloc(256 * 1024));
    vi.spyOn(imapflow.ImapFlow.prototype, 'download').mockResolvedValue({
      meta: {},
      content,
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const stream = await db.download('INBOX', 1);
      const failed = new Promise<unknown>((resolve) => stream.once('error', resolve));
      await vi.advanceTimersByTimeAsync(59_000);
      assert.equal(release.mock.calls.length, 0);
      await vi.advanceTimersByTimeAsync(1_000);
      const error = await failed;
      assert.ok(error instanceof LegacyTimeoutError);
      testMatch.like(error.params, {
        op: 'download',
        idleTimeoutMs: 60_000,
      });
      await vi.waitFor(() => {
        assert.equal(release.mock.calls.length, 1);
      });
      assert.equal(content.destroyed, true);
    } finally {
      vi.useRealTimers();
    }
  });

  test('[legacy-t83] a download read to its end, or destroyed, frees the mailbox once; idle 0 waits', async () => {
    const { db, release } = await fakeOpen('read', { downloadIdleTimeoutMs: 0 });
    const download = vi.spyOn(imapflow.ImapFlow.prototype, 'download');
    download.mockResolvedValueOnce({ meta: {}, content: Readable.from(['a', 'b']) });
    assert.equal(await text(await db.download('INBOX', 1)), 'ab');
    await vi.waitFor(() => {
      assert.equal(release.mock.calls.length, 1);
    });
    const content = new PassThrough();
    download.mockResolvedValueOnce({ meta: {}, content });
    const stream = await db.download('INBOX', 2);
    stream.destroy();
    await vi.waitFor(() => {
      assert.equal(release.mock.calls.length, 2);
    });
    assert.equal(content.destroyed, true);
  });

  test('[legacy-t84] the mailbox lock is waited for 30 seconds by default; then LegacyTimeoutError', async () => {
    const { db, lockOptions } = await fakeOpen('lock');
    vi.spyOn(imapflow.ImapFlow.prototype, 'list').mockResolvedValue([]);
    vi.spyOn(imapflow.ImapFlow.prototype, 'search').mockResolvedValue([]);
    await db.search('INBOX', { all: true });
    testMatch.same(lockOptions, [{ readOnly: true, acquireTimeout: 30_000 }]);
    const { db: off, lockOptions: offOptions } = await fakeOpen('lock-off', { lockTimeoutMs: 0 });
    await off.search('INBOX', { all: true });
    testMatch.same(offOptions.at(-1), { readOnly: true });
    const mapped = db.mapError(
      Object.assign(new Error('Timed out waiting for mailbox lock'), { code: 'LockTimeout' }),
    );
    assert.ok(mapped instanceof LegacyTimeoutError);
    assert.ok(!(mapped instanceof LegacyUnavailableError));
  });

  test('[legacy-t85] a refused command fails with its own logged error, never with the error of a concurrent operation', async () => {
    const { db } = await fakeOpen('watched');
    const proto = imapflow.ImapFlow.prototype;
    const { logger: log } = (
      db.native as unknown as { options: { logger: { warn(e: unknown): void } } }
    ).options;
    /** An error as imapflow makes it for a command the server answered with NO. */
    const refusal = (command: string, serverResponseCode: string): Error =>
      Object.assign(new Error('Command failed'), {
        responseStatus: 'NO',
        serverResponseCode,
        executedCommand: command,
      });
    let release: (() => void) | undefined;
    vi.spyOn(proto, 'messageFlagsAdd').mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          release = () => {
            log.warn({ err: refusal('A7A7 UID STORE 1 +FLAGS (\\Seen)', 'CANNOT') });
            resolve(false);
          };
        }),
    );
    vi.spyOn(proto, 'append').mockImplementation(() => {
      log.warn({ err: refusal('A8A8 APPEND INBOX {120}', 'OVERQUOTA') });
      return Promise.resolve(false);
    });
    const seen = testTool.rejectionOf(db.markSeen('INBOX', [1]));
    await vi.waitFor(() => {
      assert.equal(typeof release, 'function');
    });
    // An APPEND fails while the STORE runs; its error is not the STORE's.
    assert.equal(await db.append('INBOX', 'x'), undefined);
    release?.();
    const failed = await seen;
    assert.ok(failed instanceof LegacyRequestError);
    assert.ok(!(failed instanceof LegacyQuotaError));
    // Only the other operation's error was logged: a system error, not that one.
    vi.spyOn(proto, 'messageFlagsRemove').mockImplementation(() => {
      log.warn({ err: refusal('A9A9 APPEND INBOX {120}', 'OVERQUOTA') });
      return Promise.resolve(false);
    });
    const unseen = await testTool.rejectionOf(db.markUnseen('INBOX', [1]));
    assert.ok(unseen instanceof LegacySystemError);
    // An error of the connection itself (no command) belongs to every operation.
    vi.spyOn(proto, 'messageDelete').mockImplementation(() => {
      log.warn({
        err: Object.assign(new Error('Connection not available'), { code: 'NoConnection' }),
      });
      return Promise.resolve(false);
    });
    vi.spyOn(proto, 'messageMove').mockImplementation(() => {
      log.warn({ err: refusal('A10A10 UID MOVE 1 Archive', 'TRYCREATE') });
      return Promise.resolve(false);
    });
    assert.ok(
      (await testTool.rejectionOf(db.delete('INBOX', [1]))) instanceof LegacyUnavailableError,
    );
    assert.ok(
      (await testTool.rejectionOf(db.move('INBOX', [1], 'Archive'))) instanceof LegacyNotFoundError,
    );
  });

  test('[legacy-t86] a close waits for LOGOUT at most 5 seconds; then the connection is closed', async () => {
    const { db } = await fakeOpen('logout');
    const proto = imapflow.ImapFlow.prototype;
    vi.spyOn(proto, 'logout').mockReturnValue(new Promise<void>(() => undefined));
    const closes = vi.spyOn(proto, 'close').mockReturnValue(undefined);
    const flow = db.native;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let isClosed = false;
      const closing = db.close().then(() => {
        isClosed = true;
      });
      await vi.advanceTimersByTimeAsync(4_900);
      assert.equal(isClosed, false);
      await vi.advanceTimersByTimeAsync(100);
      await closing;
      assert.ok(closes.mock.contexts.includes(flow));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe.skipIf(host === undefined)('IMAP server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/legacy-imap',
    target: 'GreenMail 2.1.15, IMAP (greenmail/standalone:2.1.15)',
    kind: 'container',
  });
  const box = `leyyo-${String(process.pid)}`;
  const archive = `${box}-archive`;
  let db: LegacyImap;

  beforeAll(async () => {
    db = LegacyImap.create('server').configure(server).native(relaxed).attach();
    await db.connect();
    await db.native.mailboxCreate(box);
    await db.native.mailboxCreate(archive);
  }, 30_000);

  afterAll(async () => {
    await db.native.mailboxDelete(box).catch(() => undefined);
    await db.native.mailboxDelete(archive).catch(() => undefined);
    await db.close();
  });

  test('[legacy-t87] pings and lists the mailboxes', async () => {
    await db.ping();
    const paths = (await db.mailboxes()).map((i) => i.path);
    testMatch.same(paths, testMatch.someOf(['INBOX', box, archive]));
  });

  test('[legacy-t88] appends, searches and fetches messages by UID', async () => {
    const first = await db.append(box, message('first'));
    const second = await db.append(box, message('second'), ['\\Seen']);
    assert.equal(typeof first, 'number');
    testMatch.same(await db.search(box, { all: true }), [first, second]);
    testMatch.same(await db.search(box, { seen: false }), [first]);
    testMatch.same(await db.search(box, { subject: 'second' }), [second]);
    const [one, two] = await db.fetch(box, [first ?? 0, second ?? 0], {
      envelope: true,
      flags: true,
      source: true,
    });
    assert.equal(one?.envelope?.subject, 'first');
    assert.equal(one.envelope.from?.[0]?.address, 'ada@example.com');
    assert.ok([...(two?.flags ?? [])].includes('\\Seen'));
    assert.ok(one.source?.toString().includes('Hello from leyyo'));
    testMatch.same(await db.fetch(box, [999_999]), []);
  });

  test('[legacy-t89] marks messages seen and unseen', async () => {
    const uid = (await db.append(box, message('flags'))) ?? 0;
    await db.markSeen(box, [uid]);
    testMatch.same(await db.search(box, { seen: true, subject: 'flags' }), [uid]);
    await db.markUnseen(box, [uid]);
    testMatch.same(await db.search(box, { seen: false, subject: 'flags' }), [uid]);
  });

  test('[legacy-t90] downloads a message and one part of it as a stream', async () => {
    const uid = (await db.append(box, message('download'))) ?? 0;
    assert.ok((await text(await db.download(box, uid))).includes('Subject: download'));
    assert.equal(await text(await db.download(box, uid, '2')), 'attached text');
    await assert.rejects(db.download(box, 999_999), LegacyNotFoundError);
    // The lock is released after each download: another operation goes on.
    testMatch.same(await db.search(box, { subject: 'download' }), [uid]);
  });

  test('[legacy-t91] moves and deletes messages', async () => {
    const uid = (await db.append(box, message('move'))) ?? 0;
    const moved = await db.move(box, [uid], archive);
    const target = moved.get(uid) ?? 0;
    testMatch.same(await db.search(box, { subject: 'move' }), []);
    testMatch.same(await db.search(archive, { subject: 'move' }), [target]);
    await db.delete(archive, [target]);
    testMatch.same(await db.search(archive, { subject: 'move' }), []);
  });

  test('[legacy-t92] a missing mailbox is not found, for every operation', async () => {
    const uid = (await db.append(box, message('missing'))) ?? 0;
    await assert.rejects(db.search('no-such-box', { all: true }), LegacyNotFoundError);
    await assert.rejects(db.fetch('no-such-box', [1]), LegacyNotFoundError);
    await assert.rejects(db.append('no-such-box', message('x')), LegacyNotFoundError);
    await assert.rejects(db.move(box, [uid], 'no-such-box'), LegacyNotFoundError);
    // The message stays where it was.
    testMatch.same(await db.search(box, { subject: 'missing' }), [uid]);
  });

  test('[legacy-t93] a wrong password fails to open with an authentication error', async () => {
    const wrong = LegacyImap.create('wrong-password')
      .configure({ ...server, password: 'wrong' })
      .native(relaxed)
      .attach();
    await assert.rejects(wrong.connect(), LegacyAuthenticationError);
  });

  test('[legacy-t94] connects again on the next operation after the connection dropped', async () => {
    const first = db.native;
    first.close();
    assert.equal(first.usable, false);
    const [one, two] = await Promise.all([db.mailboxes(), db.search(box, { all: true })]);
    assert.ok(one.length > 0);
    assert.ok(two.length > 0);
    assert.notEqual(db.native, first);
    assert.equal(db.native.usable, true);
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

  const remote: LegacyImapOptions = { host: 'mail.corp.example', user: 'u', password: 'p' };

  test('[legacy-t221] off loopback IMAPS or a required STARTTLS goes; no STARTTLS or an unchecked certificate is refused in production', async () => {
    load('production');
    const connect = vi.spyOn(imapflow.ImapFlow.prototype, 'connect').mockResolvedValue();
    for (const [name, options] of [
      ['imaps', remote],
      ['starttls', { ...remote, secure: false }],
      ['local', { ...remote, host: '127.0.0.1', secure: false }],
    ] as const) {
      const imap = LegacyImap.create(name)
        .configure(options)
        .native(name === 'local' ? relaxed : {})
        .attach();
      await imap.connect();
    }
    assert.equal(connect.mock.calls.length, 3);
    for (const [name, secure, native, tls] of [
      ['plain', false, { doSTARTTLS: false }, 'none'],
      ['unchecked', true, { tls: { rejectUnauthorized: false } }, 'unverified'],
    ] as const) {
      const imap = LegacyImap.create(name)
        .configure({ ...remote, secure })
        .native(native)
        .attach();
      const error = await testTool.rejectionOf(imap.connect());
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.core.transport.refused');
      testMatch.like(error.params, { kind: 'imap', name, tls, hasCredentials: true });
    }
    assert.equal(connect.mock.calls.length, 3);
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[legacy-t222] an exception from the options or LEGACY_IMAP_INSECURE_REASON lets a plain connection through; a blank reason is refused in production', async () => {
    load('production', {
      LEGACY_IMAP_HOST: 'mail.corp.example',
      LEGACY_IMAP_USER: 'u',
      LEGACY_IMAP_PASSWORD: 'p',
      LEGACY_IMAP_SECURE: 'false',
      LEGACY_IMAP_INSECURE_REASON: 'mail relay on a closed network',
    });
    vi.spyOn(imapflow.ImapFlow.prototype, 'connect').mockResolvedValue();
    const main = LegacyImap.create()
      .configure(LEGACY_IMAP_CONFIG)
      .native({ doSTARTTLS: false })
      .attach();
    await main.connect();
    const own = LegacyImap.create('own')
      .configure({ ...remote, insecure: { reason: 'archive on a closed network' } })
      .native({ tls: { rejectUnauthorized: false } })
      .attach();
    await own.connect();
    testMatch.like(transportPolicy.exceptions(), [
      {
        kind: 'imap',
        name: 'main',
        address: 'mail.corp.example:143',
        tls: 'none',
        reason: 'mail relay on a closed network',
      },
      { kind: 'imap', name: 'own', address: 'mail.corp.example:993', tls: 'unverified' },
    ]);
    const error = await testTool.rejectionOf(
      LegacyImap.create('blank-plain')
        .configure({ ...remote, secure: false, insecure: { reason: '' } })
        .native({ doSTARTTLS: false })
        .attach()
        .connect(),
    );
    assert.equal((error as DeveloperError).code, 'leyyo.core.transport.no-reason');
  });
});

describe('config', () => {
  afterEach(() => {
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[legacy-t95] the main connection reads LEGACY_IMAP_*, another name its own keys', () => {
    vi.stubEnv('LEGACY_IMAP_HOST', 'mail.example.com');
    vi.stubEnv('LEGACY_IMAP_PORT', '143');
    vi.stubEnv('LEGACY_IMAP_SECURE', 'false');
    vi.stubEnv('LEGACY_IMAP_USER', 'robot@example.com');
    vi.stubEnv('LEGACY_IMAP_PASSWORD', 'secret');
    vi.stubEnv('LEGACY_IMAP_CONNECT_TIMEOUT_MS', '3000');
    vi.stubEnv('LEGACY_IMAP_TIMEOUT_MS', '60000');
    vi.stubEnv('LEGACY_IMAP_LOCK_TIMEOUT_MS', '5000');
    vi.stubEnv('LEGACY_IMAP_DOWNLOAD_IDLE_TIMEOUT_MS', '0');
    vi.stubEnv('LEGACY_IMAP_BILLING_HOST', 'outlook.office365.com');
    vi.stubEnv('LEGACY_IMAP_BILLING_USER', 'billing@example.com');
    vi.stubEnv('LEGACY_IMAP_BILLING_ACCESS_TOKEN', 'token');
    const main = LegacyImap.create().configure(LEGACY_IMAP_CONFIG).attach();
    const billing = LegacyImap.create('billing').configure(LEGACY_IMAP_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(main.$leyyo.options(), {
      host: 'mail.example.com',
      port: 143,
      secure: false,
      user: 'robot@example.com',
      password: 'secret',
      connectTimeoutMs: 3000,
      timeoutMs: 60000,
      lockTimeoutMs: 5000,
      downloadIdleTimeoutMs: 0,
    });
    testMatch.like(billing.$leyyo.options(), {
      host: 'outlook.office365.com',
      user: 'billing@example.com',
      accessToken: 'token',
    });
    assert.equal(billing.$leyyo.options().password, undefined);
  });
});
