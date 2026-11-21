// leyyo-define:literal
const ITEMS = ['base', 'one', 'sub'] as const;
/** How deep an LDAP search goes: the base entry only, its children, or the whole subtree. */
export type LegacyLdapScope = (typeof ITEMS)[number];
/** The scopes of an LDAP search. */
export const LegacyLdapScopeItems: readonly [LegacyLdapScope, ...LegacyLdapScope[]] = ITEMS;
