// leyyo-define:literal
const ITEMS = ['text', 'digest'] as const;
/** How a WS-Security UsernameToken carries the password: as it is, or as a digest with a nonce. */
export type LegacySoapPasswordType = (typeof ITEMS)[number];
/** The password types of a WS-Security UsernameToken. */
export const LegacySoapPasswordTypeItems: readonly [
  LegacySoapPasswordType,
  ...LegacySoapPasswordType[],
] = ITEMS;
