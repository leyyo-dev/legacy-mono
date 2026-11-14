import { afterEach, describe, expect, it } from 'vitest';
import { Injectable } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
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
import { FakeLegacy, fakeLibraryError, OtherLegacy } from './fake.ts';

afterEach(() => {
  legacies.$testReset();
});

describe('[3.1] pool', () => {
  it('[3.1.3] gets a connection typed by its class, and checks the class', () => {
    const main = FakeLegacy.create().configure({}).attach();
    expect(legacies.get(FakeLegacy)).toBe(main);
    expect(testTool.codeOf(() => legacies.get(OtherLegacy))).toBe('leyyo.legacy.wrong-class');
  });
});

describe('[3.2] setup', () => {
  it('[3.2.2] .configure() is called once and is required', () => {
    expect(testTool.codeOf(() => FakeLegacy.create('a').configure({}).configure({}))).toBe(
      'leyyo.legacy.repeated-option',
    );
    expect(testTool.codeOf(() => FakeLegacy.create('b').attach())).toBe(
      'leyyo.legacy.missing-options',
    );
  });

  it('[3.2.4] the options are read when the connection opens', async () => {
    const legacy = FakeLegacy.create().configure({ timeoutMs: 5 }).attach();
    await legacy.connect();
    expect(legacy.options).toEqual({ timeoutMs: 5 });
  });
});

describe('[3.3] host', () => {
  it('[3.3.3] a connection that cannot open stops the bootstrap with a mapped error', async () => {
    const legacy = FakeLegacy.create('broken').configure({}).attach();
    legacy.failOpen = fakeLibraryError('other', 'refused');
    const error = await testTool.rejectionOf(new LegacyHost().connect());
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
    expect(testTool.codeOf(() => legacy.native)).toBe('leyyo.legacy.not-open');
    await expect(legacy.echo('a')).rejects.toThrow(LegacyUnavailableError);
    await legacy.connect();
    expect(await legacy.echo('a')).toBe('a');
    expect(legacy.native.calls).toEqual(['echo']);
  });

  it('[3.4.2] maps the errors of the library, the original as the cause', async () => {
    const legacy = FakeLegacy.create().configure({}).attach();
    await legacy.connect();
    const cases: [Error, unknown][] = [
      [fakeLibraryError('missing'), LegacyNotFoundError],
      [fakeLibraryError('exists'), LegacyConflictError],
      [fakeLibraryError('other'), LegacySystemError],
    ];
    for (const [error, cls] of cases) {
      legacy.native.next = error;
      const mapped = await testTool.rejectionOf(legacy.echo('a'));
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
