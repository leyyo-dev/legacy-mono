import { HookSet, type SourceHook } from '@leyyo/core';

/**
 * The hook of the legacy connections (`docs/hooks.md` of leyyo/common-mono): `opened` when a
 * connection opens, `closed` when it closes. Attached with `legacies.hook(...)`.
 */
export type LegacyHook = SourceHook;

/** The hooks attached with `legacies.hook(...)`; the base sends them its events. */
export const legacyHooks = new HookSet<LegacyHook>('legacy', '@leyyo/legacy');
