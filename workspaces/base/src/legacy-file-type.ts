// samet-define:literal
const ITEMS = ['file', 'directory', 'symlink', 'other'] as const;
/** What an entry of a remote folder is. */
export type LegacyFileType = (typeof ITEMS)[number];
/** Every `LegacyFileType`, to iterate or validate. */
export const LegacyFileTypeItems: readonly [LegacyFileType, ...LegacyFileType[]] = ITEMS;
