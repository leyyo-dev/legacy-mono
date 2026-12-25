import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  legacies,
  LegacyAuthenticationError,
  LegacyRequestError,
  LegacySystemError,
  LegacyUnavailableError,
} from '@leyyo/legacy';
import { LegacySoap } from '@leyyo/legacy-soap';
import { LegacySoapMemory } from '@leyyo/legacy-soap/testing';

afterEach(() => {
  legacies.$testReset();
});

describe('SOAP in memory', () => {
  test('[legacy-t145] is a LegacySoap of the pool; answers the operations a test gave and keeps the calls', async () => {
    const memory = LegacySoapMemory.create('kps').configure({ wsdlUrl: 'memory' }).attach();
    memory.answer('Add', (args) => {
      const { a, b } = args as { a: number; b: number };
      return { sum: a + b };
    });
    const soap = legacies.get(LegacySoap, 'kps');
    assert.equal(soap, memory);
    await assert.rejects(soap.call('Add', { a: 1, b: 2 }), LegacyUnavailableError);
    assert.throws(() => soap.operations(), LegacyUnavailableError);
    await soap.connect();
    await soap.ping();
    testMatch.same(await soap.call('Add', { a: 1, b: 2 }, { headers: { 'X-Trace': '1' } }), {
      result: { sum: 3 },
    });
    testMatch.same(
      soap.operations().map((o) => [o.service, o.port, o.operation]),
      [['memory', 'memory', 'Add']],
    );
    testMatch.same(memory.calls, [
      { operation: 'Add', args: { a: 1, b: 2 }, options: { headers: { 'X-Trace': '1' } } },
    ]);
    assert.equal(
      await testTool.rejectionCodeOf(soap.call('Missing', {})),
      'leyyo.legacy.soap.unknown-operation',
    );
  });

  test('[legacy-t146] Faults and errors of a handler are mapped as the driver maps them', async () => {
    const memory = LegacySoapMemory.create().configure({ wsdlUrl: 'memory' }).attach();
    memory
      .fault('Bad', { code: 'soap:Client', text: 'Invalid TCKN' })
      .fault('Down', { code: 'soap:Server' })
      .fault('Denied', { code: 'wsse:FailedAuthentication' })
      .answer('Broken', () => Promise.reject(new TypeError('boom')));
    await memory.connect();
    const bad = await testTool.rejectionOf(memory.call('Bad', {}));
    assert.ok(bad instanceof LegacyRequestError);
    testMatch.like(bad.params, {
      faultCode: 'soap:Client',
      op: 'call',
    });
    testMatch.like(bad.sensitive, { faultString: 'Invalid TCKN' });
    await assert.rejects(memory.call('Down', {}), LegacySystemError);
    await assert.rejects(memory.call('Denied', {}), LegacyAuthenticationError);
    await assert.rejects(memory.call('Broken', {}), LegacySystemError);
  });
});
