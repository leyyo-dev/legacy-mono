import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { testTemp } from '../../../vitest.temp.ts';

describe('[9.1] test temp folders', () => {
  it('[9.1.1] each test file runs in a temp folder of its own, named after this repository', () => {
    expect(testTemp.prefix).toBe('leyyo-test-legacy-mono-');
    expect(path.basename(os.tmpdir()).startsWith(testTemp.prefix)).toBe(true);
  });

  it('[9.1.2] a run sweeps the folders of this repository left a day ago; the rest stay', () => {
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
    expect(testTemp.sweep(outer)).toEqual([old]);
    expect([old, fresh, other, file].map((p) => fs.existsSync(p))).toEqual([
      false,
      true,
      true,
      true,
    ]);
    expect(testTemp.sweep(path.join(outer, 'missing'))).toEqual([]);
    expect(path.basename(testTemp.create(outer)).startsWith(testTemp.prefix)).toBe(true);
  });
});
