import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { text } from 'node:stream/consumers';
import { testMatch, testTool } from '@leyyo/core/testing';
import { legacies, LegacyNotFoundError, LegacyUnavailableError } from '@leyyo/legacy';
import { LegacyImap } from '@leyyo/legacy-imap';
import { LegacyImapMemory } from '@leyyo/legacy-imap/testing';

const RAW = (subject: string, from = 'Ada <ada@example.com>'): string =>
  `From: ${from}\r\nTo: billing@example.com\r\nSubject: ${subject}\r\nDate: Mon, 16 Nov 2026 10:00:00 +0000\r\nMessage-ID: <${subject}@example.com>\r\n\r\nBody of ${subject}\r\n`;

afterEach(() => {
  legacies.$testReset();
});

describe('IMAP in memory', () => {
  test('[legacy-t73] is a LegacyImap of the pool; delivered messages are searched, fetched and downloaded', async () => {
    const memory = LegacyImapMemory.create('billing')
      .configure({ host: 'memory', user: 'test' })
      .attach();
    const imap = legacies.get(LegacyImap, 'billing');
    assert.equal(imap, memory);
    await assert.rejects(imap.mailboxes(), LegacyUnavailableError);
    await imap.connect();
    await imap.ping();
    assert.equal(memory.deliver('INBOX', RAW('invoice-1')), 1);
    assert.equal(memory.deliver('INBOX', RAW('invoice-2', 'bob@example.com'), ['\\Seen']), 2);
    memory.deliver('Archive', RAW('old'));
    testMatch.same(
      (await imap.mailboxes()).map((m) => m.path),
      ['Archive', 'INBOX'],
    );
    testMatch.same(await imap.search('INBOX', { all: true }), [1, 2]);
    testMatch.same(await imap.search('INBOX', { seen: false }), [1]);
    testMatch.same(await imap.search('INBOX', { from: 'BOB@' }), [2]);
    testMatch.same(await imap.search('INBOX', { uid: '2:*', subject: 'invoice' }), [2]);
    testMatch.same(await imap.search('INBOX', { text: 'body of invoice-1' }), [1]);
    const [message] = await imap.fetch('INBOX', [1, 9], {
      envelope: true,
      flags: true,
      source: true,
      size: true,
    });
    testMatch.like(message, {
      seq: 1,
      uid: 1,
      envelope: {
        subject: 'invoice-1',
        messageId: '<invoice-1@example.com>',
        from: [{ name: 'Ada', address: 'ada@example.com' }],
        to: [{ address: 'billing@example.com' }],
        date: testMatch.anyOf(Date),
      },
    });
    assert.ok(message !== undefined);
    assert.equal(message.flags?.size, 0);
    assert.equal(message.source?.toString(), RAW('invoice-1'));
    assert.equal(message.size, RAW('invoice-1').length);
    assert.equal(await text(await imap.download('INBOX', 2)), RAW('invoice-2', 'bob@example.com'));
  });

  test('[legacy-t74] flags, move, delete and append change what the mailboxes hold', async () => {
    const memory = LegacyImapMemory.create().configure({ host: 'memory', user: 'test' }).attach();
    await memory.connect();
    memory.deliver('INBOX', RAW('a'));
    memory.deliver('INBOX', RAW('b'));
    memory.deliver('Done', RAW('c'));
    await memory.markSeen('INBOX', [1, 2]);
    await memory.markUnseen('INBOX', [2]);
    testMatch.same(await memory.search('INBOX', { seen: true }), [1]);
    testMatch.same([...(await memory.move('INBOX', [1], 'Done'))], [[1, 2]]);
    testMatch.same(
      memory.messages('Done').map((m) => [m.uid, [...m.flags]]),
      [
        [1, []],
        [2, ['\\Seen']],
      ],
    );
    await memory.delete('INBOX', [2]);
    testMatch.same(memory.messages('INBOX'), []);
    // UIDs are never reused.
    assert.equal(await memory.append('INBOX', RAW('d'), ['\\Flagged']), 3);
    testMatch.same(await memory.search('INBOX', { flagged: true }), [3]);
  });

  test('[legacy-t75] a missing mailbox or message is not found; what the memory does not cover is a developer error', async () => {
    const memory = LegacyImapMemory.create().configure({ host: 'memory', user: 'test' }).attach();
    await memory.connect();
    memory.deliver('INBOX', RAW('a'));
    await assert.rejects(memory.search('Nope', { all: true }), LegacyNotFoundError);
    await assert.rejects(memory.append('Nope', RAW('x')), LegacyNotFoundError);
    await assert.rejects(memory.move('INBOX', [1], 'Nope'), LegacyNotFoundError);
    await assert.rejects(memory.download('INBOX', 7), LegacyNotFoundError);
    assert.equal(
      await testTool.rejectionCodeOf(memory.search('INBOX', { since: new Date() })),
      'leyyo.legacy.imap.memory-unsupported',
    );
    assert.equal(
      await testTool.rejectionCodeOf(memory.fetch('INBOX', [1], { bodyStructure: true })),
      'leyyo.legacy.imap.memory-unsupported',
    );
    assert.equal(
      await testTool.rejectionCodeOf(memory.download('INBOX', 1, '2')),
      'leyyo.legacy.imap.memory-unsupported',
    );
    // Kept after closing.
    await memory.close();
    await memory.connect();
    testMatch.same(await memory.search('INBOX', { all: true }), [1]);
  });
});
