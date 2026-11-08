import { createRequire } from 'node:module';
import type * as Ssh2 from 'ssh2';

// ssh2 is CommonJS: Node's ESM loader finds only some of its exports by name (`Client`), so
// `import * as` would miss `utils`, `Server` and the others. Loaded with `require`, it is whole.
const load = createRequire(import.meta.url);

/** ssh2 itself, every member of it: the only copy applications and the SFTP driver use. */
export const ssh2: typeof Ssh2 = load('ssh2') as typeof Ssh2;

export type * as Ssh2 from 'ssh2';
