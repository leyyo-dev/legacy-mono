import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PassThrough, Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { config, DeveloperError, envSource } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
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
import {
  LEGACY_IMAP_CONFIG,
  LegacyImap,
  imapflow,
  type LegacyImapOptions,
} from '@leyyo/legacy-imap';

// The server tests run when LEGACY_IMAP_HOST is set (my-greenmail: 127.0.0.1, port 3993 with
// _SECURE=true, or 3143 with _SECURE=false), with _PORT, _SECURE, _USER and _PASSWORD of the
// catalog's "Env" block; skipped otherwise. GreenMail's certificate is self-signed and its port
// 3143 offers no STARTTLS, so the tests relax both through .native(...).
const env = testTool.envOf('LEGACY_IMAP');
const host = env['host'];
const server: LegacyImapOptions = {
  host: host ?? '127.0.0.1',
  port: Number(env['port'] ?? '3993'),
  secure: env['secure'] !== 'false',
  user: env['user'] ?? 'yelmer',
  password: env['password'],
};
const relaxed = { tls: { rejectUnauthorized: false }, doSTARTTLS: false } as const;

const offline: LegacyImapOptions = { host: '127.0.0.1', port: 1, user: 'u', password: 'p' };

/** An RFC 5322 message with a text part and an attachment. */
const message = (subject: string): string =>
  [
    'From: Ada <ada@example.com>',
    'To: yelmer@localhost',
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

describe('[1.1] IMAP without a server', () => {
  it('[1.1.1] a password or an access token is required', async () => {
    const db = LegacyImap.create('no-credentials').configure({ host: 'x', user: 'u' }).attach();
    await expect(db.connect()).rejects.toMatchObject({
      code: 'leyyo.legacy.imap.missing-credentials',
    });
    await expect(db.connect()).rejects.toThrow(DeveloperError);
  });

  it('[1.1.2] runs nothing before connect; a refused connection is unavailable', async () => {
    const db = LegacyImap.create('closed').configure(offline).attach();
    await expect(db.mailboxes()).rejects.toThrow(LegacyUnavailableError);
    await expect(db.connect()).rejects.toThrow(LegacyUnavailableError);
    expect(() => db.native).toThrow(DeveloperError);
  });

  it('[1.1.3] maps the errors of imapflow by their code, response code and status', () => {
    const db = LegacyImap.create('errors').configure(offline).attach();
    const error = (fields: Record<string, unknown>): Error =>
      Object.assign(new Error('imap'), fields);
    const cases: [Error, unknown][] = [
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
      expect(db.mapError(e), JSON.stringify(e)).toBeInstanceOf(cls);
    }
  });

  it('[1.1.4] the options win over .native(...); the access token over the password', async () => {
    const connect = vi.spyOn(imapflow.ImapFlow.prototype, 'connect').mockResolvedValue();
    const db = LegacyImap.create('native')
      .configure({ ...offline, secure: false, accessToken: 'token', connectTimeoutMs: 1000 })
      .native({ port: 2, clientInfo: { name: 'app' } } as never)
      .attach();
    await db.connect();
    expect(connect).toHaveBeenCalledOnce();
    const { options } = db.native as unknown as { options: Record<string, unknown> };
    expect(options).toMatchObject({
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
    expect(
      (attached.native as unknown as { options: Record<string, unknown> }).options,
    ).toMatchObject({ port: 993, secure: true, auth: { user: 'u', pass: 'p' } });
  });

  it('[1.1.5] empty UID lists ask nothing of the server', async () => {
    vi.spyOn(imapflow.ImapFlow.prototype, 'connect').mockResolvedValue();
    const db = LegacyImap.create('empty').configure(offline).attach();
    await db.connect();
    // The client is not usable (never really connected): any call to the server would reconnect.
    const reconnect = vi.spyOn(imapflow.ImapFlow.prototype, 'getMailboxLock');
    expect(await db.fetch('INBOX', [])).toEqual([]);
    expect((await db.move('INBOX', [], 'Archive')).size).toBe(0);
    await db.delete('INBOX', []);
    await db.markSeen('INBOX', []);
    await db.markUnseen('INBOX', []);
    expect(reconnect).not.toHaveBeenCalled();
  });

  it('[1.1.6] a reconnect that ends after close is closed, never kept', async () => {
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
      expect(release).toBeTypeOf('function');
    });
    await db.close();
    release?.();
    expect(await pending).toBeInstanceOf(LegacyUnavailableError);
    expect(flows).toHaveLength(2);
    expect(closes.mock.contexts).toContain(flows[1]);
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

  it('[1.1.7] a download nobody reads is destroyed after 60 seconds and frees the mailbox', async () => {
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
      expect(release).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);
      const error = await failed;
      expect(error).toBeInstanceOf(LegacyTimeoutError);
      expect((error as LegacyTimeoutError).params).toMatchObject({
        op: 'download',
        idleTimeoutMs: 60_000,
      });
      await vi.waitFor(() => {
        expect(release).toHaveBeenCalledOnce();
      });
      expect(content.destroyed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('[1.1.8] a download read to its end, or destroyed, frees the mailbox once; idle 0 waits', async () => {
    const { db, release } = await fakeOpen('read', { downloadIdleTimeoutMs: 0 });
    const download = vi.spyOn(imapflow.ImapFlow.prototype, 'download');
    download.mockResolvedValueOnce({ meta: {}, content: Readable.from(['a', 'b']) });
    expect(await text(await db.download('INBOX', 1))).toBe('ab');
    await vi.waitFor(() => {
      expect(release).toHaveBeenCalledOnce();
    });
    const content = new PassThrough();
    download.mockResolvedValueOnce({ meta: {}, content });
    const stream = await db.download('INBOX', 2);
    stream.destroy();
    await vi.waitFor(() => {
      expect(release).toHaveBeenCalledTimes(2);
    });
    expect(content.destroyed).toBe(true);
  });

  it('[1.1.9] the mailbox lock is waited for 30 seconds by default; then LegacyTimeoutError', async () => {
    const { db, lockOptions } = await fakeOpen('lock');
    vi.spyOn(imapflow.ImapFlow.prototype, 'list').mockResolvedValue([]);
    vi.spyOn(imapflow.ImapFlow.prototype, 'search').mockResolvedValue([]);
    await db.search('INBOX', { all: true });
    expect(lockOptions).toEqual([{ readOnly: true, acquireTimeout: 30_000 }]);
    const { db: off, lockOptions: offOptions } = await fakeOpen('lock-off', { lockTimeoutMs: 0 });
    await off.search('INBOX', { all: true });
    expect(offOptions.at(-1)).toEqual({ readOnly: true });
    const mapped = db.mapError(
      Object.assign(new Error('Timed out waiting for mailbox lock'), { code: 'LockTimeout' }),
    );
    expect(mapped).toBeInstanceOf(LegacyTimeoutError);
    expect(mapped).not.toBeInstanceOf(LegacyUnavailableError);
  });
});

describe.skipIf(host === undefined)('[2.1] IMAP server', () => {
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

  it('[2.1.1] pings and lists the mailboxes', async () => {
    await db.ping();
    const paths = (await db.mailboxes()).map((i) => i.path);
    expect(paths).toEqual(expect.arrayContaining(['INBOX', box, archive]));
  });

  it('[2.1.2] appends, searches and fetches messages by UID', async () => {
    const first = await db.append(box, message('first'));
    const second = await db.append(box, message('second'), ['\\Seen']);
    expect(first).toBeTypeOf('number');
    expect(await db.search(box, { all: true })).toEqual([first, second]);
    expect(await db.search(box, { seen: false })).toEqual([first]);
    expect(await db.search(box, { subject: 'second' })).toEqual([second]);
    const [one, two] = await db.fetch(box, [first ?? 0, second ?? 0], {
      envelope: true,
      flags: true,
      source: true,
    });
    expect(one?.envelope?.subject).toBe('first');
    expect(one?.envelope?.from?.[0]?.address).toBe('ada@example.com');
    expect([...(two?.flags ?? [])]).toContain('\\Seen');
    expect(one?.source?.toString()).toContain('Hello from leyyo');
    expect(await db.fetch(box, [999_999])).toEqual([]);
  });

  it('[2.1.3] marks messages seen and unseen', async () => {
    const uid = (await db.append(box, message('flags'))) ?? 0;
    await db.markSeen(box, [uid]);
    expect(await db.search(box, { seen: true, subject: 'flags' })).toEqual([uid]);
    await db.markUnseen(box, [uid]);
    expect(await db.search(box, { seen: false, subject: 'flags' })).toEqual([uid]);
  });

  it('[2.1.4] downloads a message and one part of it as a stream', async () => {
    const uid = (await db.append(box, message('download'))) ?? 0;
    expect(await text(await db.download(box, uid))).toContain('Subject: download');
    expect(await text(await db.download(box, uid, '2'))).toBe('attached text');
    await expect(db.download(box, 999_999)).rejects.toThrow(LegacyNotFoundError);
    // The lock is released after each download: another operation goes on.
    expect(await db.search(box, { subject: 'download' })).toEqual([uid]);
  });

  it('[2.1.5] moves and deletes messages', async () => {
    const uid = (await db.append(box, message('move'))) ?? 0;
    const moved = await db.move(box, [uid], archive);
    const target = moved.get(uid) ?? 0;
    expect(await db.search(box, { subject: 'move' })).toEqual([]);
    expect(await db.search(archive, { subject: 'move' })).toEqual([target]);
    await db.delete(archive, [target]);
    expect(await db.search(archive, { subject: 'move' })).toEqual([]);
  });

  it('[2.1.6] a missing mailbox is not found, for every operation', async () => {
    const uid = (await db.append(box, message('missing'))) ?? 0;
    await expect(db.search('no-such-box', { all: true })).rejects.toThrow(LegacyNotFoundError);
    await expect(db.fetch('no-such-box', [1])).rejects.toThrow(LegacyNotFoundError);
    await expect(db.append('no-such-box', message('x'))).rejects.toThrow(LegacyNotFoundError);
    await expect(db.move(box, [uid], 'no-such-box')).rejects.toThrow(LegacyNotFoundError);
    // The message stays where it was.
    expect(await db.search(box, { subject: 'missing' })).toEqual([uid]);
  });

  it('[2.1.7] a wrong password fails to open with an authentication error', async () => {
    const wrong = LegacyImap.create('wrong-password')
      .configure({ ...server, password: 'wrong' })
      .native(relaxed)
      .attach();
    await expect(wrong.connect()).rejects.toThrow(LegacyAuthenticationError);
  });

  it('[2.1.8] connects again on the next operation after the connection dropped', async () => {
    const first = db.native;
    first.close();
    expect(first.usable).toBe(false);
    const [one, two] = await Promise.all([db.mailboxes(), db.search(box, { all: true })]);
    expect(one.length).toBeGreaterThan(0);
    expect(two.length).toBeGreaterThan(0);
    expect(db.native).not.toBe(first);
    expect(db.native.usable).toBe(true);
  });
});

describe('[3.1] config', () => {
  afterEach(() => {
    config.$testReset();
    vi.unstubAllEnvs();
  });

  it('[3.1.1] the main connection reads LEGACY_IMAP_*, another name its own keys', () => {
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
    expect(main.$leyyo.options()).toMatchObject({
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
    expect(billing.$leyyo.options()).toMatchObject({
      host: 'outlook.office365.com',
      user: 'billing@example.com',
      accessToken: 'token',
    });
    expect(billing.$leyyo.options().password).toBeUndefined();
  });
});
