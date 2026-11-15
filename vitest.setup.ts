import fs from 'node:fs';
import os from 'node:os';
import { afterAll } from 'vitest';
import { testTemp } from './vitest.temp.ts';

// Test workers write nothing to stdout. The default log writer of leyyo/core writes there, and
// Vitest captures only console output, not stdout; its own reports come from the main process,
// so they are not affected. Tests of a writer give it a stream of their own.
process.stdout.write = () => true;

// Every test file gets a temp folder of its own as `os.tmpdir()` (it reads TMPDIR at each call),
// so the folders its tests make (`testKit.tempFolder`, the fake servers) are inside it, and it is
// removed with all of them when the file ends, also when a test forgot to remove its own. A run
// cut short (Ctrl-C, a crashed worker) skips `afterAll`, so the folders of this repository left a
// day ago or earlier are swept first. Nothing else of the machine's folder is touched.
const outer = os.tmpdir();
testTemp.sweep(outer);
const own = testTemp.create(outer);
process.env['TMPDIR'] = own;

afterAll(() => {
  process.env['TMPDIR'] = outer;
  fs.rmSync(own, { recursive: true, force: true });
});
