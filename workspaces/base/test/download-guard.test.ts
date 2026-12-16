import { PassThrough, Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { legacyDownloadGuard, LegacyTimeoutError, LegacySystemError } from '@leyyo/legacy';

describe('download guard', () => {
  test('[legacy-t26] passes the content through and releases once', async () => {
    let releases = 0;
    const out = legacyDownloadGuard.wrap(Readable.from([Buffer.from('a'), Buffer.from('b')]), {
      connection: 'guard',
      driver: 'fake',
      op: 'download',
      release: () => {
        releases++;
      },
    });
    assert.equal(await text(out), 'ab');
    await testTool.settle(10);
    assert.equal(releases, 1);
  });

  test('[legacy-t27] a failure before anyone reads never ends the process; the reader gets it', async () => {
    const content = new PassThrough();
    const out = legacyDownloadGuard.wrap(content, {
      connection: 'guard',
      driver: 'fake',
      op: 'read-stream',
    });
    const failure = new LegacySystemError({
      connection: 'guard',
      driver: 'fake',
      op: 'read-stream',
    });
    content.destroy(failure);
    // Nobody listens yet: the process surviving this is the assertion.
    await testTool.settle(20);
    assert.equal(out.destroyed, true);
    assert.equal(await testTool.rejectionOf(text(out)), failure);
  });

  test('[legacy-t28] a stream nobody reads is destroyed after idleTimeoutMs, and its source with it', async () => {
    let releases = 0;
    const content = new PassThrough();
    content.write('waiting');
    const out = legacyDownloadGuard.wrap(content, {
      connection: 'guard',
      driver: 'fake',
      op: 'read-stream',
      idleTimeoutMs: 50,
      release: () => {
        releases++;
      },
    });
    await testTool.settle(150);
    assert.equal(out.destroyed, true);
    assert.equal(content.destroyed, true);
    assert.equal(releases, 1);
    const error = await testTool.rejectionOf(text(out));
    assert.ok(error instanceof LegacyTimeoutError);
    testMatch.like(error.params, {
      connection: 'guard',
      driver: 'fake',
      op: 'read-stream',
      idleTimeoutMs: 50,
    });
  });

  test('[legacy-t29] a reader that keeps taking data is never cut; 0 turns the limit off', async () => {
    const content = new PassThrough();
    const out = legacyDownloadGuard.wrap(content, {
      connection: 'guard',
      driver: 'fake',
      op: 'download',
      idleTimeoutMs: 80,
    });
    const read = text(out);
    for (let index = 0; index < 5; index++) {
      content.write('x');
      await testTool.settle(40);
    }
    content.end();
    assert.equal(await read, 'xxxxx');

    const off = new PassThrough();
    const unlimited = legacyDownloadGuard.wrap(off, {
      connection: 'guard',
      driver: 'fake',
      op: 'download',
      idleTimeoutMs: 0,
    });
    await testTool.settle(100);
    assert.equal(unlimited.destroyed, false);
    off.end('late');
    assert.equal(await text(unlimited), 'late');
  });
});
