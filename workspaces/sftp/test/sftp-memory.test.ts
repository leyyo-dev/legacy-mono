import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { text } from 'node:stream/consumers';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  legacies,
  LegacyConflictError,
  LegacyNotFoundError,
  LegacyRequestError,
  LegacyUnavailableError,
} from '@leyyo/legacy';
import { LegacySftp } from '@leyyo/legacy-sftp';
import { LegacySftpMemory } from '@leyyo/legacy-sftp/testing';

afterEach(() => {
  legacies.$testReset();
});

describe('SFTP in memory', () => {
  test('[legacy-t118] is a LegacySftp of the pool; its files work like the driver, kept in files', async () => {
    const memory = LegacySftpMemory.create('files')
      .configure({ host: 'memory', user: 'test' })
      .attach();
    const sftp = legacies.get(LegacySftp, 'files');
    assert.equal(sftp, memory);
    await assert.rejects(sftp.list(), LegacyUnavailableError);
    await sftp.connect();
    await sftp.ping();
    await sftp.mkdir('in/2026');
    await sftp.write('in/2026/a.csv', 'id;name');
    testMatch.same(
      (await sftp.list('in/2026')).map((e) => [e.name, e.type, e.size]),
      [['a.csv', 'file', 7]],
    );
    assert.equal(await text(await sftp.readStream('in/2026/a.csv')), 'id;name');
    await sftp.rename('in/2026/a.csv', 'in/a.csv');
    assert.equal(await sftp.exists('in/2026/a.csv'), false);
    assert.equal(new TextDecoder().decode(await memory.files.read('in/a.csv')), 'id;name');
    testMatch.like(await sftp.stat('in/a.csv'), { type: 'file', size: 7 });
    await sftp.remove('in/a.csv');
    await sftp.rmdir('in/2026');
    await memory.files.write('ready.txt', 'yes');
    assert.equal(new TextDecoder().decode(await sftp.read('ready.txt')), 'yes');
    await sftp.close();
    await sftp.connect();
    assert.equal(await sftp.exists('ready.txt'), true);
  });

  test('[legacy-t119] the errors of the driver; exec and the channel are refused', async () => {
    const sftp = LegacySftpMemory.create().configure({ host: 'memory', user: 'test' }).attach();
    await sftp.connect();
    await sftp.write('a.txt', 'a');
    await assert.rejects(sftp.read('/a.txt'), LegacyRequestError);
    await assert.rejects(sftp.read('b.txt'), LegacyNotFoundError);
    await assert.rejects(sftp.write('a.txt', 'b', { canOverwrite: false }), LegacyConflictError);
    assert.equal(
      await testTool.rejectionCodeOf(sftp.exec('ls')),
      'leyyo.legacy.sftp.memory-unsupported',
    );
    assert.equal(
      await testTool.rejectionCodeOf(sftp.$leyyo.channel()),
      'leyyo.legacy.sftp.memory-unsupported',
    );
  });
});
