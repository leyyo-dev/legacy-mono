import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { text } from 'node:stream/consumers';
import { Readable } from 'node:stream';
import { errorTexts } from '@leyyo/core';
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
} from '@leyyo/legacy';
import { LegacyFilesMemory } from '@leyyo/legacy/testing';

describe('memory files', () => {
  test('[legacy-t30] writes, reads, lists in name order and stats files and folders', async () => {
    const files = new LegacyFilesMemory();
    await files.mkdir('reports/2026');
    await files.write('reports/2026/b.csv', 'b');
    await files.write('reports/2026/a.csv', new Uint8Array([97, 98]));
    await files.write('reports/c.txt', Readable.from(['c', 'd']));
    testMatch.same(
      (await files.list('reports/2026')).map((e) => [e.name, e.path, e.type, e.size]),
      [
        ['a.csv', 'reports/2026/a.csv', 'file', 2],
        ['b.csv', 'reports/2026/b.csv', 'file', 1],
      ],
    );
    testMatch.same(
      (await files.list()).map((e) => e.name),
      ['reports'],
    );
    assert.equal(new TextDecoder().decode(await files.read('reports/c.txt')), 'cd');
    assert.equal(await text(await files.readStream('./reports/2026/b.csv')), 'b');
    testMatch.like(await files.stat('reports'), { type: 'directory', size: 0 });
    assert.equal(await files.stat('reports/none'), undefined);
    assert.equal(await files.exists('reports/2026/a.csv'), true);
    assert.equal(await files.exists('nothing'), false);
  });

  test('[legacy-t259] a .. between backslashes is refused as by the drivers; a backslash in a name is kept', async () => {
    const files = new LegacyFilesMemory('files');
    for (const path of ['x\\..\\..\\secret.txt', 'a/..\\b', 'a\\../b']) {
      await assert.rejects(files.read(path), LegacyRequestError, path);
    }
    await files.write('a\\b..txt', 'x');
    assert.equal(await files.exists('a\\b..txt'), true);
  });

  test('[legacy-t31] the errors of the drivers: request, not found, conflict', async () => {
    const files = new LegacyFilesMemory('files');
    await files.write('a.txt', 'a');
    await files.mkdir('dir');
    await assert.rejects(files.read('/etc/passwd'), LegacyRequestError);
    await assert.rejects(files.list('a/../..'), LegacyRequestError);
    await assert.rejects(files.write('', 'x'), LegacyRequestError);
    await assert.rejects(files.read('missing.txt'), LegacyNotFoundError);
    await assert.rejects(files.list('missing'), LegacyNotFoundError);
    await assert.rejects(files.write('missing/a.txt', 'x'), LegacyNotFoundError);
    await assert.rejects(files.write('a.txt', 'x', { canOverwrite: false }), LegacyConflictError);
    await assert.rejects(files.write('dir', 'x'), LegacyConflictError);
    await assert.rejects(files.remove('dir'), LegacyConflictError);
    await assert.rejects(files.mkdir('a.txt/sub'), LegacyConflictError);
    testMatch.like(await testTool.rejectionOf(files.read('missing.txt')), {
      params: { connection: 'files', op: 'read' },
    });
    // Missing entries are nothing to remove.
    await files.remove('missing.txt');
    await files.rmdir('missing');
    assert.equal(new TextDecoder().decode(await files.read('a.txt')), 'a');
  });

  test('[legacy-t32] rename moves a folder with its content and replaces a file; rmdir only an empty folder', async () => {
    const files = new LegacyFilesMemory();
    await files.mkdir('in/deep');
    await files.write('in/deep/x.txt', 'x');
    await files.write('y.txt', 'old');
    await files.write('z.txt', 'new');
    await files.rename('in', 'out');
    assert.equal(await files.exists('in/deep/x.txt'), false);
    assert.equal(new TextDecoder().decode(await files.read('out/deep/x.txt')), 'x');
    await files.rename('z.txt', 'y.txt');
    assert.equal(new TextDecoder().decode(await files.read('y.txt')), 'new');
    await assert.rejects(files.rename('missing', 'b'), LegacyNotFoundError);
    await assert.rejects(files.rename('y.txt', 'out'), LegacyConflictError);
    await assert.rejects(files.rename('out', 'out/deep/in'), LegacyConflictError);
    await assert.rejects(files.rmdir('out'), LegacyConflictError);
    await files.remove('out/deep/x.txt');
    await files.rmdir('out/deep');
    await files.rmdir('out');
    testMatch.same(
      (await files.list()).map((e) => e.name),
      ['y.txt'],
    );
  });

  test('[legacy-t33] what is read is a copy: changing it never changes the file', async () => {
    const files = new LegacyFilesMemory();
    const body = new Uint8Array([1, 2, 3]);
    await files.write('a.bin', body);
    body[0] = 9;
    const read = await files.read('a.bin');
    read[1] = 9;
    testMatch.same([...(await files.read('a.bin'))], [1, 2, 3]);
  });

  test('[legacy-t248] a wrong path answers a caller with the path and no connection or driver, while the service reads them', async () => {
    const files = new LegacyFilesMemory('partner-ftp', 'ftp');
    const wrong = await testTool.rejectionOf(files.read('/etc/passwd'));
    assert.ok(wrong instanceof LegacyRequestError);
    testMatch.like(wrong.params, { connection: 'partner-ftp', driver: 'ftp', path: '/etc/passwd' });
    assert.ok(wrong.message.includes('partner-ftp'));
    const json = wrong.toPublicJSON();
    assert.deepEqual(json.params, { op: 'read', path: '/etc/passwd' });
    assert.equal(json.message, 'Legacy system refused the request (read)');
    assert.equal(errorTexts.localize(wrong), json.message);
  });

  test('[legacy-t249] every error class of the package keeps the connection and the driver out of an answer', () => {
    const params = { connection: 'main', driver: 'sftp', op: 'exec', key: 'PATH', timeoutMs: 50 };
    for (const cls of [
      LegacyAuthenticationError,
      LegacyConflictError,
      LegacyNotFoundError,
      LegacyQuotaError,
      LegacyRequestError,
      LegacySystemError,
      LegacyTimeoutError,
      LegacyUnavailableError,
    ]) {
      const error = new cls(params);
      assert.deepEqual(
        error.toPublicJSON().params,
        { op: 'exec', key: 'PATH', timeoutMs: 50 },
        cls.name,
      );
      assert.equal(error.params['connection'], 'main', cls.name);
      assert.equal(error.params['driver'], 'sftp', cls.name);
    }
  });
});
