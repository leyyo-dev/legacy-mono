import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  legacies,
  LegacyQuotaError,
  LegacyRequestError,
  LegacyUnavailableError,
} from '@leyyo/legacy';
import { LegacySsh } from '@leyyo/legacy-ssh';
import { LegacySshMemory } from '@leyyo/legacy-ssh/testing';

afterEach(() => {
  legacies.$testReset();
});

describe('SSH in memory', () => {
  test('[legacy-t172] is a LegacySsh of the pool; commands answer as the test says and are kept', async () => {
    const memory = LegacySshMemory.create('build')
      .configure({ host: 'memory', user: 'test' })
      .attach();
    memory
      .answer('ls -1', { stdout: 'a\nb\n' })
      .answer(/^grep /, (c) => ({ stdout: c.stdin ?? '', code: c.env?.['FAIL'] === '1' ? 1 : 0 }));
    const ssh = legacies.get(LegacySsh, 'build');
    assert.equal(ssh, memory);
    await assert.rejects(ssh.exec('ls -1'), LegacyUnavailableError);
    await ssh.connect();
    await ssh.ping();
    testMatch.same(await ssh.exec('ls -1'), { stdout: 'a\nb\n', stderr: '', code: 0 });
    // A non-zero exit code is a result, as with the driver.
    testMatch.like(await ssh.exec('grep x', { stdin: 'x\n', env: { FAIL: '1' }, cwd: 'logs' }), {
      stdout: 'x\n',
      code: 1,
    });
    testMatch.same(memory.commands, [
      { command: 'ls -1' },
      { command: 'grep x', cwd: 'logs', env: { FAIL: '1' }, stdin: 'x\n' },
    ]);
    // A later answer of a command wins.
    memory.answer('ls -1', { stdout: 'c\n' });
    assert.equal((await ssh.exec('ls -1')).stdout, 'c\n');
  });

  test('[legacy-t173] an unknown command, a bad env name and too much output are refused', async () => {
    const ssh = LegacySshMemory.create().configure({ host: 'memory', user: 'test' }).attach();
    ssh.answer('cat big', { stdout: 'x'.repeat(100) });
    await ssh.connect();
    assert.equal(
      await testTool.rejectionCodeOf(ssh.exec('rm -rf /')),
      'leyyo.legacy.ssh.memory-unknown-command',
    );
    await assert.rejects(ssh.exec('cat big', { env: { 'A-B': '1' } }), LegacyRequestError);
    await assert.rejects(ssh.exec('cat big', { maxOutputBytes: 10 }), LegacyQuotaError);
    assert.equal((await ssh.exec('cat big')).stdout.length, 100);
    assert.equal(ssh.commands.length, 3);
  });
});
