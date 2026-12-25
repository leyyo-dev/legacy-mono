import { afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { createServer, type Socket } from 'node:net';
import {
  config,
  DeveloperError,
  envSource,
  ServiceUnavailableError,
  transportPolicy,
} from '@leyyo/core';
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
import { LEGACY_LDAP_CONFIG, LegacyLdap, type LegacyLdapOptions } from '@leyyo/legacy-ldap';
import { ldapts } from '@leyyo/legacy-ldap/sdk';
import { CERT, StartTlsServer } from './start-tls-server.ts';
import { vitestKit } from '@leyyo/test/vitest';

// The server tests run when LEGACY_LDAP_URL is set (ly-ldap, lldap: ldap://127.0.0.1:33890), with
// _BIND_DN, _PASSWORD and _BASE_DN of the leyyo catalog's "Env" block; skipped otherwise. They need
// the test user `ali` (password Foobar123!!) of the container's bootstrap.
const env = testTool.envOf('LEGACY_LDAP');
const url = env['url'];
const server: LegacyLdapOptions = {
  url: url ?? 'ldap://127.0.0.1:33890',
  bindDn: env['bindDn'],
  password: env['password'],
  baseDn: env['baseDn'],
};
const people = `ou=people,${server.baseDn ?? ''}`;

// Without a bind DN and StartTLS ldapts connects on the first operation, so these open without a
// server.
const offline: LegacyLdapOptions = { url: 'ldap://127.0.0.1:1', baseDn: 'dc=example,dc=com' };

afterEach(() => {
  legacies.$testReset();
});

describe('LDAP without a server', () => {
  // The driver loads ldapts on its first open (a refused one here); the errors of the library
  // that the mapping tests create exist for the driver from then on.
  beforeAll(async () => {
    const loader = LegacyLdap.create('library-load').configure(offline).attach();
    await loader.connect().catch(() => undefined);
    legacies.$testReset();
  });

  test('[legacy-t99] the URL is ldap:// or ldaps://, StartTLS only on ldap://', async () => {
    const wrong = LegacyLdap.create('wrong').configure({ url: 'http://x' }).attach();
    await assert.rejects(
      wrong.connect(),
      testMatch.error({ code: 'leyyo.legacy.ldap.invalid-url' }),
    );
    const tls = LegacyLdap.create('tls')
      .configure({ url: 'ldaps://x:636', startTls: true })
      .attach();
    await assert.rejects(
      tls.connect(),
      testMatch.error({
        code: 'leyyo.legacy.ldap.start-tls-on-ldaps',
      }),
    );
  });

  test('[legacy-t100] runs nothing before connect, and a search needs a base', async () => {
    const db = LegacyLdap.create('closed').configure(offline).attach();
    await assert.rejects(db.search('(uid=x)'), LegacyUnavailableError);
    await assert.rejects(db.authenticate('uid=x', 'p'), LegacyUnavailableError);
    const none = LegacyLdap.create('no-base').configure({ url: offline.url }).attach();
    await none.connect();
    await assert.rejects(none.search('(uid=x)'), DeveloperError);
    await assert.rejects(
      none.findOne('(uid=x)'),
      testMatch.error({
        code: 'leyyo.legacy.ldap.missing-base',
      }),
    );
    await none.close();
  });

  test('[legacy-t101] maps the errors of ldapts by their result code and the socket errors', () => {
    const db = LegacyLdap.create('errors').configure(offline).attach();
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const cases: [Error, abstract new (...args: never[]) => object][] = [
      [new ldapts.InvalidCredentialsError(), LegacyAuthenticationError],
      [new ldapts.InsufficientAccessError(), LegacyAuthenticationError],
      [new ldapts.NoSuchObjectError(), LegacyNotFoundError],
      [new ldapts.AlreadyExistsError(), LegacyConflictError],
      [new ldapts.BusyError(), LegacyQuotaError],
      [new ldapts.UnavailableError(), LegacyUnavailableError],
      [new ldapts.UnwillingToPerformError(), LegacySystemError],
      [new ldapts.SizeLimitExceededError(), LegacyQuotaError],
      [new ldapts.AdminLimitExceededError(), LegacyQuotaError],
      [new ldapts.InvalidDNSyntaxError(), LegacyRequestError],
      [new ldapts.InvalidSyntaxError(), LegacyRequestError],
      [new ldapts.ProtocolError(), LegacyRequestError],
      [new ldapts.OperationsError(), LegacySystemError],
      [refused, LegacyUnavailableError],
      [new Error('Connection timeout'), LegacyUnavailableError],
      [new Error('SearchRequest: Operation timed out'), LegacyTimeoutError],
      [new Error('Unbalanced parens in filter string: (a'), LegacyRequestError],
      [new Error('something else'), LegacySystemError],
    ];
    for (const [error, cls] of cases) {
      assert.ok(db.mapError(error) instanceof cls, error.constructor.name);
    }
    // ldapts' filterError (87) has no class of its own.
    const filterError = new ldapts.UnknownStatusCodeError(87);
    assert.ok(db.mapError(filterError) instanceof LegacyRequestError);
  });

  test('[legacy-t102] a filter that does not parse is a request error, without a server', async () => {
    const db = LegacyLdap.create('filter').configure(offline).attach();
    await db.connect();
    await assert.rejects(db.search('(uid=a'), LegacyRequestError);
    await db.close();
  });

  test('[legacy-t103] an empty password or DN is false without asking the server', async () => {
    const db = LegacyLdap.create('empty').configure(offline).attach();
    await db.connect();
    const bind = vi.spyOn(ldapts.Client.prototype, 'bind');
    assert.equal(await db.authenticate('uid=a,dc=example,dc=com', ''), false);
    assert.equal(await db.authenticate('', 'secret'), false);
    assert.equal(bind.mock.calls.length, 0);
    await db.close();
  });

  test('[legacy-t260] a password that is missing at runtime is false without asking the server', async () => {
    const db = LegacyLdap.create('missing').configure(offline).attach();
    await db.connect();
    const bind = vi.spyOn(ldapts.Client.prototype, 'bind').mockResolvedValue();
    const dn = 'uid=a,dc=example,dc=com';
    // A body nobody checked: no field, null, a number.
    for (const password of [undefined, null, 0, {}]) {
      assert.equal(await db.authenticate(dn, password as never), false);
    }
    assert.equal(await db.authenticate(undefined as never, 'secret'), false);
    assert.equal(bind.mock.calls.length, 0);
    await db.close();
  });

  test('[legacy-t261] a bindDn without a password stops the open instead of binding anonymously', async () => {
    const bind = vi.spyOn(ldapts.Client.prototype, 'bind').mockResolvedValue();
    for (const password of [undefined, '']) {
      const db = LegacyLdap.create(password === undefined ? 'no-password' : 'empty-password')
        .configure({ ...offline, bindDn: 'cn=svc,dc=example,dc=com', password })
        .attach();
      const error = await testTool.rejectionOf(db.connect());
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.legacy.ldap.missing-password');
      assert.equal(db.isConnected, false);
    }
    assert.equal(bind.mock.calls.length, 0);
  });

  test('[legacy-t264] the CA of .native(...) goes to StartTLS; the ldap:// connection itself starts plain', async () => {
    const server = await StartTlsServer.start();
    const db = LegacyLdap.create('private-ca')
      .configure({ url: server.url, startTls: true, connectTimeoutMs: 500, timeoutMs: 500 })
      .native({ tlsOptions: { ca: CERT } })
      .attach();
    try {
      await db.connect();
      testMatch.same(server.operations, [0x77]);
    } finally {
      await db.close();
      await server.stop();
    }
  });

  test('[legacy-t273] a server that takes StartTLS and never shakes hands ends the open and the login at connectTimeoutMs', async () => {
    const server = await StartTlsServer.start();
    server.isDeaf = true;
    const db = LegacyLdap.create('deaf')
      .configure({ url: server.url, startTls: true, connectTimeoutMs: 200, timeoutMs: 400 })
      .native({ tlsOptions: { ca: CERT } })
      .attach();
    try {
      const startedAt = Date.now();
      assert.ok((await testTool.rejectionOf(db.connect())) instanceof LegacyUnavailableError);
      assert.ok(Date.now() - startedAt < 1_000);
      await vi.waitFor(() => {
        assert.equal(server.connections, 0);
      });
      server.isDeaf = false;
      await db.connect();
      server.isDeaf = true;
      const login = await testTool.rejectionOf(db.authenticate('cn=ali', 'p'));
      assert.ok(login instanceof LegacyUnavailableError);
    } finally {
      await db.close();
      await server.stop();
    }
  });

  test('[legacy-t263] an idle StartTLS connection the server closed is made again, with StartTLS and the bind', async () => {
    const server = await StartTlsServer.start();
    const db = LegacyLdap.create('idle')
      .configure({
        url: server.url,
        startTls: true,
        bindDn: 'cn=svc',
        password: 'p',
        baseDn: 'dc=example,dc=com',
        timeoutMs: 1500,
      })
      .native({ tlsOptions: { ca: CERT } })
      .attach();
    try {
      await db.connect();
      testMatch.same(await db.search('(uid=a)'), []);
      server.drop();
      await vi.waitFor(() => {
        assert.equal(server.connections, 0);
      });
      await testTool.settle(20);
      assert.equal(db.native.isConnected, false);
      server.operations.length = 0;
      testMatch.same(await db.search('(uid=a)'), []);
      // StartTLS, then the bind, then the search.
      testMatch.same(server.operations, [0x77, 0x60, 0x63]);
      // An operation on its way when the connection drops fails at once, not after timeoutMs.
      server.isSilent = true;
      const pending = testTool.rejectionOf(db.search('(uid=a)'));
      await vi.waitFor(() => {
        assert.equal(server.operations.length, 4);
      });
      server.drop();
      assert.ok((await pending) instanceof LegacyUnavailableError);
    } finally {
      // On a dead socket the unbind waits for its timeout, which would hide the assertion.
      await db.close().catch(() => undefined);
      await server.stop();
    }
  });

  test('[legacy-t269] while the connection is made again, every operation waits for StartTLS and the bind', async () => {
    const server = await StartTlsServer.start();
    const db = LegacyLdap.create('again')
      .configure({
        url: server.url,
        startTls: true,
        bindDn: 'cn=svc',
        password: 'p',
        baseDn: 'dc=example,dc=com',
        timeoutMs: 1500,
      })
      .native({ tlsOptions: { ca: CERT } })
      .attach();
    try {
      await db.connect();
      server.drop();
      await vi.waitFor(() => {
        assert.equal(db.native.isConnected, false);
      });
      server.operations.length = 0;
      const first = testTool.rejectionOf(db.search('(uid=a)'));
      // The TCP connection is up, StartTLS and the bind are still on their way.
      await vi.waitFor(
        () => {
          assert.equal(db.native.isConnected, true);
        },
        { interval: 0 },
      );
      const second = testTool.rejectionOf(db.search('(uid=b)'));
      await Promise.all([first, second]);
      testMatch.same(server.operations, [0x77, 0x60, 0x63, 0x63]);
    } finally {
      await db.close().catch(() => undefined);
      await server.stop();
    }
  });

  test('[legacy-t270] a connection whose bind failed is not used: the next operation starts over', async () => {
    const server = await StartTlsServer.start();
    const db = LegacyLdap.create('unbound')
      .configure({
        url: server.url,
        startTls: true,
        bindDn: 'cn=svc',
        password: 'p',
        baseDn: 'dc=example,dc=com',
        timeoutMs: 1500,
      })
      .native({ tlsOptions: { ca: CERT } })
      .attach();
    try {
      await db.connect();
      server.drop();
      await vi.waitFor(() => {
        assert.equal(db.native.isConnected, false);
      });
      const bind = vi
        .spyOn(db.native, 'bind')
        .mockRejectedValueOnce(new ldapts.BusyError('the directory is busy'));
      assert.notEqual(await testTool.rejectionOf(db.search('(uid=a)')), undefined);
      server.operations.length = 0;
      testMatch.same(await db.search('(uid=a)'), []);
      assert.equal(bind.mock.calls.length, 2);
      // The unbind of the connection given up, then a new one from the start.
      testMatch.same(server.operations, [0x42, 0x77, 0x60, 0x63]);
    } finally {
      await db.close().catch(() => undefined);
      await server.stop();
    }
  });

  test('[legacy-t104] add, modify, delete and compare call ldapts with the values given (mocked client)', async () => {
    const db = LegacyLdap.create('mocked').configure(offline).attach();
    await db.connect();
    const proto = ldapts.Client.prototype;
    const add = vi.spyOn(proto, 'add').mockResolvedValue();
    const modify = vi.spyOn(proto, 'modify').mockResolvedValue();
    const del = vi.spyOn(proto, 'del').mockResolvedValue();
    const compare = vi.spyOn(proto, 'compare').mockResolvedValue(true);
    const dn = 'uid=new,ou=people,dc=example,dc=com';
    await db.add(dn, { objectClass: ['person', 'inetOrgPerson'], uid: 'new' });
    testMatch.same(
      add.mock.calls,
      testMatch.someOf([[dn, { objectClass: ['person', 'inetOrgPerson'], uid: 'new' }]]),
    );
    const change = new ldapts.Change({
      operation: 'replace',
      modification: new ldapts.Attribute({ type: 'cn', values: ['New'] }),
    });
    await db.modify(dn, change);
    await db.modify(dn, [change, change]);
    testMatch.same(modify.mock.calls[1 - 1], [dn, change]);
    testMatch.same(modify.mock.calls[2 - 1], [dn, [change, change]]);
    await db.delete(dn);
    testMatch.same(del.mock.calls, testMatch.someOf([[dn]]));
    assert.equal(await db.compare(dn, 'uid', 'new'), true);
    testMatch.same(compare.mock.calls, testMatch.someOf([[dn, 'uid', 'new']]));

    add.mockRejectedValueOnce(new ldapts.AlreadyExistsError());
    await assert.rejects(db.add(dn, { uid: 'new' }), LegacyConflictError);
    del.mockRejectedValueOnce(new ldapts.NoSuchObjectError());
    await assert.rejects(db.delete(dn), LegacyNotFoundError);
    modify.mockRejectedValueOnce(new ldapts.NotAllowedOnRDNError());
    await assert.rejects(db.modify(dn, change), LegacyRequestError);
    await db.close();
  });

  test('[legacy-t105] the options win over .native(...)', async () => {
    const db = LegacyLdap.create('native')
      .configure({ ...offline, timeoutMs: 1234, connectTimeoutMs: 567 })
      .native({ strictDN: false, url: 'ldap://other:389' } as never)
      .attach();
    await db.connect();
    const options = (db.native as unknown as { clientOptions: Record<string, unknown> })
      .clientOptions;
    testMatch.like(options, {
      url: offline.url,
      strictDN: false,
      timeout: 1234,
      connectTimeout: 567,
    });
    await db.close();
  });

  test('[legacy-t106] an answer to one operation (time limit, busy, unwilling, no rights) is never unavailable', () => {
    const db = LegacyLdap.create('per-operation').configure(offline).attach();
    const cases: [Error, abstract new (...args: never[]) => object][] = [
      [new ldapts.TimeLimitExceededError(), LegacyTimeoutError],
      [new ldapts.BusyError(), LegacyQuotaError],
      [new ldapts.UnwillingToPerformError(), LegacySystemError],
      [new ldapts.InsufficientAccessError(), LegacyAuthenticationError],
      [new Error('ModifyRequest: Operation timed out'), LegacyTimeoutError],
    ];
    for (const [error, cls] of cases) {
      const mapped = db.mapError(error);
      assert.ok(mapped instanceof cls, error.constructor.name);
      assert.ok(!(mapped instanceof LegacyUnavailableError), error.constructor.name);
    }
  });

  test('[legacy-t107] a server that is unavailable (52) marks the connection down; a busy one (51) is a 429', () => {
    const db = LegacyLdap.create('down').configure(offline).attach();
    const down = db.mapError(new ldapts.UnavailableError());
    assert.ok(down instanceof LegacyUnavailableError);
    assert.ok(down instanceof ServiceUnavailableError);
    const busy = db.mapError(new ldapts.BusyError());
    assert.ok(busy instanceof LegacyQuotaError);
    assert.equal(busy.params['$status'], 429);
  });

  test('[legacy-t108] operations wait 30 seconds and connecting 10 by default; 0 turns a limit off', async () => {
    const db = LegacyLdap.create('defaults').configure(offline).attach();
    await db.connect();
    const optionsOf = (ldap: LegacyLdap): Record<string, unknown> =>
      (ldap.native as unknown as { clientOptions: Record<string, unknown> }).clientOptions;
    testMatch.like(optionsOf(db), { timeout: 30_000, connectTimeout: 10_000 });
    await db.close();
    const off = LegacyLdap.create('no-limits')
      .configure({ ...offline, timeoutMs: 0, connectTimeoutMs: 0 })
      .attach();
    await off.connect();
    testMatch.like(optionsOf(off), { timeout: 0, connectTimeout: 0 });
    await off.close();
  });

  test('[legacy-t109] a bind to a server that never answers fails after the default timeout', async () => {
    const sockets = new Set<Socket>();
    const silent = createServer((socket) => sockets.add(socket));
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const address = silent.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const db = LegacyLdap.create('silent')
      .configure({ url: `ldap://127.0.0.1:${String(port)}`, bindDn: 'cn=a', password: 'p' })
      .attach();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pending = testTool.rejectionOf(db.connect());
      await vi.waitFor(() => {
        assert.equal(sockets.size, 1);
      });
      await vi.advanceTimersByTimeAsync(29_000);
      assert.equal(await Promise.race([pending, Promise.resolve('waiting')]), 'waiting');
      await vi.advanceTimersByTimeAsync(1_000);
      assert.ok((await pending) instanceof LegacyTimeoutError);
    } finally {
      vi.useRealTimers();
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise((resolve) => silent.close(resolve));
    }
  });
});

describe.skipIf(url === undefined)('LDAP server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/legacy-ldap',
    target: 'lldap (lldap/lldap:stable)',
    kind: 'container',
  });
  const open = async (name: string): Promise<LegacyLdap> => {
    const db = LegacyLdap.create(name).configure(server).attach();
    await db.connect();
    return db;
  };

  test('[legacy-t110] binds as the service account, pings and searches', async () => {
    const db = await open('search');
    await db.ping();
    const entries = await db.search(ldapts.escapeFilter`(uid=${'ali'})`, {
      attributes: ['uid', 'mail'],
    });
    assert.equal(entries.length, 1);
    testMatch.like(entries[0], { dn: `uid=ali,${people}`, uid: 'ali' });
    const all = await db.search('(objectClass=person)', { base: people, scope: 'one' });
    assert.ok(all.length > 1);
    const paged = await db.search('(objectClass=person)', { paged: { pageSize: 2 } });
    assert.equal(paged.length, all.length);
    // lldap ignores the size limit of the request; the driver cuts the list itself.
    const limited = await db.search('(objectClass=person)', { sizeLimit: 2 });
    assert.equal(limited.length, 2);
    await db.close();
  });

  test('[legacy-t111] findOne gives the first entry or undefined; values are escaped', async () => {
    const db = await open('find');
    const ali = await db.findOne(new ldapts.EqualityFilter({ attribute: 'uid', value: 'ali' }));
    assert.equal(ali?.dn, `uid=ali,${people}`);
    assert.equal(await db.findOne(ldapts.escapeFilter`(uid=${'nobody'})`), undefined);
    // An injection attempt stays a value: no entry has this uid.
    assert.equal(await db.findOne(ldapts.escapeFilter`(uid=${'*)(uid=*'})`), undefined);
    await db.close();
  });

  test('[legacy-t112] authenticates a user on a client of its own', async () => {
    const db = await open('auth');
    assert.equal(await db.authenticate(`uid=ali,${people}`, 'Foobar123!!'), true);
    assert.equal(await db.authenticate(`uid=ali,${people}`, 'wrong'), false);
    assert.equal(await db.authenticate(`uid=nobody,${people}`, 'wrong'), false);
    // The service connection keeps its bind: it still reads as the service account.
    assert.notEqual(await db.findOne('(uid=ali)'), undefined);
    await db.close();
  });

  test('[legacy-t113] adds, compares and deletes an entry; maps the errors of the server', async () => {
    const db = await open('write');
    const dn = `uid=leyyo-test-${String(process.pid)},${people}`;
    await db.delete(dn).catch(() => undefined);
    await db.add(dn, {
      objectClass: ['person', 'inetOrgPerson'],
      uid: `leyyo-test-${String(process.pid)}`,
      cn: 'Leyyo Test',
      sn: 'Test',
      mail: `leyyo-test-${String(process.pid)}@example.com`,
    });
    // lldap answers a second add with operationsError (1), not entryAlreadyExists (68), so it is
    // a system error here; legacy-t104 covers 68.
    await assert.rejects(
      db.add(dn, { objectClass: ['person', 'inetOrgPerson'], uid: 'x', cn: 'x', sn: 'x' }),
      LegacySystemError,
    );
    assert.equal(await db.compare(dn, 'cn', 'Leyyo Test'), true);
    assert.equal(await db.compare(dn, 'cn', 'Other'), false);
    // lldap does not change user attributes over LDAP (unwillingToPerform): that operation fails,
    // the connection stays up.
    const change = new ldapts.Change({
      operation: 'replace',
      modification: new ldapts.Attribute({ type: 'cn', values: ['Changed'] }),
    });
    await assert.rejects(db.modify(dn, change), LegacySystemError);
    await db.delete(dn);
    await assert.rejects(db.delete(dn), LegacyNotFoundError);
    await db.close();
  });

  test('[legacy-t114] a wrong service password fails to open with an authentication error', async () => {
    const db = LegacyLdap.create('wrong-password')
      .configure({ ...server, password: 'wrong' })
      .attach();
    await assert.rejects(db.connect(), LegacyAuthenticationError);
  });

  test('[legacy-t115] binds again after the server dropped the connection', async () => {
    const db = await open('rebind');
    (db.native as unknown as { socket: Socket }).socket.destroy();
    await vi.waitFor(() => {
      assert.equal(db.native.isConnected, false);
    });
    // lldap answers an anonymous search with nothing; the entry proves the rebind.
    assert.notEqual(await db.findOne('(uid=ali)'), undefined);
    assert.equal(db.native.isBound, true);
    await db.close();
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

  /** Records the StartTLS upgrades and the binds; no server is reached. */
  const record = (): string[] => {
    const calls: string[] = [];
    vi.spyOn(ldapts.Client.prototype, 'startTLS').mockImplementation(function (this: {
      host: string;
    }) {
      calls.push(`startTLS ${this.host}`);
      return Promise.resolve();
    });
    vi.spyOn(ldapts.Client.prototype, 'bind').mockImplementation(function (this: { host: string }) {
      calls.push(`bind ${this.host}`);
      return Promise.resolve();
    });
    return calls;
  };

  test('[legacy-t218] without startTls, an ldap:// URL is upgraded with StartTLS off loopback and not on loopback', async () => {
    load('production');
    const calls = record();
    for (const [name, at] of [
      ['remote', 'ldap://dir.corp.example:389'],
      ['local', 'ldap://127.0.0.1:389'],
      ['ldaps', 'ldaps://ad.corp.example:636'],
    ] as const) {
      const ldap = LegacyLdap.create(name)
        .configure({ url: at, bindDn: 'cn=svc', password: 'p' })
        .attach();
      await ldap.connect();
      await ldap.close();
    }
    testMatch.same(calls, [
      'startTLS dir.corp.example',
      'bind dir.corp.example',
      'bind 127.0.0.1',
      'bind ad.corp.example',
    ]);
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[legacy-t219] off loopback a plain bind or unverified TLS is refused in production; an exception lets it through', async () => {
    load('production');
    const calls = record();
    for (const [name, options, native, tls] of [
      ['plain', { url: 'ldap://dir.corp.example', startTls: false }, {}, 'none'],
      [
        'unchecked',
        { url: 'ldaps://ad.corp.example' },
        { tlsOptions: { rejectUnauthorized: false } },
        'unverified',
      ],
    ] as const) {
      const ldap = LegacyLdap.create(name)
        .configure({ ...options, bindDn: 'cn=svc', password: 'p' })
        .native(native)
        .attach();
      const error = await testTool.rejectionOf(ldap.connect());
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.core.transport.refused');
      testMatch.like(error.params, { kind: 'ldap', name, tls, hasCredentials: true });
    }
    assert.equal(calls.length, 0);
    const excepted = LegacyLdap.create('excepted')
      .configure({
        url: 'ldap://dir.corp.example',
        startTls: false,
        bindDn: 'cn=svc',
        password: 'p',
        insecure: { reason: 'directory on a closed network' },
      })
      .attach();
    await excepted.connect();
    await excepted.close();
    testMatch.same(calls, ['bind dir.corp.example']);
    testMatch.like(transportPolicy.exceptions(), [
      {
        kind: 'ldap',
        name: 'excepted',
        address: 'ldap://dir.corp.example',
        tls: 'none',
        reason: 'directory on a closed network',
      },
    ]);
  });

  test('[legacy-t220] LEGACY_LDAP_INSECURE_REASON is the exception of the config; a blank reason is refused in production', async () => {
    load('production', {
      LEGACY_LDAP_URL: 'ldap://dir.corp.example:389',
      LEGACY_LDAP_START_TLS: 'false',
      LEGACY_LDAP_INSECURE_REASON: 'directory on a closed network',
    });
    record();
    const ldap = LegacyLdap.create().configure(LEGACY_LDAP_CONFIG).attach();
    testMatch.like(ldap.$leyyo.options(), {
      insecure: { reason: 'directory on a closed network' },
    });
    await ldap.connect();
    await ldap.close();
    testMatch.like(transportPolicy.exceptions(), [{ kind: 'ldap', name: 'main', tls: 'none' }]);
    const blank = LegacyLdap.create('blank')
      .configure({ url: 'ldap://dir.corp.example', startTls: false, insecure: { reason: '' } })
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

  test('[legacy-t116] the main connection reads LEGACY_LDAP_*, another name its own keys', () => {
    vi.stubEnv('LEGACY_LDAP_URL', 'ldap://dir:389');
    vi.stubEnv('LEGACY_LDAP_BIND_DN', 'uid=svc,dc=example,dc=com');
    vi.stubEnv('LEGACY_LDAP_PASSWORD', 'secret');
    vi.stubEnv('LEGACY_LDAP_BASE_DN', 'dc=example,dc=com');
    vi.stubEnv('LEGACY_LDAP_START_TLS', 'true');
    vi.stubEnv('LEGACY_LDAP_CONNECT_TIMEOUT_MS', '3000');
    vi.stubEnv('LEGACY_LDAP_TIMEOUT_MS', '5000');
    vi.stubEnv('LEGACY_LDAP_AD_URL', 'ldaps://ad:636');
    vi.stubEnv('LEGACY_LDAP_AD_BASE_DN', 'dc=corp,dc=local');
    const main = LegacyLdap.create().configure(LEGACY_LDAP_CONFIG).attach();
    const ad = LegacyLdap.create('ad').configure(LEGACY_LDAP_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(main.$leyyo.options(), {
      url: 'ldap://dir:389',
      bindDn: 'uid=svc,dc=example,dc=com',
      password: 'secret',
      baseDn: 'dc=example,dc=com',
      startTls: true,
      connectTimeoutMs: 3000,
      timeoutMs: 5000,
    });
    testMatch.like(ad.$leyyo.options(), {
      url: 'ldaps://ad:636',
      baseDn: 'dc=corp,dc=local',
    });
    assert.equal(ad.$leyyo.options().bindDn, undefined);
  });
});
