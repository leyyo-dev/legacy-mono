import { Readable } from 'node:stream';
import { DeveloperError, type HookSet } from '@leyyo/core';
import {
  LegacyNotFoundError,
  LegacySetup,
  type LegacyHook,
  type LegacySettings,
} from '@leyyo/legacy';
import { ImapFlow, type MessageAddressObject, type MessageEnvelopeObject } from 'imapflow';
import { LegacyImapConfig, type LegacyImapOptions } from '../config/imap.config.ts';
import {
  LegacyImap,
  type LegacyImapFetchQuery,
  type LegacyImapMailbox,
  type LegacyImapMessage,
  type LegacyImapNative,
  type LegacyImapQuery,
} from '../imap.ts';

/** The setup of `LegacyImapMemory`: `.configure({ host: 'memory', user: 'test' })`, `.attach()`. */
export class LegacyImapMemorySetup extends LegacySetup<
  LegacyImapMemory,
  LegacyImapOptions,
  LegacyImapOptions,
  LegacyImapNative
> {}

/** A message kept by `LegacyImapMemory`. */
export interface LegacyImapMemoryMessage {
  /** Its UID in its mailbox. */
  readonly uid: number;
  /** The raw message (RFC 5322 text), as it was delivered. */
  readonly source: Buffer;
  /** Its flags (`\Seen`, `\Flagged`, ...). */
  readonly flags: Set<string>;
  /** When it was delivered. */
  readonly internalDate: Date;
}

/** A mailbox kept by `LegacyImapMemory`: its messages in UID order and the next UID. */
interface MemoryMailbox {
  readonly messages: LegacyImapMemoryMessage[];
  nextUid: number;
}

/** The keys of `LegacyImapQuery` the memory understands; any other set key is refused. */
const QUERY_KEYS: ReadonlySet<string> = new Set([
  'all',
  'seen',
  'flagged',
  'answered',
  'deleted',
  'draft',
  'uid',
  'from',
  'to',
  'cc',
  'subject',
  'body',
  'text',
  'larger',
  'smaller',
]);

/** The flags of the boolean keys of a query. */
const FLAG_KEYS: Readonly<Record<string, string>> = {
  seen: '\\Seen',
  flagged: '\\Flagged',
  answered: '\\Answered',
  deleted: '\\Deleted',
  draft: '\\Draft',
};

/** The keys of `LegacyImapFetchQuery` the memory fills; `bodyStructure` is refused. */
const FETCH_KEYS: ReadonlySet<string> = new Set([
  'source',
  'envelope',
  'flags',
  'size',
  'internalDate',
  'headers',
]);

/**
 * A mailbox server in memory, for tests of code that uses `LegacyImap` without a server
 * (`prv.6.10`): `LegacyImapMemory.create('billing').configure({ host: 'memory', user: 'test' })
 * .attach()`. It is a `LegacyImap`, so `legacies.get(LegacyImap, 'billing')` and
 * `@InjectLegacy(LegacyImap, ...)` give it, and its calls run through the base like the driver's
 * (open check, metrics, connection state).
 *
 * It starts with `INBOX`; `deliver` puts a message into a mailbox (made when missing), as a mail
 * server would, and `messages` shows what a mailbox holds. Everything is kept while the object
 * lives, closing included. UIDs grow per mailbox from 1 and are never reused.
 *
 * The subset: `search` understands `all`, `seen`, `flagged`, `answered`, `deleted`, `draft`,
 * `uid` (`'1:5,7'`, `'3:*'`), `from`, `to`, `cc` and `subject` (a part of the header, any case),
 * `body` and `text` (a part of the raw message), `larger` and `smaller`; `fetch` fills `uid`,
 * `seq`, `source`, `envelope` (read from the headers: date, subject, message id, from, to, cc),
 * `flags`, `size`, `internalDate` and `headers`; `download` gives the raw message only. Any other
 * key of a search or a fetch, and a part of `download`, is a `DeveloperError`
 * (`leyyo.legacy.imap.memory-unsupported`). A missing mailbox (of `append` and `move` too) and a
 * missing message of `download` are `LegacyNotFoundError`, as the server's `NONEXISTENT`.
 *
 * It opens no socket: its `native` is an imapflow client that never connects, so code that talks
 * IMAP through it directly is not covered.
 */
export class LegacyImapMemory extends LegacyImap {
  /**
   * Opens at start by default (the leyyo `dsr.3.8` rule): it opens nothing real, so its `native`
   * reads right after the start; `eager: false` still leaves it for its first operation.
   */
  static override defaultEager = true;

  private readonly _mailboxes = new Map<string, MemoryMailbox>([
    ['INBOX', { messages: [], nextUid: 1 }],
  ]);

  /** The setup of a mailbox server in memory. */
  static override create(name?: string): LegacyImapMemorySetup {
    return new LegacyImapMemorySetup(
      name,
      (settings, n, library, hooks) => new LegacyImapMemory(n, settings, library, hooks),
      LegacyImapConfig,
    );
  }

  protected constructor(
    name: string,
    settings: LegacySettings<LegacyImapOptions, LegacyImapOptions>,
    library: LegacyImapNative | undefined,
    hooks: HookSet<LegacyHook> | undefined,
  ) {
    super(name, settings, library, hooks);
  }

  /**
   * Puts a raw message (RFC 5322 text) into a mailbox, made when missing, with its flags; gives its
   * UID. Works whether the connection is open or not: it is the mail server's side.
   * @see RFC 5322
   */
  deliver(mailbox: string, raw: string | Uint8Array, flags: readonly string[] = []): number {
    let box = this._mailboxes.get(mailbox);
    if (box === undefined) {
      box = { messages: [], nextUid: 1 };
      this._mailboxes.set(mailbox, box);
    }
    return this._add(box, Buffer.from(raw), new Set(flags), new Date());
  }

  /** The messages a mailbox holds now, in UID order; empty for a missing one. */
  messages(mailbox: string): readonly LegacyImapMemoryMessage[] {
    return [...(this._mailboxes.get(mailbox)?.messages ?? [])];
  }

  /** The mailboxes, by path; `/` is the delimiter. */
  override mailboxes(): Promise<LegacyImapMailbox[]> {
    return this.run('mailboxes', () =>
      Promise.resolve(
        [...this._mailboxes.keys()].sort().map((path) => ({
          path,
          pathAsListed: path,
          name: path.slice(path.lastIndexOf('/') + 1),
          delimiter: '/',
          parent: path.split('/').slice(0, -1),
          parentPath: path.split('/').slice(0, -1).join('/'),
          flags: new Set<string>(),
          listed: true,
          subscribed: true,
        })),
      ),
    );
  }

  /** The UIDs of the messages that match the query (the subset of the class). */
  override search(mailbox: string, query: LegacyImapQuery): Promise<number[]> {
    return this.run('search', () => {
      const box = this._box(mailbox, 'search');
      const filled = Object.entries(query).filter(([, value]) => value !== undefined);
      const unknown = filled.map(([key]) => key).filter((key) => !QUERY_KEYS.has(key));
      if (unknown.length > 0) {
        throw this._unsupported('search', unknown);
      }
      const last = box.messages.at(-1)?.uid ?? 0;
      return Promise.resolve(
        box.messages
          .filter((m) => filled.every(([key, value]) => this._matches(m, key, value, last)))
          .map((m) => m.uid),
      );
    });
  }

  /** The messages of these UIDs, with what the query asks for (the subset of the class). */
  override fetch(
    mailbox: string,
    uids: readonly number[],
    query: LegacyImapFetchQuery = { envelope: true, flags: true },
  ): Promise<LegacyImapMessage[]> {
    return this.run('fetch', () => {
      const asked = Object.entries(query)
        .filter(([, value]) => value !== undefined && value !== false)
        .map(([key]) => key);
      const unknown = asked.filter((key) => !FETCH_KEYS.has(key));
      if (unknown.length > 0) {
        throw this._unsupported('fetch', unknown);
      }
      const box = this._box(mailbox, 'fetch');
      const wanted = new Set(uids);
      return Promise.resolve(
        box.messages.flatMap((m, index) => {
          if (!wanted.has(m.uid)) {
            return [];
          }
          const message: LegacyImapMessage = { seq: index + 1, uid: m.uid };
          if (query.source === true) {
            message.source = Buffer.from(m.source);
          }
          if (query.envelope === true) {
            message.envelope = this._envelopeOf(m.source);
          }
          if (query.flags === true) {
            message.flags = new Set(m.flags);
          }
          if (query.size === true) {
            message.size = m.source.byteLength;
          }
          if (query.internalDate === true) {
            message.internalDate = m.internalDate;
          }
          if (query.headers !== undefined && query.headers !== false) {
            message.headers = Buffer.from(this._headerText(m.source));
          }
          return [message];
        }),
      );
    });
  }

  /** The raw message as a stream; a part is not covered. */
  override download(mailbox: string, uid: number, part?: string): Promise<Readable> {
    return this.run('download', () => {
      if (part !== undefined) {
        throw this._unsupported('download', ['part']);
      }
      const found = this._box(mailbox, 'download').messages.find((m) => m.uid === uid);
      if (found === undefined) {
        throw new LegacyNotFoundError({ connection: this.name, driver: this.tech, op: 'download' });
      }
      return Promise.resolve(Readable.from([Buffer.from(found.source)]));
    });
  }

  /** Adds `\Seen`. */
  override markSeen(mailbox: string, uids: readonly number[]): Promise<void> {
    return this._flag('mark-seen', mailbox, uids, true);
  }

  /** Removes `\Seen`. */
  override markUnseen(mailbox: string, uids: readonly number[]): Promise<void> {
    return this._flag('mark-unseen', mailbox, uids, false);
  }

  /** Moves the messages to `target`; gives their new UIDs, old to new. */
  override move(
    mailbox: string,
    uids: readonly number[],
    target: string,
  ): Promise<ReadonlyMap<number, number>> {
    return this.run('move', () => {
      const moved = new Map<number, number>();
      if (uids.length === 0) {
        return Promise.resolve(moved);
      }
      const from = this._box(mailbox, 'move');
      const to = this._box(target, 'move');
      const wanted = new Set(uids);
      for (const m of from.messages.filter((i) => wanted.has(i.uid))) {
        moved.set(m.uid, this._add(to, m.source, m.flags, m.internalDate));
      }
      this._drop(from, wanted);
      return Promise.resolve(moved);
    });
  }

  /** Deletes the messages for good. */
  override delete(mailbox: string, uids: readonly number[]): Promise<void> {
    return this.run('delete', () => {
      if (uids.length > 0) {
        this._drop(this._box(mailbox, 'delete'), new Set(uids));
      }
      return Promise.resolve();
    });
  }

  /** Adds a raw message to an existing mailbox; gives its UID. */
  override append(
    mailbox: string,
    raw: string | Uint8Array,
    flags: readonly string[] = [],
  ): Promise<number | undefined> {
    return this.run('append', () =>
      Promise.resolve(
        this._add(this._box(mailbox, 'append'), Buffer.from(raw), new Set(flags), new Date()),
      ),
    );
  }

  /**
   * An imapflow client that never connects: no login, no socket. Its constructor only keeps the
   * options; the credentials of the options are not checked.
   */
  protected override open(): Promise<ImapFlow> {
    const { host, user } = this.resolved();
    return Promise.resolve(new ImapFlow({ host, auth: { user, pass: '' }, logger: false }));
  }

  /** Closes the client that never connected. */
  protected override shut(native: ImapFlow): Promise<void> {
    native.close();
    return Promise.resolve();
  }

  /** Always up. */
  protected override check(): Promise<void> {
    return Promise.resolve();
  }

  /** Adds or removes `\Seen`. */
  private _flag(
    op: string,
    mailbox: string,
    uids: readonly number[],
    isSeen: boolean,
  ): Promise<void> {
    return this.run(op, () => {
      if (uids.length === 0) {
        return Promise.resolve();
      }
      const wanted = new Set(uids);
      for (const m of this._box(mailbox, op).messages) {
        if (wanted.has(m.uid)) {
          if (isSeen) {
            m.flags.add('\\Seen');
          } else {
            m.flags.delete('\\Seen');
          }
        }
      }
      return Promise.resolve();
    });
  }

  /** Adds a message to a mailbox with the next UID; gives the UID. */
  private _add(box: MemoryMailbox, source: Buffer, flags: Set<string>, internalDate: Date): number {
    const uid = box.nextUid++;
    box.messages.push({ uid, source: Buffer.from(source), flags: new Set(flags), internalDate });
    return uid;
  }

  /** Removes the messages of these UIDs from a mailbox. */
  private _drop(box: MemoryMailbox, uids: ReadonlySet<number>): void {
    const kept = box.messages.filter((m) => !uids.has(m.uid));
    box.messages.length = 0;
    box.messages.push(...kept);
  }

  /**
   * A mailbox by its path.
   * @throws {LegacyNotFoundError} when there is none.
   */
  private _box(mailbox: string, op: string): MemoryMailbox {
    const box = this._mailboxes.get(mailbox);
    if (box === undefined) {
      throw new LegacyNotFoundError({ connection: this.name, driver: this.tech, op });
    }
    return box;
  }

  /** Whether a message matches one key of a search. */
  private _matches(m: LegacyImapMemoryMessage, key: string, value: unknown, last: number): boolean {
    const flag = FLAG_KEYS[key];
    if (flag !== undefined) {
      return m.flags.has(flag) === (value === true);
    }
    switch (key) {
      case 'all':
        return true;
      case 'uid':
        return this._inSet(m.uid, String(value), last);
      case 'larger':
        return m.source.byteLength > Number(value);
      case 'smaller':
        return m.source.byteLength < Number(value);
      case 'body':
      case 'text':
        return this._has(m.source.toString('utf8'), value);
      default:
        return this._has(this._header(m.source, key) ?? '', value);
    }
  }

  /** Whether a UID is in a sequence set (`'1:5,7'`, `'3:*'`, `'*'`). */
  private _inSet(uid: number, set: string, last: number): boolean {
    return set.split(',').some((range) => {
      const [start = '', end = start] = range.split(':');
      const low = start === '*' ? last : Number(start);
      const high = end === '*' ? last : Number(end);
      return uid >= Math.min(low, high) && uid <= Math.max(low, high);
    });
  }

  /** Whether a text holds a part, any case. */
  private _has(text: string, part: unknown): boolean {
    return text.toLowerCase().includes(String(part).toLowerCase());
  }

  /** The header part of a raw message, up to the first empty line. */
  private _headerText(source: Buffer): string {
    const text = source.toString('utf8');
    const end = text.search(/\r?\n\r?\n/);
    return end < 0 ? text : text.slice(0, end);
  }

  /** The unfolded value of a header (`subject`, `from`), the first of its name. */
  private _header(source: Buffer, name: string): string | undefined {
    const unfolded = this._headerText(source).replace(/\r?\n[ \t]+/g, ' ');
    const prefix = `${name.toLowerCase()}:`;
    const line = unfolded.split(/\r?\n/).find((l) => l.toLowerCase().startsWith(prefix));
    return line?.slice(prefix.length).trim();
  }

  /** The addresses of a header: `Name <a@b.c>` or `a@b.c`, separated by commas. */
  private _addressesOf(value: string | undefined): MessageAddressObject[] | undefined {
    if (value === undefined || value === '') {
      return undefined;
    }
    return value.split(',').map((part) => {
      const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(part);
      return match === null
        ? { name: '', address: part.trim() }
        : { name: match[1] ?? '', address: match[2] ?? '' };
    });
  }

  /** The envelope read from the headers of a raw message. */
  private _envelopeOf(source: Buffer): MessageEnvelopeObject {
    const date = this._header(source, 'date');
    const parsed = date === undefined ? Number.NaN : Date.parse(date);
    const envelope: MessageEnvelopeObject = {};
    const subject = this._header(source, 'subject');
    const messageId = this._header(source, 'message-id');
    const from = this._addressesOf(this._header(source, 'from'));
    const to = this._addressesOf(this._header(source, 'to'));
    const cc = this._addressesOf(this._header(source, 'cc'));
    if (!Number.isNaN(parsed)) {
      envelope.date = new Date(parsed);
    }
    if (subject !== undefined) {
      envelope.subject = subject;
    }
    if (messageId !== undefined) {
      envelope.messageId = messageId;
    }
    if (from !== undefined) {
      envelope.from = from;
    }
    if (to !== undefined) {
      envelope.to = to;
    }
    if (cc !== undefined) {
      envelope.cc = cc;
    }
    return envelope;
  }

  /** The error of a key the memory does not cover. */
  private _unsupported(op: string, keys: readonly string[]): DeveloperError {
    return new DeveloperError(
      'leyyo.legacy.imap.memory-unsupported',
      `The IMAP memory does not cover ${keys.join(', ')} of ${op}`,
      {
        connection: this.name,
        driver: this.tech,
        op,
        keys,
        hint: 'LegacyImapMemory covers a subset of IMAP; its JSDoc lists what search, fetch and download understand.',
        fix: 'Test this call against an IMAP server (LEGACY_IMAP_* with ly-greenmail), or keep to the keys the memory covers.',
      },
    );
  }
}
