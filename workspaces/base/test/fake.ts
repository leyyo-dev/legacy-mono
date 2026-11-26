import type { HookSet } from '@leyyo/core';
import {
  LegacyAuthenticationError,
  LegacyBase,
  LegacyConflictError,
  LegacyNotFoundError,
  LegacySetup,
  LegacyTimeoutError,
  LegacyUnavailableError,
  type LegacyErrorClass,
  type LegacyOptions,
  type LegacySettings,
  type LegacyHook,
} from '@leyyo/legacy';

/** A fake native client: what was called, and what the next call throws. */
export interface FakeClient {
  readonly calls: string[];
  next?: Error | undefined;
  isClosed: boolean;
}

/** The kinds of the fake library's errors. */
type FakeKind = 'missing' | 'exists' | 'unavailable' | 'auth' | 'timeout' | 'other';

/** An error of the fake library, with the kind the fake maps it by. */
export type FakeLibraryError = Error & { readonly fakeKind: FakeKind };

/** A new error of the fake library (tests may create native errors, never extend them). */
export function fakeLibraryError(kind: FakeKind, message = ''): FakeLibraryError {
  return Object.assign(new Error(message), { fakeKind: kind });
}

/** Whether `e` is an error of the fake library. */
function isFakeLibraryError(e: unknown): e is FakeLibraryError {
  return e instanceof Error && 'fakeKind' in e;
}

/** The setup of `FakeLegacy`: `.configure({})`, `.attach()`. */
export class FakeSetup extends LegacySetup<FakeLegacy, LegacyOptions> {}

/** A legacy driver over the fake client, for the tests of the base. */
export class FakeLegacy extends LegacyBase<FakeClient> {
  /** When set, `open` fails with it. */
  failOpen: Error | undefined;
  /** When set, the open client's system does not answer, as after a network cut or a restart. */
  isDropped = false;

  static create(name?: string): FakeSetup {
    return new FakeSetup(
      name,
      (settings, n, _library, hooks) => new FakeLegacy(n, settings, hooks),
      undefined,
    );
  }

  protected constructor(
    name: string,
    settings: LegacySettings<LegacyOptions, LegacyOptions>,
    hooks: HookSet<LegacyHook> | undefined,
  ) {
    super('fake', name, settings, undefined, hooks);
  }

  /** The options, as the driver reads them when it opens. */
  get options(): LegacyOptions {
    return this.resolved();
  }

  /** An operation of the driver: answers its text, or throws what the client holds. */
  echo(text: string): Promise<string> {
    return this.run('echo', (native) => {
      if (this.isDropped) {
        return Promise.reject(fakeLibraryError('unavailable', 'dropped'));
      }
      native.calls.push('echo');
      const next = native.next;
      native.next = undefined;
      return next === undefined ? Promise.resolve(text) : Promise.reject(next);
    });
  }

  /** When set, `open` waits for it before it gives its client. */
  openGate: Promise<void> | undefined;
  /** Every client `open` gave, in order. */
  readonly openedClients: FakeClient[] = [];

  protected async open(): Promise<FakeClient> {
    if (this.failOpen !== undefined) {
      throw this.failOpen;
    }
    await this.openGate;
    const client: FakeClient = { calls: [], isClosed: false };
    this.openedClients.push(client);
    return client;
  }

  /** When set, `shut` fails with it. */
  failShut: Error | undefined;

  protected shut(native: FakeClient): Promise<void> {
    if (this.failShut !== undefined) {
      return Promise.reject(this.failShut);
    }
    native.isClosed = true;
    return Promise.resolve();
  }

  protected check(native: FakeClient): Promise<void> {
    if (this.isDropped) {
      return Promise.reject(fakeLibraryError('unavailable', 'dropped'));
    }
    native.calls.push('check');
    return Promise.resolve();
  }

  protected errorClassOf(e: unknown): LegacyErrorClass | undefined {
    if (!isFakeLibraryError(e)) {
      return undefined;
    }
    return e.fakeKind === 'missing'
      ? LegacyNotFoundError
      : e.fakeKind === 'exists'
        ? LegacyConflictError
        : e.fakeKind === 'unavailable'
          ? LegacyUnavailableError
          : e.fakeKind === 'auth'
            ? LegacyAuthenticationError
            : e.fakeKind === 'timeout'
              ? LegacyTimeoutError
              : undefined;
  }
}

/** Another driver class, for the class checks of the pool. */
export class OtherLegacy extends FakeLegacy {
  static override create(name?: string): FakeSetup {
    return new FakeSetup(
      name,
      (settings, n, _library, hooks) => new OtherLegacy(n, settings, hooks),
      undefined,
    );
  }
}
