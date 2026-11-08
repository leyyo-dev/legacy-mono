// samet-define:literal
const ITEMS = ['none', 'explicit', 'implicit'] as const;
/**
 * The TLS of an FTP connection: none (plain FTP), explicit FTPS (`AUTH TLS` on the plain port) or
 * implicit FTPS (TLS from the first byte, usually on port 990).
 */
export type LegacyFtpSecurity = (typeof ITEMS)[number];
/** The TLS modes of an FTP connection. */
export const LegacyFtpSecurityItems: readonly [LegacyFtpSecurity, ...LegacyFtpSecurity[]] = ITEMS;
