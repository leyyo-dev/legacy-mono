import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Socket } from 'node:net';
import { config, DeveloperError, envSource, ServiceUnavailableError } from '@leyyo/core';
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
import { LEGACY_LDAP_CONFIG, LegacyLdap, ldapts, type LegacyLdapOptions } from '@leyyo/legacy-ldap';

// The server tests run when LEGACY_LDAP_URL is set (my-ldap, lldap: ldap://127.0.0.1:3890), with
// _BIND_DN, _PASSWORD and _BASE_DN of the catalog's "Env" block; skipped otherwise. They need the
// test user `ali` (password Fener77!!) of the container's bootstrap.
const env = testTool.envOf('LEGACY_LDAP');
const url = env['url'];
const server: LegacyLdapOptions = {
  url: url ?? 'ldap://127.0.0.1:3890',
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

describe('[1.1] LDAP without a server', () => {
  it('[1.1.1] the URL is ldap:// or ldaps://, StartTLS only on ldap://', async () => {
    const wrong = LegacyLdap.create('wrong').configure({ url: 'http://x' }).attach();
    await expect(wrong.connect()).rejects.toMatchObject({ code: 'leyyo.legacy.ldap.invalid-url' });
    const tls = LegacyLdap.create('tls')
      .configure({ url: 'ldaps://x:636', startTls: true })
      .attach();
    await expect(tls.connect()).rejects.toMatchObject({
      code: 'leyyo.legacy.ldap.start-tls-on-ldaps',
    });
  });

  it('[1.1.2] runs nothing before connect, and a search needs a base', async () => {
    const db = LegacyLdap.create('closed').configure(offline).attach();
    await expect(db.search('(uid=x)')).rejects.toThrow(LegacyUnavailableError);
    await expect(db.authenticate('uid=x', 'p')).rejects.toThrow(LegacyUnavailableError);
    const none = LegacyLdap.create('no-base').configure({ url: offline.url }).attach();
    await none.connect();
    await expect(none.search('(uid=x)')).rejects.toThrow(DeveloperError);
    await expect(none.findOne('(uid=x)')).rejects.toMatchObject({
      code: 'leyyo.legacy.ldap.missing-base',
    });
    await none.close();
  });

  it('[1.1.3] maps the errors of ldapts by their result code and the socket errors', () => {
    const db = LegacyLdap.create('errors').configure(offline).attach();
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const cases: [Error, unknown][] = [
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
      expect(db.mapError(error), error.constructor.name).toBeInstanceOf(cls);
    }
    // ldapts' filterError (87) has no class of its own.
    const filterError = new ldapts.UnknownStatusCodeError(87);
    expect(db.mapError(filterError)).toBeInstanceOf(LegacyRequestError);
  });

  it('[1.1.4] a filter that does not parse is a request error, without a server', async () => {
    const db = LegacyLdap.create('filter').configure(offline).attach();
    await db.connect();
    await expect(db.search('(uid=a')).rejects.toThrow(LegacyRequestError);
    await db.close();
  });

  it('[1.1.5] an empty password or DN is false without asking the server', async () => {
    const db = LegacyLdap.create('empty').configure(offline).attach();
    await db.connect();
    const bind = vi.spyOn(ldapts.Client.prototype, 'bind');
    expect(await db.authenticate('uid=a,dc=example,dc=com', '')).toBe(false);
    expect(await db.authenticate('', 'secret')).toBe(false);
    expect(bind).not.toHaveBeenCalled();
    await db.close();
  });

  it('[1.1.6] add, modify, delete and compare call ldapts with the values given (mocked client)', async () => {
    const db = LegacyLdap.create('mocked').configure(offline).attach();
    await db.connect();
    const proto = ldapts.Client.prototype;
    const add = vi.spyOn(proto, 'add').mockResolvedValue();
    const modify = vi.spyOn(proto, 'modify').mockResolvedValue();
    const del = vi.spyOn(proto, 'del').mockResolvedValue();
    const compare = vi.spyOn(proto, 'compare').mockResolvedValue(true);
    const dn = 'uid=new,ou=people,dc=example,dc=com';
    await db.add(dn, { objectClass: ['person', 'inetOrgPerson'], uid: 'new' });
    expect(add).toHaveBeenCalledWith(dn, { objectClass: ['person', 'inetOrgPerson'], uid: 'new' });
    const change = new ldapts.Change({
      operation: 'replace',
      modification: new ldapts.Attribute({ type: 'cn', values: ['New'] }),
    });
    await db.modify(dn, change);
    await db.modify(dn, [change, change]);
    expect(modify).toHaveBeenNthCalledWith(1, dn, change);
    expect(modify).toHaveBeenNthCalledWith(2, dn, [change, change]);
    await db.delete(dn);
    expect(del).toHaveBeenCalledWith(dn);
    expect(await db.compare(dn, 'uid', 'new')).toBe(true);
    expect(compare).toHaveBeenCalledWith(dn, 'uid', 'new');

    add.mockRejectedValueOnce(new ldapts.AlreadyExistsError());
    await expect(db.add(dn, { uid: 'new' })).rejects.toThrow(LegacyConflictError);
    del.mockRejectedValueOnce(new ldapts.NoSuchObjectError());
    await expect(db.delete(dn)).rejects.toThrow(LegacyNotFoundError);
    modify.mockRejectedValueOnce(new ldapts.NotAllowedOnRDNError());
    await expect(db.modify(dn, change)).rejects.toThrow(LegacyRequestError);
    await db.close();
  });

  it('[1.1.7] the options win over .native(...)', async () => {
    const db = LegacyLdap.create('native')
      .configure({ ...offline, timeoutMs: 1234, connectTimeoutMs: 567 })
      .native({ strictDN: false, url: 'ldap://other:389' } as never)
      .attach();
    await db.connect();
    const options = (db.native as unknown as { clientOptions: Record<string, unknown> })
      .clientOptions;
    expect(options).toMatchObject({
      url: offline.url,
      strictDN: false,
      timeout: 1234,
      connectTimeout: 567,
    });
    await db.close();
  });

  it('[1.1.8] an answer to one operation (time limit, busy, unwilling, no rights) is never unavailable', () => {
    const db = LegacyLdap.create('per-operation').configure(offline).attach();
    const cases: [Error, unknown][] = [
      [new ldapts.TimeLimitExceededError(), LegacyTimeoutError],
      [new ldapts.BusyError(), LegacyQuotaError],
      [new ldapts.UnwillingToPerformError(), LegacySystemError],
      [new ldapts.InsufficientAccessError(), LegacyAuthenticationError],
      [new Error('ModifyRequest: Operation timed out'), LegacyTimeoutError],
    ];
    for (const [error, cls] of cases) {
      const mapped = db.mapError(error);
      expect(mapped, error.constructor.name).toBeInstanceOf(cls);
      expect(mapped, error.constructor.name).not.toBeInstanceOf(LegacyUnavailableError);
    }
  });

  it('[1.1.9] a server that is unavailable (52) marks the connection down; a busy one (51) is a 429', () => {
    const db = LegacyLdap.create('down').configure(offline).attach();
    const down = db.mapError(new ldapts.UnavailableError());
    expect(down).toBeInstanceOf(LegacyUnavailableError);
    expect(down).toBeInstanceOf(ServiceUnavailableError);
    const busy = db.mapError(new ldapts.BusyError());
    expect(busy).toBeInstanceOf(LegacyQuotaError);
    expect(busy.params['$status']).toBe(429);
  });

  it('[1.1.10] operations wait 30 seconds and connecting 10 by default; 0 turns a limit off', async () => {
    const db = LegacyLdap.create('defaults').configure(offline).attach();
    await db.connect();
    const optionsOf = (ldap: LegacyLdap): Record<string, unknown> =>
      (ldap.native as unknown as { clientOptions: Record<string, unknown> }).clientOptions;
    expect(optionsOf(db)).toMatchObject({ timeout: 30_000, connectTimeout: 10_000 });
    await db.close();
    const off = LegacyLdap.create('no-limits')
      .configure({ ...offline, timeoutMs: 0, connectTimeoutMs: 0 })
      .attach();
    await off.connect();
    expect(optionsOf(off)).toMatchObject({ timeout: 0, connectTimeout: 0 });
    await off.close();
  });

  it('[1.1.11] a bind to a server that never answers fails after the default timeout', async () => {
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
        expect(sockets.size).toBe(1);
      });
      await vi.advanceTimersByTimeAsync(29_000);
      expect(await Promise.race([pending, Promise.resolve('waiting')])).toBe('waiting');
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await pending).toBeInstanceOf(LegacyTimeoutError);
    } finally {
      vi.useRealTimers();
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise((resolve) => silent.close(resolve));
    }
  });
});

describe.skipIf(url === undefined)('[2.1] LDAP server', () => {
  const open = async (name: string): Promise<LegacyLdap> => {
    const db = LegacyLdap.create(name).configure(server).attach();
    await db.connect();
    return db;
  };

  it('[2.1.1] binds as the service account, pings and searches', async () => {
    const db = await open('search');
    await db.ping();
    const entries = await db.search(ldapts.escapeFilter`(uid=${'ali'})`, {
      attributes: ['uid', 'mail'],
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ dn: `uid=ali,${people}`, uid: 'ali' });
    const all = await db.search('(objectClass=person)', { base: people, scope: 'one' });
    expect(all.length).toBeGreaterThan(1);
    const paged = await db.search('(objectClass=person)', { paged: { pageSize: 2 } });
    expect(paged.length).toBe(all.length);
    // lldap ignores the size limit of the request; the driver cuts the list itself.
    const limited = await db.search('(objectClass=person)', { sizeLimit: 2 });
    expect(limited).toHaveLength(2);
    await db.close();
  });

  it('[2.1.2] findOne gives the first entry or undefined; values are escaped', async () => {
    const db = await open('find');
    const ali = await db.findOne(new ldapts.EqualityFilter({ attribute: 'uid', value: 'ali' }));
    expect(ali?.dn).toBe(`uid=ali,${people}`);
    expect(await db.findOne(ldapts.escapeFilter`(uid=${'nobody'})`)).toBeUndefined();
    // An injection attempt stays a value: no entry has this uid.
    expect(await db.findOne(ldapts.escapeFilter`(uid=${'*)(uid=*'})`)).toBeUndefined();
    await db.close();
  });

  it('[2.1.3] authenticates a user on a client of its own', async () => {
    const db = await open('auth');
    expect(await db.authenticate(`uid=ali,${people}`, 'Fener77!!')).toBe(true);
    expect(await db.authenticate(`uid=ali,${people}`, 'wrong')).toBe(false);
    expect(await db.authenticate(`uid=nobody,${people}`, 'wrong')).toBe(false);
    // The service connection keeps its bind: it still reads as the service account.
    expect(await db.findOne('(uid=ali)')).toBeDefined();
    await db.close();
  });

  it('[2.1.4] adds, compares and deletes an entry; maps the errors of the server', async () => {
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
    // a system error here; [1.1.6] covers 68.
    await expect(
      db.add(dn, { objectClass: ['person', 'inetOrgPerson'], uid: 'x', cn: 'x', sn: 'x' }),
    ).rejects.toThrow(LegacySystemError);
    expect(await db.compare(dn, 'cn', 'Leyyo Test')).toBe(true);
    expect(await db.compare(dn, 'cn', 'Other')).toBe(false);
    // lldap does not change user attributes over LDAP (unwillingToPerform): that operation fails,
    // the connection stays up.
    const change = new ldapts.Change({
      operation: 'replace',
      modification: new ldapts.Attribute({ type: 'cn', values: ['Changed'] }),
    });
    await expect(db.modify(dn, change)).rejects.toThrow(LegacySystemError);
    await db.delete(dn);
    await expect(db.delete(dn)).rejects.toThrow(LegacyNotFoundError);
    await db.close();
  });

  it('[2.1.5] a wrong service password fails to open with an authentication error', async () => {
    const db = LegacyLdap.create('wrong-password')
      .configure({ ...server, password: 'wrong' })
      .attach();
    await expect(db.connect()).rejects.toThrow(LegacyAuthenticationError);
  });

  it('[2.1.6] binds again after the server dropped the connection', async () => {
    const db = await open('rebind');
    (db.native as unknown as { socket: Socket }).socket.destroy();
    await vi.waitFor(() => {
      expect(db.native.isConnected).toBe(false);
    });
    // lldap answers an anonymous search with nothing; the entry proves the rebind.
    expect(await db.findOne('(uid=ali)')).toBeDefined();
    expect(db.native.isBound).toBe(true);
    await db.close();
  });
});

describe('[3.1] config', () => {
  afterEach(() => {
    config.$testReset();
    vi.unstubAllEnvs();
  });

  it('[3.1.1] the main connection reads LEGACY_LDAP_*, another name its own keys', () => {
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
    expect(main.$leyyo.options()).toMatchObject({
      url: 'ldap://dir:389',
      bindDn: 'uid=svc,dc=example,dc=com',
      password: 'secret',
      baseDn: 'dc=example,dc=com',
      startTls: true,
      connectTimeoutMs: 3000,
      timeoutMs: 5000,
    });
    expect(ad.$leyyo.options()).toMatchObject({
      url: 'ldaps://ad:636',
      baseDn: 'dc=corp,dc=local',
    });
    expect(ad.$leyyo.options().bindDn).toBeUndefined();
  });
});
