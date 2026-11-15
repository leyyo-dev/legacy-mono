import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** How long a test folder of this repository stays before a run counts it as left behind. */
const STALE_MS = 24 * 60 * 60 * 1000;

/**
 * The temp folders of the tests of this repository. Each test file gets one of its own in the
 * machine's temp folder (`leyyo-test-<repo>-XXXXXX`, see `vitest.setup.ts`), removed when the file
 * ends. A run cut short (Ctrl-C, a crashed worker) never removes it, so every run first sweeps the
 * folders of this repository that were left a day ago or earlier.
 */
export interface TestTemp {
  /** The start of the name of every folder: `leyyo-test-<repo>-`. */
  readonly prefix: string;
  /** Makes a fresh folder of this repository in `outer`; answers its path. */
  create(outer: string): string;
  /**
   * Removes the folders of this repository in `outer` that nothing changed for a day; answers
   * their paths. Newer folders (another run of now), files and the folders of other repositories
   * stay.
   */
  sweep(outer: string, now?: number): string[];
}

class TestTempImpl implements TestTemp {
  readonly prefix: string;

  constructor(repo: string) {
    this.prefix = `leyyo-test-${repo}-`;
  }

  create(outer: string): string {
    return fs.mkdtempSync(path.join(outer, this.prefix));
  }

  sweep(outer: string, now: number = Date.now()): string[] {
    let names: string[];
    try {
      names = fs.readdirSync(outer);
    } catch {
      return [];
    }
    const removed: string[] = [];
    for (const name of names.filter((n) => n.startsWith(this.prefix))) {
      const folder = path.join(outer, name);
      try {
        const stat = fs.lstatSync(folder);
        if (stat.isDirectory() && now - stat.mtimeMs >= STALE_MS) {
          fs.rmSync(folder, { recursive: true, force: true });
          removed.push(folder);
        }
      } catch {
        // Gone already: a test file in another worker swept it at the same time.
      }
    }
    return removed;
  }
}

/** The temp folders of the tests of this repository (named after its folder). */
export const testTemp: TestTemp = new TestTempImpl(
  path.basename(path.dirname(fileURLToPath(import.meta.url))),
);
