import { LegacyLibrary } from '@leyyo/legacy';

/**
 * ssh2, loaded when the first SSH or SFTP connection opens (`ssh2` of `/sdk` for applications).
 * ssh2 is CommonJS: its default export is the whole module (`Client`, `utils`, `Server`, ...),
 * which Node's ESM loader would only partly find by name.
 */
export const ssh2Library = new LegacyLibrary(async () => (await import('ssh2')).default);

export type * as Ssh2 from 'ssh2';
