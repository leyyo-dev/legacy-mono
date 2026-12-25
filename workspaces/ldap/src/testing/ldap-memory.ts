import { DeveloperError, type HookSet } from '@leyyo/core';
import {
  LegacyConflictError,
  LegacyNotFoundError,
  LegacySetup,
  type LegacyHook,
  type LegacySettings,
} from '@leyyo/legacy';
import {
  AndFilter,
  Change,
  Client,
  EqualityFilter,
  FilterParser,
  GreaterThanEqualsFilter,
  LessThanEqualsFilter,
  NotFilter,
  OrFilter,
  PresenceFilter,
  SubstringFilter,
  type Filter,
} from 'ldapts';
import { LegacyLdapConfig, type LegacyLdapOptions } from '../config/ldap.config.ts';
import {
  LegacyLdap,
  type LegacyLdapAttributes,
  type LegacyLdapEntry,
  type LegacyLdapFilter,
  type LegacyLdapNative,
  type LegacyLdapSearchOptions,
} from '../ldap.ts';

/** The setup of `LegacyLdapMemory`: `.configure({ url: 'ldap://memory' })`, `.attach()`. */
export class LegacyLdapMemorySetup extends LegacySetup<
  LegacyLdapMemory,
  LegacyLdapOptions,
  LegacyLdapOptions,
  LegacyLdapNative
> {}

/** An entry of the memory directory: its DN as written and its attributes by name. */
interface MemoryEntry {
  readonly dn: string;
  /** The values by attribute name, as first written; names are compared without case. */
  readonly attributes: Map<string, string[]>;
}

/** The leaf filters the memory directory evaluates. */
type LeafFilter =
  | EqualityFilter
  | PresenceFilter
  | SubstringFilter
  | GreaterThanEqualsFilter
  | LessThanEqualsFilter;

/** The attribute a search never returns unless it names it, as servers keep it hidden. */
const PASSWORD = 'userpassword';

/**
 * An LDAP directory in memory, for tests of code that uses `LegacyLdap` without a server
 * (`prv.6.10`): `LegacyLdapMemory.create().configure({ url: 'ldap://memory', baseDn }).attach()`.
 * It is a `LegacyLdap`, so `legacies.get(LegacyLdap)` and `@InjectLegacy(LegacyLdap)` give it, and
 * its calls run through the base like the driver's (open check, metrics, connection state). It
 * keeps its entries while the object lives, closing included; a test adds them with `add`.
 *
 * The subset: DNs are compared without case and without spaces around `,` and `=`; attribute
 * names without case; values as text. The parent of a new entry need not exist (no naming
 * contexts). Filters (a text or ldapts' filter objects): equality, presence, substring (`*`),
 * `>=`, `<=`, `&`, `|`, `!`; equality and substring compare without case. An approximate (`~=`)
 * or extensible filter is refused with `leyyo.legacy.ldap.memory-unsupported`; paging is ignored.
 * `authenticate` compares the password with the entry's `userPassword` as it is (no hashes);
 * `userPassword` comes back from a search only when `attributes` names it. The errors are the
 * driver's: a missing entry or base `LegacyNotFoundError`, an existing entry, a value that exists
 * already or an entry with children to delete `LegacyConflictError`, a wrong filter text
 * `LegacyRequestError`. It opens no socket: its `native` is an ldapts client that never connects.
 */
export class LegacyLdapMemory extends LegacyLdap {
  /**
   * Opens at start by default (the leyyo `dsr.3.8` rule): it opens nothing real, so its `native`
   * reads right after the start; `eager: false` still leaves it for its first operation.
   */
  static override defaultEager = true;

  /** The entries by normalized DN. */
  private readonly _entries = new Map<string, MemoryEntry>();

  /** The setup of an LDAP directory in memory. */
  static override create(name?: string): LegacyLdapMemorySetup {
    return new LegacyLdapMemorySetup(
      name,
      (settings, n, library, hooks) => new LegacyLdapMemory(n, settings, library, hooks),
      LegacyLdapConfig,
    );
  }

  protected constructor(
    name: string,
    settings: LegacySettings<LegacyLdapOptions, LegacyLdapOptions>,
    library: LegacyLdapNative | undefined,
    hooks: HookSet<LegacyHook> | undefined,
  ) {
    super(name, settings, library, hooks);
  }

  /** The entry of a DN with every attribute (`userPassword` included), for the checks of a test. */
  entryOf(dn: string): LegacyLdapEntry | undefined {
    const entry = this._entries.get(this._key(dn));
    return entry === undefined ? undefined : this._view(entry, undefined, true);
  }

  /** The entries that match `filter` in the scope below the base, in the order they were added. */
  override search(
    filter: LegacyLdapFilter,
    options: LegacyLdapSearchOptions = {},
  ): Promise<LegacyLdapEntry[]> {
    const base = this._searchBase(options);
    return this.run('search', () => Promise.resolve(this._search(base, filter, options)));
  }

  /** The first entry that matches `filter`; `undefined` when none does. */
  override findOne(
    filter: LegacyLdapFilter,
    options: Omit<LegacyLdapSearchOptions, 'sizeLimit' | 'paged'> = {},
  ): Promise<LegacyLdapEntry | undefined> {
    const base = this._searchBase(options);
    return this.run('find-one', () =>
      Promise.resolve(this._search(base, filter, { ...options, sizeLimit: 1 })[0]),
    );
  }

  /** Whether `password` is the `userPassword` of `dn`; an empty one and an unknown DN are `false`. */
  override authenticate(dn: string, password: string): Promise<boolean> {
    return this.run('authenticate', () => {
      if (!dn || typeof password !== 'string' || password === '') {
        return Promise.resolve(false);
      }
      const values = this._valuesOf(this._entries.get(this._key(dn)), PASSWORD);
      return Promise.resolve(values?.includes(password) === true);
    });
  }

  /** Adds an entry; an existing one is a `LegacyConflictError`. */
  override add(dn: string, attributes: LegacyLdapAttributes): Promise<void> {
    return this.run('add', () => {
      const key = this._key(dn);
      if (this._entries.has(key)) {
        throw new LegacyConflictError({ connection: this.name, driver: this.tech, op: 'add' });
      }
      const values = new Map<string, string[]>();
      for (const [name, value] of Object.entries(attributes)) {
        values.set(name, typeof value === 'string' ? [value] : [...value]);
      }
      this._entries.set(key, { dn, attributes: values });
      return Promise.resolve();
    });
  }

  /** Applies ldapts' changes in order, all or none. */
  override modify(dn: string, changes: Change | readonly Change[]): Promise<void> {
    return this.run('modify', () => {
      const entry = this._entryAt(dn, 'modify');
      // Applied to a copy first: all changes or none.
      const next = new Map<string, string[]>([...entry.attributes].map(([k, v]) => [k, [...v]]));
      for (const change of changes instanceof Change ? [changes] : changes) {
        this._apply(next, change);
      }
      this._entries.set(this._key(dn), { dn: entry.dn, attributes: next });
      return Promise.resolve();
    });
  }

  /** Deletes an entry; a missing one is `LegacyNotFoundError`, one with children `LegacyConflictError`. */
  override delete(dn: string): Promise<void> {
    return this.run('delete', () => {
      const key = this._key(dn);
      this._entryAt(dn, 'delete');
      if ([...this._entries.keys()].some((k) => k.endsWith(`,${key}`))) {
        throw new LegacyConflictError({ connection: this.name, driver: this.tech, op: 'delete' });
      }
      this._entries.delete(key);
      return Promise.resolve();
    });
  }

  /** Whether an attribute of an entry has the value, compared without case. */
  override compare(dn: string, attribute: string, value: string): Promise<boolean> {
    return this.run('compare', () => {
      const values = this._valuesOf(this._entryAt(dn, 'compare'), attribute);
      if (values === undefined) {
        throw new LegacyNotFoundError({ connection: this.name, driver: this.tech, op: 'compare' });
      }
      return Promise.resolve(values.some((v) => v.toLowerCase() === value.toLowerCase()));
    });
  }

  /** An ldapts client that never connects; no bind, no StartTLS. */
  protected override open(): Promise<Client> {
    return Promise.resolve(new Client({ url: 'ldap://memory' }));
  }

  /** Nothing to unbind. */
  protected override shut(): Promise<void> {
    return Promise.resolve();
  }

  /** Always up. */
  protected override check(): Promise<void> {
    return Promise.resolve();
  }

  /** The entries below `base` in the scope that match the filter, in the order they were added. */
  private _search(
    base: string,
    filter: LegacyLdapFilter,
    options: LegacyLdapSearchOptions,
  ): LegacyLdapEntry[] {
    const parsed = typeof filter === 'string' ? FilterParser.parseString(filter) : filter;
    const baseKey = this._key(base);
    if (baseKey !== '' && !this._entries.has(baseKey)) {
      throw new LegacyNotFoundError({ connection: this.name, driver: this.tech, op: 'search' });
    }
    const scope = options.scope ?? 'sub';
    const found: LegacyLdapEntry[] = [];
    for (const [key, entry] of this._entries) {
      const isIn =
        scope === 'base'
          ? key === baseKey
          : scope === 'one'
            ? this._parentOf(key) === baseKey
            : key === baseKey || baseKey === '' || key.endsWith(`,${baseKey}`);
      if (isIn && this._matches(parsed, entry)) {
        found.push(this._view(entry, options.attributes, false));
      }
    }
    return options.sizeLimit === undefined ? found : found.slice(0, options.sizeLimit);
  }

  /**
   * Whether an entry matches a filter.
   * @throws {DeveloperError} `leyyo.legacy.ldap.memory-unsupported` for a filter outside the subset.
   */
  private _matches(filter: Filter, entry: MemoryEntry): boolean {
    if (filter instanceof AndFilter) {
      return filter.filters.every((f) => this._matches(f, entry));
    }
    if (filter instanceof OrFilter) {
      return filter.filters.some((f) => this._matches(f, entry));
    }
    if (filter instanceof NotFilter) {
      return !this._matches(filter.filter, entry);
    }
    if (
      filter instanceof EqualityFilter ||
      filter instanceof PresenceFilter ||
      filter instanceof SubstringFilter ||
      filter instanceof GreaterThanEqualsFilter ||
      filter instanceof LessThanEqualsFilter
    ) {
      return this._matchesLeaf(filter, entry);
    }
    throw new DeveloperError(
      'leyyo.legacy.ldap.memory-unsupported',
      'The LDAP directory in memory has no such filter',
      {
        connection: this.name,
        driver: this.tech,
        filter: filter.toString(),
        hint: 'The memory directory evaluates equality, presence, substring, >=, <=, &, | and !; approximate and extensible matches depend on the server.',
        fix: 'Write the filter of the test with the supported forms, or run the test against an LDAP server (LEGACY_LDAP_URL).',
      },
    );
  }

  /** Whether one of the values of the filter's attribute matches the leaf filter. */
  private _matchesLeaf(filter: LeafFilter, entry: MemoryEntry): boolean {
    const values = this._valuesOf(entry, filter.attribute) ?? [];
    return values.some((value) => filter.matches({ [filter.attribute]: value }));
  }

  /** Applies one change to the attributes of an entry. */
  private _apply(attributes: Map<string, string[]>, change: Change): void {
    const { type } = change.modification;
    const values = change.modification.values.map((v) =>
      typeof v === 'string' ? v : v.toString(),
    );
    const name = [...attributes.keys()].find((k) => k.toLowerCase() === type.toLowerCase()) ?? type;
    const current = attributes.get(name);
    if (change.operation === 'replace') {
      if (values.length === 0) {
        attributes.delete(name);
      } else {
        attributes.set(name, values);
      }
      return;
    }
    if (change.operation === 'add') {
      if (values.some((v) => current?.includes(v) === true)) {
        throw new LegacyConflictError({ connection: this.name, driver: this.tech, op: 'modify' });
      }
      attributes.set(name, [...(current ?? []), ...values]);
      return;
    }
    if (current === undefined || values.some((v) => !current.includes(v))) {
      throw new LegacyNotFoundError({ connection: this.name, driver: this.tech, op: 'modify' });
    }
    const left = values.length === 0 ? [] : current.filter((v) => !values.includes(v));
    if (left.length === 0) {
      attributes.delete(name);
    } else {
      attributes.set(name, left);
    }
  }

  /** An entry as ldapts gives it: one value as a text, several as a list. */
  private _view(
    entry: MemoryEntry,
    names: readonly string[] | undefined,
    canShowPassword: boolean,
  ): LegacyLdapEntry {
    const wanted = names?.map((n) => n.toLowerCase());
    const view: LegacyLdapEntry = { dn: entry.dn };
    for (const [name, values] of entry.attributes) {
      const lower = name.toLowerCase();
      const isWanted =
        wanted === undefined ? lower !== PASSWORD || canShowPassword : wanted.includes(lower);
      if (isWanted) {
        view[name] = values.length === 1 ? (values[0] ?? '') : [...values];
      }
    }
    return view;
  }

  /** The values of an attribute, its name compared without case; `undefined` when it has none. */
  private _valuesOf(entry: MemoryEntry | undefined, name: string): string[] | undefined {
    const lower = name.toLowerCase();
    for (const [key, values] of entry?.attributes ?? []) {
      if (key.toLowerCase() === lower) {
        return values;
      }
    }
    return undefined;
  }

  /**
   * The entry of a DN.
   * @throws {LegacyNotFoundError} when there is none.
   */
  private _entryAt(dn: string, op: string): MemoryEntry {
    const entry = this._entries.get(this._key(dn));
    if (entry === undefined) {
      throw new LegacyNotFoundError({ connection: this.name, driver: this.tech, op });
    }
    return entry;
  }

  /** A DN without case and without the spaces around `,` and `=`. */
  private _key(dn: string): string {
    return dn
      .split(/(?<!\\),/)
      .map((rdn) =>
        rdn
          .split('=')
          .map((p) => p.trim())
          .join('='),
      )
      .filter((rdn) => rdn !== '')
      .join(',')
      .toLowerCase();
  }

  /** The DN of the parent of a normalized DN; `''` for a top entry. */
  private _parentOf(key: string): string {
    const match = /(?<!\\),/.exec(key);
    return match === null ? '' : key.slice(match.index + 1);
  }

  /**
   * The base of a search, as the driver takes it.
   * @throws {DeveloperError} `leyyo.legacy.ldap.missing-base`.
   */
  private _searchBase(options: LegacyLdapSearchOptions): string {
    const base = options.base ?? this.resolved().baseDn;
    if (base === undefined) {
      throw new DeveloperError(
        'leyyo.legacy.ldap.missing-base',
        'An LDAP search needs a base: the base option or the baseDn of the connection',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'A search starts at a node of the directory; without one the driver would not know where.',
          fix: "Pass { base: 'ou=people,dc=example,dc=com' } to the search, or set baseDn (LEGACY_LDAP_BASE_DN) of the connection.",
        },
      );
    }
    return base;
  }
}
