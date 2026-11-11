import type { HookSet } from '@leyyo/core';
import {
  LegacyBase,
  LegacyConflictError,
  LegacyNotFoundError,
  LegacySetup,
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

/** An error of the fake library, with the kind the fake maps it by. */
export class FakeLibraryError extends Error {
  readonly kind: 'missing' | 'exists' | 'unavailable' | 'other';

  constructor(kind: 'missing' | 'exists' | 'unavailable' | 'other', message = '') {
    super(message);
    this.kind = kind;
  }
}

/** The setup of `FakeLegacy`: `.configure({})`, `.attach()`. */
export class FakeSetup extends LegacySetup<FakeLegacy, LegacyOptions> {}

/** A legacy driver over the fake client, for the tests of the base. */
export class FakeLegacy extends LegacyBase<FakeClient> {
  /** When set, `open` fails with it. */
  failOpen: Error | undefined;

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
      native.calls.push('echo');
      const next = native.next;
      native.next = undefined;
      return next === undefined ? Promise.resolve(text) : Promise.reject(next);
    });
  }

  protected open(): Promise<FakeClient> {
    if (this.failOpen !== undefined) {
      return Promise.reject(this.failOpen);
    }
    return Promise.resolve({ calls: [], isClosed: false });
  }

  protected shut(native: FakeClient): Promise<void> {
    native.isClosed = true;
    return Promise.resolve();
  }

  protected check(native: FakeClient): Promise<void> {
    native.calls.push('check');
    return Promise.resolve();
  }

  protected errorClassOf(e: unknown): LegacyErrorClass | undefined {
    if (!(e instanceof FakeLibraryError)) {
      return undefined;
    }
    return e.kind === 'missing'
      ? LegacyNotFoundError
      : e.kind === 'exists'
        ? LegacyConflictError
        : e.kind === 'unavailable'
          ? LegacyUnavailableError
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
