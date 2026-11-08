import { afterEach, describe, expect, it } from 'vitest';
import { DeveloperError, Injectable } from '@leyyo/core';
import {
  InjectLegacy,
  LegacyConflictError,
  LegacyHost,
  LegacyNotFoundError,
  LegacySystemError,
  LegacyUnavailableError,
  legacies,
  type LegacyBase,
} from '@leyyo/legacy';
import { FakeLegacy, FakeLibraryError, OtherLegacy } from './fake.ts';

/** The key of a developer error, or `undefined` for anything else. */
function codeOf(call: () => unknown): string | undefined {
  try {
    call();
  } catch (e) {
    return e instanceof DeveloperError ? e.code : undefined;
  }
  return undefined;
}

/** The error a promise rejects with, or `undefined`. */
async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (e: unknown) => e,
  );
}

afterEach(() => {
  legacies.$testReset();
});

describe('[3.1] pool', () => {
  it('[3.1.1] finds an attached connection by its name, `main` without one', () => {
    const main = FakeLegacy.create().configure({}).attach();
    const files = FakeLegacy.create('files').configure({}).attach();
    expect(main.name).toBe('main');
    expect(legacies.get()).toBe(main);
    expect(legacies.get('files')).toBe(files);
    expect(legacies.find('other')).toBeUndefined();
    expect(legacies.list()).toEqual([main, files]);
  });

  it('[3.1.2] get throws for a missing name', () => {
    expect(codeOf(() => legacies.get('other'))).toBe('leyyo.legacy.not-found');
  });

  it('[3.1.3] gets a connection typed by its class, and checks the class', () => {
    const main = FakeLegacy.create().configure({}).attach();
    expect(legacies.get(FakeLegacy)).toBe(main);
    expect(codeOf(() => legacies.get(OtherLegacy))).toBe('leyyo.legacy.wrong-class');
  });

  it('[3.1.4] refuses a second connection of the same name', () => {
    FakeLegacy.create().configure({}).attach();
    expect(codeOf(() => FakeLegacy.create('main').configure({}).attach())).toBe(
      'leyyo.legacy.duplicate-name',
    );
  });
});

describe('[3.2] setup', () => {
  it('[3.2.1] a setup is attached once', () => {
    const setup = FakeLegacy.create('a').configure({});
    setup.attach();
    expect(codeOf(() => setup.attach())).toBe('leyyo.legacy.attached');
  });

  it('[3.2.2] .configure() is called once and is required', () => {
    expect(codeOf(() => FakeLegacy.create('a').configure({}).configure({}))).toBe(
      'leyyo.legacy.repeated-option',
    );
    expect(codeOf(() => FakeLegacy.create('b').attach())).toBe('leyyo.legacy.missing-options');
  });

  it('[3.2.3] a name is kebab-case', () => {
    expect(codeOf(() => FakeLegacy.create('Main').configure({}).attach())).toBe(
      'leyyo.legacy.invalid-name',
    );
  });

  it('[3.2.4] the options are read when the connection opens', async () => {
    const legacy = FakeLegacy.create().configure({ timeoutMs: 5 }).attach();
    await legacy.connect();
    expect(legacy.options).toEqual({ timeoutMs: 5 });
  });
});

describe('[3.3] host', () => {
  it('[3.3.1] opens every connection at bootstrap and closes them at shutdown', async () => {
    const one = FakeLegacy.create('one').configure({}).attach();
    const two = FakeLegacy.create('two').configure({}).attach();
    const host = new LegacyHost();
    await host.connect();
    expect([one.isConnected, two.isConnected]).toEqual([true, true]);
    const native = one.native;
    await host.close();
    expect([one.isConnected, two.isConnected]).toEqual([false, false]);
    expect(native.isClosed).toBe(true);
  });

  it('[3.3.2] a setup left without attach() and its options stops the bootstrap', async () => {
    FakeLegacy.create('lost');
    await expect(new LegacyHost().connect()).rejects.toThrow(DeveloperError);
  });

  it('[3.3.3] a connection that cannot open stops the bootstrap with a mapped error', async () => {
    const legacy = FakeLegacy.create('broken').configure({}).attach();
    legacy.failOpen = new FakeLibraryError('other', 'refused');
    const error = await errorOf(new LegacyHost().connect());
    expect(error).toBeInstanceOf(LegacySystemError);
    expect((error as LegacySystemError).params).toMatchObject({
      connection: 'broken',
      op: 'connect',
    });
  });
});

describe('[3.4] operations', () => {
  it('[3.4.1] runs on the open client; nothing before connect', async () => {
    const legacy = FakeLegacy.create().configure({}).attach();
    expect(codeOf(() => legacy.native)).toBe('leyyo.legacy.not-open');
    await expect(legacy.echo('a')).rejects.toThrow(LegacyUnavailableError);
    await legacy.connect();
    expect(await legacy.echo('a')).toBe('a');
    expect(legacy.native.calls).toEqual(['echo']);
  });

  it('[3.4.2] maps the errors of the library, the original as the cause', async () => {
    const legacy = FakeLegacy.create().configure({}).attach();
    await legacy.connect();
    const cases: [Error, unknown][] = [
      [new FakeLibraryError('missing'), LegacyNotFoundError],
      [new FakeLibraryError('exists'), LegacyConflictError],
      [new FakeLibraryError('other'), LegacySystemError],
    ];
    for (const [error, cls] of cases) {
      legacy.native.next = error;
      const mapped = await errorOf(legacy.echo('a'));
      expect(mapped).toBeInstanceOf(cls);
      expect((mapped as LegacySystemError).params).toMatchObject({
        connection: 'main',
        op: 'echo',
      });
    }
  });

  it('[3.4.3] an error of the platform stays as it is', () => {
    const legacy = FakeLegacy.create().configure({}).attach();
    const own = new LegacyUnavailableError({ connection: 'x', op: 'y' });
    expect(legacy.mapError(own)).toBe(own);
  });
});

describe('[3.5] injection', () => {
  it('[3.5.1] injects a connection of the pool, by name and by class', () => {
    @Injectable()
    class FileService {
      @InjectLegacy() accessor main!: LegacyBase;
      @InjectLegacy(FakeLegacy, 'files') accessor files!: FakeLegacy;
    }
    const main = FakeLegacy.create().configure({}).attach();
    const files = FakeLegacy.create('files').configure({}).attach();
    const service = new FileService();
    expect(service.main).toBe(main);
    expect(service.files).toBe(files);
  });
});
