import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  legacies,
  LegacyConflictError,
  LegacyNotFoundError,
  LegacyRequestError,
  LegacyUnavailableError,
} from '@leyyo/legacy';
import { LegacyLdap } from '@leyyo/legacy-ldap';
import { ldapts } from '@leyyo/legacy-ldap/sdk';
import { LegacyLdapMemory } from '@leyyo/legacy-ldap/testing';

const BASE = 'dc=example,dc=com';

afterEach(() => {
  legacies.$testReset();
});

/** A directory with two people and a group. */
async function directory(): Promise<LegacyLdapMemory> {
  const ldap = LegacyLdapMemory.create().configure({ url: 'ldap://memory', baseDn: BASE }).attach();
  await ldap.connect();
  await ldap.add(BASE, { objectClass: ['top', 'domain'], dc: 'example' });
  await ldap.add(`ou=people,${BASE}`, { objectClass: 'organizationalUnit', ou: 'people' });
  await ldap.add(`uid=ada,ou=people,${BASE}`, {
    objectClass: 'inetOrgPerson',
    uid: 'ada',
    cn: 'Ada Lovelace',
    mail: ['ada@example.com', 'ada@math.org'],
    userPassword: 'secret',
  });
  await ldap.add(`uid=alan,ou=people,${BASE}`, {
    objectClass: 'inetOrgPerson',
    uid: 'alan',
    cn: 'Alan Turing',
  });
  return ldap;
}

describe('LDAP in memory', () => {
  test('[legacy-t96] is a LegacyLdap of the pool; searches by scope and filter, without userPassword', async () => {
    const memory = LegacyLdapMemory.create('people')
      .configure({ url: 'ldap://memory', baseDn: BASE })
      .attach();
    assert.equal(legacies.get(LegacyLdap, 'people'), memory);
    await assert.rejects(memory.search('(uid=*)'), LegacyUnavailableError);
    legacies.$testReset();
    const ldap = await directory();
    await ldap.ping();
    testMatch.same(
      (await ldap.search('(&(objectClass=inetOrgPerson)(cn=a*))')).map((e) => e.dn),
      [`uid=ada,ou=people,${BASE}`, `uid=alan,ou=people,${BASE}`],
    );
    testMatch.same(
      (await ldap.search('(|(mail=ADA@math.org)(!(objectClass=*)))')).map((e) => e['uid']),
      ['ada'],
    );
    testMatch.same(
      (await ldap.search('(objectClass=*)', { base: `ou=people,${BASE}`, scope: 'one' })).length,
      2,
    );
    testMatch.same(
      (await ldap.search('(objectClass=*)', { base: BASE, scope: 'base' })).map((e) => e.dn),
      [BASE],
    );
    const ada = await ldap.findOne(new ldapts.EqualityFilter({ attribute: 'UID', value: 'ada' }), {
      attributes: ['cn', 'mail'],
    });
    testMatch.same(ada, {
      dn: `uid=ada,ou=people,${BASE}`,
      cn: 'Ada Lovelace',
      mail: ['ada@example.com', 'ada@math.org'],
    });
    assert.equal((await ldap.findOne('(uid=ada)'))?.['userPassword'], undefined);
    testMatch.same(await ldap.search('(uid=*)', { sizeLimit: 1 }).then((l) => l.length), 1);
  });

  test('[legacy-t97] authenticate, compare, modify and delete as a server does', async () => {
    const ldap = await directory();
    const ada = `uid=ada,ou=people,${BASE}`;
    assert.equal(await ldap.authenticate(ada, 'secret'), true);
    assert.equal(await ldap.authenticate(ada, 'wrong'), false);
    assert.equal(await ldap.authenticate(ada, ''), false);
    assert.equal(await ldap.authenticate(`uid=none,${BASE}`, 'secret'), false);
    assert.equal(await ldap.compare(ada, 'CN', 'ada lovelace'), true);
    await assert.rejects(ldap.compare(ada, 'title', 'x'), LegacyNotFoundError);
    await ldap.modify(ada, [
      new ldapts.Change({
        operation: 'replace',
        modification: new ldapts.Attribute({ type: 'cn', values: ['Ada King'] }),
      }),
      new ldapts.Change({
        operation: 'delete',
        modification: new ldapts.Attribute({ type: 'mail', values: ['ada@math.org'] }),
      }),
    ]);
    testMatch.like(ldap.entryOf('UID=ada, ou=people, dc=example, dc=com'), {
      cn: 'Ada King',
      mail: 'ada@example.com',
      userPassword: 'secret',
    });
    // All changes or none: the second one fails, the first one is not kept.
    await assert.rejects(
      ldap.modify(ada, [
        new ldapts.Change({
          operation: 'replace',
          modification: new ldapts.Attribute({ type: 'cn', values: ['Nobody'] }),
        }),
        new ldapts.Change({
          operation: 'add',
          modification: new ldapts.Attribute({ type: 'mail', values: ['ada@example.com'] }),
        }),
      ]),
      LegacyConflictError,
    );
    testMatch.like(ldap.entryOf(ada), { cn: 'Ada King' });
    await assert.rejects(ldap.add(ada, { uid: 'ada' }), LegacyConflictError);
    await assert.rejects(ldap.delete(`ou=people,${BASE}`), LegacyConflictError);
    await ldap.delete(ada);
    await assert.rejects(ldap.delete(ada), LegacyNotFoundError);
    await assert.rejects(ldap.modify(ada, []), LegacyNotFoundError);
  });

  test('[legacy-t98] wrong filters are request errors; filters outside the subset are refused', async () => {
    const ldap = await directory();
    await assert.rejects(ldap.search('(uid=ada'), LegacyRequestError);
    await assert.rejects(ldap.search('(uid=*)', { base: `ou=none,${BASE}` }), LegacyNotFoundError);
    assert.equal(
      await testTool.rejectionCodeOf(ldap.search('(cn~=ada)')),
      'leyyo.legacy.ldap.memory-unsupported',
    );
    legacies.$testReset();
    const noBase = LegacyLdapMemory.create().configure({ url: 'ldap://memory' }).attach();
    await noBase.connect();
    assert.equal(
      testTool.codeOf(() => noBase.search('(uid=*)')),
      'leyyo.legacy.ldap.missing-base',
    );
  });
});
