import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';

/** The temp folders of this repository's tests (`vitestKit.useTempRoot` in `vitest.setup.ts`). */
const testTemp = testKit.tempRoot('legacy-mono');

describe('test temp folders', () => {
  test('[legacy-t40] each test file runs in a temp folder of its own, named after this repository', () => {
    assert.equal(testTemp.prefix, 'leyyo-test-legacy-mono-');
    assert.equal(path.basename(os.tmpdir()).startsWith(testTemp.prefix), true);
  });

  test('[legacy-t41] a run sweeps the folders of this repository left a day ago; the rest stay', () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'outer-'));
    const old = path.join(outer, `${testTemp.prefix}old`);
    const fresh = path.join(outer, `${testTemp.prefix}new`);
    const other = path.join(outer, 'leyyo-test-other-mono-old');
    const file = path.join(outer, `${testTemp.prefix}file`);
    for (const folder of [old, fresh, other]) {
      fs.mkdirSync(path.join(folder, 'inner'), { recursive: true });
    }
    fs.writeFileSync(file, '');
    const twoDaysAgo = Date.now() / 1000 - 2 * 24 * 60 * 60;
    for (const item of [old, other, file]) {
      fs.utimesSync(item, twoDaysAgo, twoDaysAgo);
    }
    testMatch.same(testTemp.sweep(outer), [old]);
    testMatch.same(
      [old, fresh, other, file].map((p) => fs.existsSync(p)),
      [false, true, true, true],
    );
    testMatch.same(testTemp.sweep(path.join(outer, 'missing')), []);
    assert.equal(path.basename(testTemp.create(outer)).startsWith(testTemp.prefix), true);
  });
});
