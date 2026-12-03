import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { text } from 'node:stream/consumers';
import { testMatch } from '@leyyo/core/testing';
import {
  legacies,
  LegacyConflictError,
  LegacyNotFoundError,
  LegacyRequestError,
  LegacyUnavailableError,
} from '@leyyo/legacy';
import { LegacyFtp } from '@leyyo/legacy-ftp';
import { basicFtp } from '@leyyo/legacy-ftp/sdk';
import { LegacyFtpMemory } from '@leyyo/legacy-ftp/testing';

afterEach(() => {
  vi.restoreAllMocks();
  legacies.$testReset();
});

describe('FTP in memory', () => {
  test('[legacy-t44] is a LegacyFtp of the pool; its files work like the driver, kept in files', async () => {
    const memory = LegacyFtpMemory.create('reports').configure({ host: 'memory' }).attach();
    const ftp = legacies.get(LegacyFtp, 'reports');
    assert.equal(ftp, memory);
    await assert.rejects(ftp.list(), LegacyUnavailableError);
    await ftp.connect();
    await ftp.ping();
    await ftp.mkdir('in/2026');
    await ftp.write('in/2026/a.csv', 'id;name');
    testMatch.same(
      (await ftp.list('in/2026')).map((e) => [e.name, e.type, e.size]),
      [['a.csv', 'file', 7]],
    );
    assert.equal(await text(await ftp.readStream('in/2026/a.csv')), 'id;name');
    await ftp.rename('in/2026/a.csv', 'in/a.csv');
    assert.equal(await ftp.exists('in/2026/a.csv'), false);
    assert.equal(new TextDecoder().decode(await memory.files.read('in/a.csv')), 'id;name');
    testMatch.like(await ftp.stat('in/a.csv'), { type: 'file', size: 7 });
    await ftp.remove('in/a.csv');
    await ftp.rmdir('in/2026');
    testMatch.same(
      (await ftp.list('in')).map((e) => e.name),
      [],
    );
    // A test prepares a file the code under test reads.
    await memory.files.write('ready.txt', 'yes');
    assert.equal(new TextDecoder().decode(await ftp.read('ready.txt')), 'yes');
    await ftp.close();
    // Kept after closing, as the bucket in memory does.
    await ftp.connect();
    assert.equal(await ftp.exists('ready.txt'), true);
  });

  test('[legacy-t45] the errors of the driver: request, not found, conflict', async () => {
    const ftp = LegacyFtpMemory.create().configure({ host: 'memory' }).attach();
    await ftp.connect();
    await ftp.write('a.txt', 'a');
    await assert.rejects(ftp.read('../a.txt'), LegacyRequestError);
    await assert.rejects(ftp.read('b.txt'), LegacyNotFoundError);
    await assert.rejects(ftp.write('a.txt', 'b', { canOverwrite: false }), LegacyConflictError);
    testMatch.like(await ftp.read('a.txt').then((d) => new TextDecoder().decode(d)), 'a');
  });

  test('[legacy-t234] its native is a basic-ftp client that never connects', async () => {
    const access = vi.spyOn(basicFtp.Client.prototype, 'access');
    const connect = vi.spyOn(basicFtp.Client.prototype, 'connect');
    const ftp = LegacyFtpMemory.create('offline').configure({ host: 'memory' }).attach();
    await ftp.connect();
    await ftp.write('a.txt', 'a');
    await ftp.read('a.txt');
    await ftp.ping();
    assert.ok(ftp.native instanceof basicFtp.Client);
    assert.equal(ftp.native.closed, true);
    assert.equal(access.mock.calls.length, 0);
    assert.equal(connect.mock.calls.length, 0);
    await ftp.close();
  });
});
