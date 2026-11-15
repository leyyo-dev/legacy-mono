import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Injectable } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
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
  test('[3.1.3] gets a connection typed by its class, and checks the class', () => {
    const main = FakeLegacy.create().configure({}).attach();
    assert.equal(legacies.get(FakeLegacy), main);
    assert.equal(
      testTool.codeOf(() => legacies.get(OtherLegacy)),
      'leyyo.legacy.wrong-class',
    );
  });
});

describe('[3.2] setup', () => {
  test('[3.2.2] .configure() is called once and is required', () => {
    assert.equal(
      testTool.codeOf(() => FakeLegacy.create('a').configure({}).configure({})),
      'leyyo.legacy.repeated-option',
    );
    assert.equal(
      testTool.codeOf(() => FakeLegacy.create('b').attach()),
      'leyyo.legacy.missing-options',
    );
  });

  test('[3.2.4] the options are read when the connection opens', async () => {
    const legacy = FakeLegacy.create().configure({ timeoutMs: 5 }).attach();
    await legacy.connect();
    testMatch.same(legacy.options, { timeoutMs: 5 });
  });
});

describe('[3.3] host', () => {
  test('[3.3.3] a connection that cannot open stops the bootstrap with a mapped error', async () => {
    const legacy = FakeLegacy.create('broken').configure({}).attach();
    legacy.failOpen = fakeLibraryError('other', 'refused');
    const error = await testTool.rejectionOf(new LegacyHost().connect());
    assert.ok(error instanceof LegacySystemError);
    testMatch.like(error.params, {
      connection: 'broken',
      op: 'connect',
    });
  });
});

describe('[3.4] operations', () => {
  test('[3.4.1] runs on the open client; nothing before connect', async () => {
    const legacy = FakeLegacy.create().configure({}).attach();
    assert.equal(
      testTool.codeOf(() => legacy.native),
      'leyyo.legacy.not-open',
    );
    await assert.rejects(legacy.echo('a'), LegacyUnavailableError);
    await legacy.connect();
    assert.equal(await legacy.echo('a'), 'a');
    testMatch.same(legacy.native.calls, ['echo']);
  });

  test('[3.4.2] maps the errors of the library, the original as the cause', async () => {
    const legacy = FakeLegacy.create().configure({}).attach();
    await legacy.connect();
    const cases: [Error, abstract new (...args: never[]) => object][] = [
      [fakeLibraryError('missing'), LegacyNotFoundError],
      [fakeLibraryError('exists'), LegacyConflictError],
      [fakeLibraryError('other'), LegacySystemError],
    ];
    for (const [error, cls] of cases) {
      legacy.native.next = error;
      const mapped = await testTool.rejectionOf(legacy.echo('a'));
      assert.ok(mapped instanceof cls);
      testMatch.like((mapped as LegacySystemError).params, {
        connection: 'main',
        op: 'echo',
      });
    }
  });

  test('[3.4.3] an error of the platform stays as it is', () => {
    const legacy = FakeLegacy.create().configure({}).attach();
    const own = new LegacyUnavailableError({ connection: 'x', op: 'y' });
    assert.equal(legacy.mapError(own), own);
  });
});

describe('[3.5] injection', () => {
  test('[3.5.1] injects a connection of the pool, by name and by class', () => {
    @Injectable()
    class FileService {
      @InjectLegacy() accessor main!: LegacyBase;
      @InjectLegacy(FakeLegacy, 'files') accessor files!: FakeLegacy;
    }
    const main = FakeLegacy.create().configure({}).attach();
    const files = FakeLegacy.create('files').configure({}).attach();
    const service = new FileService();
    assert.equal(service.main, main);
    assert.equal(service.files, files);
  });
});
