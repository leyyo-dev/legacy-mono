import { createRequire } from 'node:module';
import type * as Ssh2Module from 'ssh2';

// ssh2 is CommonJS: Node's ESM loader finds only some of its exports by name (`Client`), so
// `import * as` would miss `utils`, `Server` and the others. Loaded with `require`, it is whole.
const load = createRequire(import.meta.url);

/**
 * ssh2 itself, every member of it, the only copy of the process, for applications that need it:
 * `import { ssh2 } from '@leyyo/legacy-ssh/sdk'`. Kept out of the main entry, so importing the
 * driver loads no library; the driver loads it when its connection opens.
 */
export const ssh2: typeof Ssh2Module = load('ssh2') as typeof Ssh2Module;

export type * as Ssh2 from 'ssh2';
