import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Injectable, Logger, timeLimits } from '@leyyo/core';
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

describe('pool', () => {
  test('[legacy-t15] gets a connection typed by its class, and checks the class', () => {
    const main = FakeLegacy.create().configure({}).attach();
    assert.equal(legacies.get(FakeLegacy), main);
    assert.equal(
      testTool.codeOf(() => legacies.get(OtherLegacy)),
      'leyyo.legacy.wrong-class',
    );
  });
});

describe('setup', () => {
  test('[legacy-t16] .configure() is called once and is required', () => {
    assert.equal(
      testTool.codeOf(() => FakeLegacy.create('a').configure({}).configure({})),
      'leyyo.core.setup.repeated-option',
    );
    assert.equal(
      testTool.codeOf(() => FakeLegacy.create('b').attach()),
      'leyyo.legacy.missing-options',
    );
  });

  test('[legacy-t17] the options are read when the connection opens', async () => {
    const legacy = FakeLegacy.create().configure({ timeoutMs: 5 }).attach();
    await legacy.connect();
    testMatch.same(legacy.options, { timeoutMs: 5 });
  });
});

describe('host', () => {
  test('[legacy-t18] a connection that cannot open stops the bootstrap with a mapped error', async () => {
    const legacy = FakeLegacy.create('broken').configure({ eager: true }).attach();
    legacy.failOpen = fakeLibraryError('other', 'refused');
    const error = await testTool.rejectionOf(new LegacyHost().connect());
    assert.ok(error instanceof LegacySystemError);
    testMatch.like(error.params, {
      connection: 'broken',
      driver: 'fake',
      op: 'connect',
    });
  });

  test('[legacy-t19] a connection that fails to close is logged as a warning; the others still close', async () => {
    const warned: unknown[][] = [];
    // `warn` is a getter of every logger; it answers a recorder for the test.
    const loggers = Logger.prototype as unknown as Record<'warn', unknown>;
    const spy = vi.spyOn(loggers, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
      warned.push(args);
    });
    try {
      const broken = FakeLegacy.create('broken').configure({}).attach();
      const other = FakeLegacy.create('other').configure({}).attach();
      await broken.connect();
      await other.connect();
      const client = other.native;
      const failure = fakeLibraryError('other', 'cannot close');
      broken.failShut = failure;
      await new LegacyHost().close();
      assert.equal(client.isClosed, true);
      assert.equal(other.isConnected, false);
      const logged = warned.filter((i) => i[0] === 'A legacy connection failed to close');
      assert.equal(logged.length, 1);
      assert.ok(logged[0]?.[1] instanceof LegacySystemError);
      testMatch.same(logged[0][2], { connection: 'broken' });
    } finally {
      spy.mockRestore();
    }
  });
});

describe('operations', () => {
  test('[legacy-t20] runs on the open client; nothing before connect', async () => {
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

  test('[legacy-t21] maps the errors of the library, the original as the cause', async () => {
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
        driver: 'fake',
        op: 'echo',
      });
    }
  });

  test('[legacy-t22] an error of the platform stays as it is', () => {
    const legacy = FakeLegacy.create().configure({}).attach();
    const own = new LegacyUnavailableError({ connection: 'x', op: 'y' });
    assert.equal(legacy.mapError(own), own);
  });

  test('[legacy-t23] a second connect while one runs waits for it; the driver opens one client', async () => {
    const legacy = FakeLegacy.create().configure({}).attach();
    let open: () => void = () => undefined;
    legacy.openGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const first = legacy.connect();
    const second = legacy.connect();
    open();
    await Promise.all([first, second]);
    assert.equal(legacy.openedClients.length, 1);
    assert.equal(legacy.native, legacy.openedClients[0]);
    await legacy.close();
  });

  test('[legacy-t24] a close during a connect closes the client that connect opened', async () => {
    const legacy = FakeLegacy.create().configure({}).attach();
    let open: () => void = () => undefined;
    legacy.openGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const connecting = legacy.connect();
    const closing = legacy.close();
    open();
    await connecting;
    await closing;
    assert.equal(legacy.openedClients.length, 1);
    assert.equal(legacy.openedClients[0]?.isClosed, true);
    assert.equal(legacy.isConnected, false);
  });

  test('[legacy-t251] the abort of a shared first open ends the hanging open, so the next one connects', async () => {
    const legacy = FakeLegacy.create('aborted').configure({}).attach();
    const gate = Promise.withResolvers<undefined>();
    legacy.openGate = gate.promise;
    const controller = new AbortController();
    const opening = legacy.connect(controller.signal).catch((e: unknown) => e);
    controller.abort();
    assert.equal(await timeLimits.outlasts(opening, 500), false);
    assert.ok((await opening) instanceof LegacyUnavailableError);
    // Already aborted: nothing opens.
    await assert.rejects(legacy.connect(controller.signal), LegacyUnavailableError);
    assert.equal(legacy.openedClients.length, 0);
    legacy.openGate = undefined;
    await legacy.connect();
    assert.equal(legacy.native, legacy.openedClients[0]);
    // The client of the hanging open arrives late: it is closed, the live one stays.
    gate.resolve(undefined);
    await vi.waitFor(() => {
      assert.equal(legacy.openedClients.length, 2);
      assert.equal(legacy.openedClients[1]?.isClosed, true);
    });
    assert.equal(legacy.openedClients[0]?.isClosed, false);
    await legacy.close();
    // The host hands the signal of `connections` on.
    const hosted = FakeLegacy.create('hosted').configure({ eager: true }).attach();
    const connect = vi.spyOn(hosted, 'connect');
    const host = new LegacyHost();
    await host.connect();
    assert.ok(connect.mock.calls[0]?.[0] instanceof AbortSignal);
    await host.close();
  });
});

describe('injection', () => {
  test('[legacy-t25] injects a connection of the pool, by name and by class', () => {
    @Injectable()
    class FileService {
      @InjectLegacy()
      accessor main!: LegacyBase;
      @InjectLegacy(FakeLegacy, 'files')
      accessor files!: FakeLegacy;
    }
    const main = FakeLegacy.create().configure({}).attach();
    const files = FakeLegacy.create('files').configure({}).attach();
    const service = new FileService();
    assert.equal(service.main, main);
    assert.equal(service.files, files);
  });
});
