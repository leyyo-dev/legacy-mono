// leyyo-define:literal
const ITEMS = ['none', 'basic', 'ws-security'] as const;
/** How a SOAP connection proves who it is: not at all, HTTP Basic, or a WS-Security UsernameToken. */
export type LegacySoapSecurity = (typeof ITEMS)[number];
/** The security modes of a SOAP connection. */
export const LegacySoapSecurityItems: readonly [LegacySoapSecurity, ...LegacySoapSecurity[]] =
  ITEMS;
