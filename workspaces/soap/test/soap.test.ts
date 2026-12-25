import { Agent } from 'node:https';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  ConfigLoadError,
  DeveloperError,
  envSource,
  testResets,
  transportPolicy,
} from '@leyyo/core';
import type { BaseError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  LegacyAuthenticationError,
  LegacyNotFoundError,
  LegacyQuotaError,
  LegacyRequestError,
  LegacySystemError,
  LegacyTimeoutError,
  LegacyUnavailableError,
  legacies,
  legacyMetrics,
} from '@leyyo/legacy';
import { LEGACY_SOAP_CONFIG, LegacySoap } from '@leyyo/legacy-soap';
import { StalledProxy } from '../../base/test/stalled-proxy.ts';
import { EchoServer, PASSWORD, USER, WSDL_FILE } from './echo-server.ts';

const BROKEN_WSDL = new URL('fixtures/broken.wsdl', import.meta.url).pathname;

/** An error of the soap library carrying a SOAP Fault and the HTTP status of the answer. */
function faultError(fault: Record<string, unknown>, status = 500): Error {
  return Object.assign(new Error('fault'), {
    root: { Envelope: { Body: { Fault: fault } } },
    response: { status },
  });
}

/** The text of an answer of `Echo`. */
interface EchoResult {
  readonly text: string;
}

afterEach(async () => {
  for (const connection of legacies.list()) {
    await connection.close();
  }
  legacies.$testReset();
});

describe('without a server', () => {
  test('[legacy-t147] basic and ws-security without a user stop connect', async () => {
    for (const security of ['basic', 'ws-security'] as const) {
      const db = LegacySoap.create(security).configure({ wsdlUrl: WSDL_FILE, security }).attach();
      const error = await testTool.rejectionOf(db.connect());
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.legacy.soap.missing-user');
      assert.equal(db.isConnected, false);
    }
  });

  test('[legacy-t274] basic and ws-security without a password stop connect; an empty one given on purpose goes out', async () => {
    for (const security of ['basic', 'ws-security'] as const) {
      const options = { wsdlUrl: WSDL_FILE, security, user: USER };
      const db = LegacySoap.create(security).configure(options).attach();
      const error = await testTool.rejectionOf(db.connect());
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.legacy.soap.missing-password');
      assert.equal(db.isConnected, false);
      const empty = LegacySoap.create(`${security}-empty`)
        .configure({ ...options, password: '' })
        .attach();
      await empty.connect();
      assert.equal(empty.isConnected, true);
    }
  });

  test('[legacy-t148] a missing WSDL file is not found, one that does not parse a system error', async () => {
    const missing = LegacySoap.create('missing')
      .configure({ wsdlUrl: '/nowhere/service.wsdl' })
      .attach();
    await assert.rejects(missing.connect(), LegacyNotFoundError);
    const broken = LegacySoap.create('broken').configure({ wsdlUrl: BROKEN_WSDL }).attach();
    const error = await testTool.rejectionOf(broken.connect());
    assert.ok(error instanceof LegacySystemError);
    testMatch.like(error.params, { connection: 'broken', op: 'connect' });
  });

  test('[legacy-t149] maps faults by their code, then HTTP statuses, then network errors', () => {
    const db = LegacySoap.create().configure({ wsdlUrl: WSDL_FILE }).attach();
    const cases: [Error, abstract new (...args: never[]) => object][] = [
      [faultError({ faultcode: 'soap:Client', faultstring: 'bad' }), LegacyRequestError],
      [faultError({ faultcode: { $value: 'soap:Client.Input' } }), LegacyRequestError],
      [faultError({ faultcode: 'soap:Server', faultstring: 'down' }), LegacySystemError],
      [faultError({ faultcode: 'soap:VersionMismatch' }), LegacyRequestError],
      [faultError({ Code: { Value: 'env:Sender' }, Reason: { Text: 'bad' } }), LegacyRequestError],
      [faultError({ Code: { Value: 'env:Receiver' }, Reason: { Text: 'x' } }), LegacySystemError],
      [faultError({ faultcode: 'wsse:InvalidSecurityToken' }), LegacyAuthenticationError],
      [
        faultError({ Code: { Value: 'env:Sender', Subcode: { Value: 'AuthenticationFailure' } } }),
        LegacyAuthenticationError,
      ],
      [faultError({ faultcode: 'soap:Server' }, 401), LegacyAuthenticationError],
      [Object.assign(new Error('x'), { response: { status: 403 } }), LegacyAuthenticationError],
      [Object.assign(new Error('x'), { response: { status: 404 } }), LegacyNotFoundError],
      [Object.assign(new Error('x'), { response: { status: 429 } }), LegacyQuotaError],
      [Object.assign(new Error('x'), { response: { status: 502 } }), LegacyUnavailableError],
      [Object.assign(new Error('x'), { response: { status: 503 } }), LegacyUnavailableError],
      [Object.assign(new Error('x'), { response: { status: 504 } }), LegacyTimeoutError],
      [Object.assign(new Error('x'), { response: { status: 500 } }), LegacySystemError],
      [Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), LegacyUnavailableError],
      [Object.assign(new Error('x'), { code: 'ECONNABORTED' }), LegacyTimeoutError],
      [Object.assign(new Error('x'), { code: 'ETIMEDOUT' }), LegacyUnavailableError],
      [new Error('Cannot parse response'), LegacySystemError],
    ];
    for (const [error, cls] of cases) {
      assert.ok(db.mapError(error, 'call') instanceof cls, JSON.stringify(error));
    }
    const mapped = db.mapError(
      faultError({
        Code: { Value: 'env:Sender', Subcode: { Value: 'm:Amount' } },
        Reason: { Text: 'Too big' },
      }),
      'call',
    );
    testMatch.like(mapped.params, {
      connection: 'main',
      op: 'call',
      faultCode: 'env:Sender',
      faultSubcode: 'm:Amount',
      status: 500,
    });
    testMatch.like(mapped.sensitive, { faultString: 'Too big' });
  });

  test('[legacy-t237] the params of a mapped error never carry the body of the answer', () => {
    const db = LegacySoap.create().configure({ wsdlUrl: WSDL_FILE }).attach();
    const body =
      '<soap:Envelope><soap:Body><soap:Fault><detail>account 4711 secret-detail</detail>' +
      '</soap:Fault></soap:Body></soap:Envelope>';
    const fault = Object.assign(faultError({ faultcode: 'soap:Server', faultstring: 'down' }), {
      body,
      response: { status: 500, data: body },
    });
    const plain = Object.assign(new Error('x'), { body, response: { status: 503, data: body } });
    for (const error of [fault, plain]) {
      const mapped = db.mapError(error, 'call');
      assert.ok(!JSON.stringify(mapped.params).includes('secret-detail'));
    }
    const mapped = db.mapError(fault, 'call');
    testMatch.like(mapped.params, { faultCode: 'soap:Server', status: 500 });
    testMatch.like(mapped.sensitive, { faultString: 'down' });
  });

  test('[legacy-t236] the metrics label every call op="call", never with the operation name', async () => {
    config.load({ sources: [testTool.source()] });
    const infra = testTool.infra();
    const wsdl = readFileSync(WSDL_FILE, 'utf8');
    const request = (options: Record<string, unknown>): Promise<unknown> =>
      Promise.resolve({
        status: 200,
        headers: {},
        config: options,
        data:
          options['method'] === 'GET'
            ? wsdl
            : '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>' +
              '<EchoResponse xmlns="http://leyyo.test/echo"><text>hi</text></EchoResponse>' +
              '</soap:Body></soap:Envelope>',
      });
    try {
      const db = LegacySoap.create('measured')
        .configure({ wsdlUrl: 'https://soap.example/echo?wsdl' })
        .native({ request: request as never })
        .attach();
      await db.connect();
      await db.call('Echo', { text: 'hi' });
      const ops = [...infra.metrics.values()].flatMap((m) =>
        m.calls.map((c) => String(c.labels['op'])),
      );
      assert.ok(ops.includes('call'));
      assert.ok(!ops.some((op) => op.includes('Echo')));
      await db.close();
    } finally {
      legacyMetrics.$testReset();
      config.$testReset();
      await testResets.$testRun();
    }
  });

  test('[legacy-t150] operations before connect is unavailable', () => {
    const db = LegacySoap.create().configure({ wsdlUrl: WSDL_FILE }).attach();
    assert.throws(() => db.operations(), LegacyUnavailableError);
  });

  test('[legacy-t151] the agent, headers and timeouts reach the WSDL download and the calls alike', async () => {
    const wsdl = readFileSync(WSDL_FILE, 'utf8');
    const sent: Record<string, unknown>[] = [];
    const request = (options: Record<string, unknown>): Promise<unknown> => {
      sent.push(options);
      const data =
        options['method'] === 'GET'
          ? wsdl
          : '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>' +
            '<EchoResponse xmlns="http://leyyo.test/echo"><text>hi</text></EchoResponse>' +
            '</soap:Body></soap:Envelope>';
      return Promise.resolve({ status: 200, headers: {}, data, config: options });
    };
    const db = LegacySoap.create()
      .configure({
        wsdlUrl: 'https://soap.example/echo?wsdl',
        endpoint: 'https://soap.example/echo',
        headers: { 'Api-Key': 'k1' },
        connectTimeoutMs: 1500,
        timeoutMs: 2500,
      })
      .native({ request: request as never, tls: { key: 'KEY', cert: 'CERT', passphrase: 'p' } })
      .attach();
    await db.connect();
    const answer = await db.call<EchoResult>('Echo', { text: 'hi' });
    assert.equal(answer.result.text, 'hi');
    testMatch.same(
      sent.map((o) => o['method']),
      ['GET', 'POST'],
    );
    const [download, call] = sent as [Record<string, unknown>, Record<string, unknown>];
    assert.ok(download['httpsAgent'] instanceof Agent);
    assert.equal(call['httpsAgent'], download['httpsAgent']);
    testMatch.like(download['httpsAgent'].options, { key: 'KEY', cert: 'CERT' });
    assert.equal(download['timeout'], 1500);
    assert.equal(call['timeout'], 2500);
    testMatch.like(download['headers'], { 'Api-Key': 'k1' });
    testMatch.like(call['headers'], { 'Api-Key': 'k1' });
  });

  test('[legacy-t152] an httpsAgent of .native(...) is used without its tls, and tls wins over it', async () => {
    const wsdl = readFileSync(WSDL_FILE, 'utf8');
    const agents: unknown[] = [];
    const request = (options: Record<string, unknown>): Promise<unknown> => {
      agents.push(options['httpsAgent']);
      return Promise.resolve({ status: 200, headers: {}, data: wsdl, config: options });
    };
    const agent = new Agent();
    const db = LegacySoap.create()
      .configure({ wsdlUrl: 'https://soap.example/echo?wsdl' })
      .native({ request: request as never, httpsAgent: agent })
      .attach();
    await db.connect();
    testMatch.same(agents, [agent]);
    const both = LegacySoap.create('both')
      .configure({ wsdlUrl: 'https://soap.example/echo?wsdl' })
      .native({ request: request as never, httpsAgent: agent, tls: { cert: 'CERT' } })
      .attach();
    await both.connect();
    assert.ok(agents[1] instanceof Agent);
    assert.notEqual(agents[1], agent);
    agent.destroy();
  });

  test('[legacy-t153] credentials and headers go only to the origins of the WSDL and the service', async () => {
    const schema =
      '<xsd:schema xmlns:xsd="http://www.w3.org/2001/XMLSchema" targetNamespace="http://leyyo.test/extra">' +
      '<xsd:element name="Extra" type="xsd:string"/></xsd:schema>';
    const wsdl = readFileSync(WSDL_FILE, 'utf8').replace(
      '<xsd:complexType name="Text">',
      '<xsd:import namespace="http://leyyo.test/extra" schemaLocation="http://schemas.other.example/extra.xsd"/>' +
        '<xsd:complexType name="Text">',
    );
    const sent: Record<string, unknown>[] = [];
    const request = (options: Record<string, unknown>): Promise<unknown> => {
      sent.push(options);
      const url = String(options['url']);
      const data = url.endsWith('.xsd')
        ? schema
        : options['method'] === 'GET'
          ? wsdl
          : '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>' +
            '<EchoResponse xmlns="http://leyyo.test/echo"><text>hi</text></EchoResponse>' +
            '</soap:Body></soap:Envelope>';
      return Promise.resolve({ status: 200, headers: {}, data, config: options });
    };
    const headersOf = (part: string): Record<string, unknown> =>
      (sent.find((o) => String(o['url']).includes(part))?.['headers'] ?? {}) as Record<
        string,
        unknown
      >;
    const db = LegacySoap.create('origins')
      .configure({
        wsdlUrl: 'https://soap.example/echo?wsdl',
        endpoint: 'https://api.example/echo',
        headers: { 'Api-Key': 'k1' },
        security: 'basic',
        user: USER,
        password: PASSWORD,
      })
      .native({ request: request as never })
      .attach();
    await db.connect();
    await db.call('Echo', { text: 'hi' });
    testMatch.like(headersOf('soap.example/echo'), { 'Api-Key': 'k1' });
    assert.match(String(headersOf('soap.example/echo')['Authorization']), /^Basic /);
    assert.ok(sent.map((o) => String(o['url'])).includes('http://schemas.other.example/extra.xsd'));
    assert.ok(!('Api-Key' in headersOf('extra.xsd')));
    assert.ok(!('Authorization' in headersOf('extra.xsd')));
    testMatch.like(headersOf('api.example/echo'), { 'Api-Key': 'k1' });
    assert.match(String(headersOf('api.example/echo')['Authorization']), /^Basic /);
    // A plain http service after an https WSDL never gets them.
    sent.length = 0;
    const plain = LegacySoap.create('plain')
      .configure({
        wsdlUrl: 'https://soap.example/echo?wsdl',
        endpoint: 'http://soap.example/echo',
        // The transport policy refuses plain http off loopback without an exception.
        insecure: { reason: 'the header rule under test' },
        headers: { 'Api-Key': 'k1' },
        security: 'basic',
        user: USER,
        password: PASSWORD,
      })
      .native({ request: request as never })
      .attach();
    await plain.connect();
    await plain.call('Echo', { text: 'hi' });
    const call = sent.find((o) => o['method'] === 'POST')?.['headers'] ?? {};
    assert.ok(!Object.keys(call).includes('Api-Key'));
    assert.ok(!Object.keys(call).includes('Authorization'));
  });

  test('[legacy-t277] without an endpoint the credentials and headers go to the origin of every port of the WSDL', async () => {
    const wsdl = readFileSync(WSDL_FILE, 'utf8')
      .replace('http://127.0.0.1:9/echo', 'https://one.example/echo')
      .replace(
        '</service>',
        '<port name="TwoPort" binding="tns:EchoBinding">' +
          '<soap:address location="https://two.example/echo"/></port></service>',
      );
    const sent: { url: string; headers: Record<string, unknown> }[] = [];
    const request = (options: Record<string, unknown>): Promise<unknown> => {
      const isCall = options['method'] === 'POST';
      if (isCall) {
        sent.push({
          url: String(options['url']),
          headers: options['headers'] as Record<string, unknown>,
        });
      }
      const data = isCall
        ? '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>' +
          '<EchoResponse xmlns="http://leyyo.test/echo"><text>hi</text></EchoResponse>' +
          '</soap:Body></soap:Envelope>'
        : wsdl;
      return Promise.resolve({ status: 200, headers: {}, data, config: options });
    };
    const db = LegacySoap.create('ports')
      .configure({
        wsdlUrl: 'https://soap.example/echo?wsdl',
        headers: { 'Api-Key': 'k1' },
        security: 'basic',
        user: USER,
        password: PASSWORD,
      })
      .native({ request: request as never })
      .attach();
    await db.connect();
    interface Port {
      Echo(args: object, done: (e: Error | null) => void): void;
    }
    const [service] = Object.keys(db.native.wsdl.definitions.services);
    const ports = (db.native as unknown as Record<string, Record<string, Port>>)[service ?? ''];
    for (const port of Object.values(ports ?? {})) {
      await new Promise<void>((resolve, reject) => {
        port.Echo({ text: 'hi' }, (e) => {
          if (e) {
            reject(e);
          } else {
            resolve();
          }
        });
      });
    }
    testMatch.same(sent.map((s) => s.url).sort(), [
      'https://one.example/echo',
      'https://two.example/echo',
    ]);
    for (const { url, headers } of sent) {
      assert.equal(headers['Api-Key'], 'k1', url);
      assert.match(String(headers['Authorization']), /^Basic /, url);
    }
  });

  test('[legacy-t154] a call and the WSDL download wait 60 seconds by default; 0 turns the limit off', async () => {
    const wsdl = readFileSync(WSDL_FILE, 'utf8');
    const sent: Record<string, unknown>[] = [];
    const request = (options: Record<string, unknown>): Promise<unknown> => {
      sent.push(options);
      const data =
        options['method'] === 'GET'
          ? wsdl
          : '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>' +
            '<EchoResponse xmlns="http://leyyo.test/echo"><text>hi</text></EchoResponse>' +
            '</soap:Body></soap:Envelope>';
      return Promise.resolve({ status: 200, headers: {}, data, config: options });
    };
    const given = {
      wsdlUrl: 'https://soap.example/echo?wsdl',
      endpoint: 'https://soap.example/echo',
    };
    const db = LegacySoap.create('defaults')
      .configure(given)
      .native({ request: request as never })
      .attach();
    await db.connect();
    await db.call<EchoResult>('Echo', { text: 'hi' });
    testMatch.same(
      sent.map((o) => o['timeout']),
      [60_000, 60_000],
    );
    sent.length = 0;
    const off = LegacySoap.create('no-limit')
      .configure({ ...given, timeoutMs: 0 })
      .native({ request: request as never })
      .attach();
    await off.connect();
    await off.call<EchoResult>('Echo', { text: 'hi' });
    testMatch.same(
      sent.map((o) => o['timeout']),
      [0, 0],
    );
  });
});

describe('on a SOAP server in the process', () => {
  let server: EchoServer;

  beforeAll(async () => {
    server = await EchoServer.start();
  });

  afterAll(async () => {
    await server.stop();
  });

  test('[legacy-t155] loads a local WSDL, calls an operation at the endpoint and lists the operations', async () => {
    const db = LegacySoap.create()
      .configure({ wsdlUrl: WSDL_FILE, endpoint: `${server.url}/echo` })
      .attach();
    await db.connect();
    assert.equal(legacies.get(LegacySoap), db);
    const answer = await db.call<EchoResult>('Echo', { text: 'merhaba' });
    testMatch.same(answer.result, { text: 'merhaba' });
    assert.ok(answer.rawResponse?.includes('<'));
    assert.ok(answer.rawResponse?.includes('merhaba'));
    testMatch.same(
      db.operations().map((o) => `${o.service}.${o.port}.${o.operation}`),
      [
        'EchoService.EchoPort.Echo',
        'EchoService.EchoPort.ClientFault',
        'EchoService.EchoPort.ServerFault',
        'EchoService.EchoPort.Secure',
        'EchoService.EchoPort.Slow',
      ],
    );
    assert.notEqual(db.operations()[0]?.input, undefined);
    await db.ping();
    assert.equal(server.methods.at(-1), 'HEAD');
  });

  test('[legacy-t156] without an endpoint the calls go to the address of the WSDL', async () => {
    const db = LegacySoap.create().configure({ wsdlUrl: WSDL_FILE }).attach();
    await db.connect();
    const error = await testTool.rejectionOf(db.call('Echo', { text: 'x' }));
    assert.ok(error instanceof LegacyUnavailableError);
    testMatch.like(error.params, { connection: 'main', op: 'call' });
    await assert.rejects(db.ping(), LegacyUnavailableError);
  });

  test('[legacy-t157] loads the WSDL from the server', async () => {
    const db = LegacySoap.create()
      .configure({ wsdlUrl: `${server.url}/echo?wsdl`, endpoint: `${server.url}/echo` })
      .attach();
    await db.connect();
    assert.equal((await db.call<EchoResult>('Echo', { text: 'a' })).result.text, 'a');
  });

  test('[legacy-t158] a fault of the client is a request error, one of the server a system error', async () => {
    const db = LegacySoap.create()
      .configure({ wsdlUrl: WSDL_FILE, endpoint: `${server.url}/echo` })
      .attach();
    await db.connect();
    const client = await testTool.rejectionOf(db.call('ClientFault', { text: 'x' }));
    assert.ok(client instanceof LegacyRequestError);
    testMatch.like(client.params, {
      op: 'call',
      faultCode: 'soap:Client',
    });
    testMatch.like(client.sensitive, { faultString: 'The text is wrong: x' });
    const system = await testTool.rejectionOf(db.call('ServerFault', { text: 'x' }));
    assert.ok(system instanceof LegacySystemError);
    testMatch.like(system.params, {
      faultCode: 'soap:Server',
    });
    testMatch.like(system.sensitive, { faultString: 'The database is down' });
  });

  test('[legacy-t250] the free text and the detail of a fault stay out of the answer, the params, the causes and the stack', async () => {
    const db = LegacySoap.create()
      .configure({ wsdlUrl: WSDL_FILE, endpoint: `${server.url}/echo` })
      .attach();
    await db.connect();
    const error = await testTool.rejectionOf(db.call('ClientFault', { text: '12345678901' }));
    assert.ok(error instanceof LegacyRequestError);
    assert.equal(JSON.stringify(error.toPublicJSON()).includes('12345678901'), false);
    // What the log writes: the params, the stack and the causes.
    assert.equal(JSON.stringify(error).includes('12345678901'), false);
    assert.equal(String(error.stack).includes('12345678901'), false);
    assert.ok(String(error.stack).includes('SOAP Fault soap:Client'));
    testMatch.like(error.sensitive, { faultString: 'The text is wrong: 12345678901' });
  });

  test('[legacy-t159] basic sends the credentials with the WSDL and the calls; none is refused', async () => {
    const db = LegacySoap.create('basic')
      .configure({
        wsdlUrl: `${server.url}/secure?wsdl`,
        endpoint: `${server.url}/secure`,
        security: 'basic',
        user: USER,
        password: PASSWORD,
      })
      .attach();
    await db.connect();
    assert.equal((await db.call<EchoResult>('Echo', { text: 'b' })).result.text, 'b');
    await db.ping();
    const refused = LegacySoap.create('refused')
      .configure({ wsdlUrl: `${server.url}/secure?wsdl`, endpoint: `${server.url}/secure` })
      .attach();
    const error = await testTool.rejectionOf(refused.connect());
    assert.ok(error instanceof LegacyAuthenticationError);
    testMatch.like(error.params, { op: 'connect', status: 401 });
    const wrong = LegacySoap.create('wrong')
      .configure({
        wsdlUrl: WSDL_FILE,
        endpoint: `${server.url}/secure`,
        security: 'basic',
        user: USER,
        password: 'nope',
      })
      .attach();
    await wrong.connect();
    await assert.rejects(wrong.call('Echo', { text: 'x' }), LegacyAuthenticationError);
    await assert.rejects(wrong.ping(), LegacyAuthenticationError);
  });

  test('[legacy-t160] ws-security sends a UsernameToken, as text or as a digest', async () => {
    for (const passwordType of ['text', 'digest'] as const) {
      const db = LegacySoap.create(`ws-${passwordType}`)
        .configure({
          wsdlUrl: WSDL_FILE,
          endpoint: `${server.url}/echo`,
          security: 'ws-security',
          user: USER,
          password: PASSWORD,
          passwordType,
        })
        .attach();
      await db.connect();
      assert.equal((await db.call<EchoResult>('Secure', { text: 'w' })).result.text, `${USER}:w`);
    }
    const wrong = LegacySoap.create('ws-wrong')
      .configure({
        wsdlUrl: WSDL_FILE,
        endpoint: `${server.url}/echo`,
        security: 'ws-security',
        user: USER,
        password: 'nope',
      })
      .attach();
    await wrong.connect();
    const error = await testTool.rejectionOf(wrong.call('Secure', { text: 'w' }));
    assert.ok(error instanceof LegacyAuthenticationError);
    testMatch.like(error.params, { faultCode: 'wsse:FailedAuthentication' });
  });

  test('[legacy-t161] a call that takes too long fails with LegacyTimeoutError', async () => {
    const db = LegacySoap.create()
      .configure({ wsdlUrl: WSDL_FILE, endpoint: `${server.url}/echo`, timeoutMs: 50 })
      .attach();
    await db.connect();
    await assert.rejects(db.call('Slow', { text: 's' }), LegacyTimeoutError);
    const answer = await db.call<EchoResult>('Slow', { text: 's' }, { timeoutMs: 2000 });
    assert.equal(answer.result.text, 's');
  });

  test('[legacy-t162] maps the HTTP status of an answer without a fault', async () => {
    const cases: [number, typeof BaseError][] = [
      [404, LegacyNotFoundError],
      [429, LegacyQuotaError],
      [502, LegacyUnavailableError],
      [503, LegacyUnavailableError],
      [504, LegacyTimeoutError],
    ];
    for (const [status, cls] of cases) {
      const db = LegacySoap.create(`status-${String(status)}`)
        .configure({ wsdlUrl: WSDL_FILE, endpoint: `${server.url}/status/${String(status)}` })
        .attach();
      await db.connect();
      await assert.rejects(db.call('Echo', { text: 'x' }), cls, String(status));
      await assert.rejects(db.ping(), cls, String(status));
    }
  });

  test('[legacy-t163] sends the HTTP and SOAP headers of the options and of the call', async () => {
    const db = LegacySoap.create()
      .configure({
        wsdlUrl: WSDL_FILE,
        endpoint: `${server.url}/echo`,
        headers: { 'Api-Key': 'k1', 'Channel-Id': 'web' },
        soapHeaders: ['<t:Tenant xmlns:t="urn:tenant">acme</t:Tenant>'],
      })
      .attach();
    await db.connect();
    await db.call(
      'Echo',
      { text: 'h' },
      {
        headers: { 'Channel-Id': 'mobile' },
        soapHeaders: [{ Trace: 'abc' }],
      },
    );
    testMatch.like(server.httpHeaders, { 'api-key': 'k1', 'channel-id': 'mobile' });
    testMatch.like(server.soapHeaders, { Tenant: 'acme', Trace: 'abc' });
    await db.call('Echo', { text: 'h' });
    testMatch.like(server.httpHeaders, { 'channel-id': 'web' });
    testMatch.same(server.soapHeaders, { Tenant: 'acme' });
  });

  test('[legacy-t164] an operation the WSDL does not have is a developer error', async () => {
    const db = LegacySoap.create()
      .configure({ wsdlUrl: WSDL_FILE, endpoint: `${server.url}/echo` })
      .attach();
    await db.connect();
    for (const operation of ['Missing', 'describe']) {
      const error = await testTool.rejectionOf(db.call(operation, {}));
      assert.equal((error as DeveloperError).code, 'leyyo.legacy.soap.unknown-operation');
    }
  });

  test('[legacy-t165] an answer over maxResponseBytes is LegacyQuotaError; the service stays up', async () => {
    const db = LegacySoap.create()
      .configure({ wsdlUrl: WSDL_FILE, endpoint: `${server.url}/echo`, maxResponseBytes: 2048 })
      .attach();
    await db.connect();
    const error = await testTool.rejectionOf(db.call('Echo', { text: 'x'.repeat(4096) }));
    assert.ok(error instanceof LegacyQuotaError);
    testMatch.like(error.params, { connection: 'main', op: 'call' });
    assert.equal(db.isConnected, true);
    assert.equal((await db.call<EchoResult>('Echo', { text: 'small' })).result.text, 'small');
    // 0 turns the limit off.
    const unlimited = LegacySoap.create('unlimited')
      .configure({ wsdlUrl: WSDL_FILE, endpoint: `${server.url}/echo`, maxResponseBytes: 0 })
      .attach();
    await unlimited.connect();
    const answer = await unlimited.call<EchoResult>('Echo', { text: 'y'.repeat(4096) });
    assert.equal(answer.result.text.length, 4096);
    await unlimited.close();
  });

  test('[legacy-t166] a streamed answer is counted as it is read and cut at maxResponseBytes', async () => {
    const db = LegacySoap.create()
      .configure({ wsdlUrl: WSDL_FILE, endpoint: `${server.url}/echo`, maxResponseBytes: 2048 })
      .native({ stream: true })
      .attach();
    await db.connect();
    const error = await testTool.rejectionOf(db.call('Echo', { text: 'x'.repeat(8192) }));
    assert.ok(error instanceof LegacyQuotaError);
    testMatch.like(error.params, { connection: 'main', op: 'call' });
    assert.equal(db.isConnected, true);
    assert.equal((await db.call<EchoResult>('Echo', { text: 'small' })).result.text, 'small');
  });
});

describe('an open given up at its deadline', () => {
  test('[legacy-t256] a WSDL that arrives late leaves the state of the live connection alone', async () => {
    const server = await EchoServer.start();
    const proxy = await StalledProxy.start(Number(new URL(server.url).port));
    const at = `http://127.0.0.1:${String(proxy.port)}`;
    const db = LegacySoap.create('given-up')
      .configure({ wsdlUrl: `${at}/echo?wsdl`, endpoint: `${server.url}/echo` })
      .attach();
    try {
      const controller = new AbortController();
      const opening = testTool.rejectionOf(db.connect(controller.signal));
      await vi.waitFor(() => {
        assert.equal(proxy.accepted, 1);
      });
      controller.abort();
      assert.ok((await opening) instanceof LegacyUnavailableError);
      await db.connect();
      proxy.release();
      await testTool.settle(200);
      assert.ok(db.operations().length > 0);
      assert.equal((await db.call<EchoResult>('Echo', { text: 'live' })).result.text, 'live');
    } finally {
      await db.close();
      await proxy.stop();
      await server.stop();
    }
  });
});

describe('transport policy (common-1660)', () => {
  // An earlier test may have left an exception of its own.
  beforeEach(() => {
    transportPolicy.$testReset();
  });

  afterEach(() => {
    config.$testReset();
    transportPolicy.$testReset();
  });

  /** Loads a config of `environment` with `values`. */
  const load = (environment: string, values: Record<string, string> = {}): void => {
    config.load({ sources: [testTool.source({ DEPLOY_ENV: environment, ...values })] });
  };

  /** A library request that answers the WSDL with its service at `location`, and records the URLs. */
  const serve = (location: string, urls: string[]) => {
    const wsdl = readFileSync(WSDL_FILE, 'utf8').replace('http://127.0.0.1:9/echo', location);
    return (options: Record<string, unknown>): Promise<unknown> => {
      urls.push(String(options['url']));
      return Promise.resolve({ status: 200, headers: {}, data: wsdl, config: options });
    };
  };

  test('[legacy-t223] off loopback an http WSDL, an http service of the WSDL or unverified https is refused in production', async () => {
    load('production');
    const urls: string[] = [];
    const agent = new Agent({ rejectUnauthorized: false });
    for (const [name, wsdlUrl, location, native, tls] of [
      ['plain', 'http://soap.bank.example/echo?wsdl', 'https://soap.bank.example/echo', {}, 'none'],
      [
        'unchecked',
        'https://soap.bank.example/echo?wsdl',
        'https://soap.bank.example/echo',
        { httpsAgent: agent },
        'unverified',
      ],
      [
        'location',
        'https://soap.bank.example/echo?wsdl',
        'http://soap.bank.example/echo',
        {},
        'none',
      ],
    ] as const) {
      const soap = LegacySoap.create(name)
        .configure({ wsdlUrl, security: 'basic', user: USER, password: PASSWORD })
        .native({ ...native, request: serve(location, urls) as never })
        .attach();
      const error = await testTool.rejectionOf(soap.connect());
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.core.transport.refused');
      testMatch.like(error.params, { kind: 'soap', name, tls, hasCredentials: true });
      assert.equal(soap.isConnected, false);
    }
    // Only the https WSDL of the last one was read: its service address was refused before a call.
    testMatch.same(urls, ['https://soap.bank.example/echo?wsdl']);
    const verified = LegacySoap.create('verified')
      .configure({ wsdlUrl: 'https://soap.bank.example/echo?wsdl' })
      .native({ request: serve('https://soap.bank.example/echo', urls) as never })
      .attach();
    await verified.connect();
    const local = LegacySoap.create('local').configure({ wsdlUrl: WSDL_FILE }).attach();
    await local.connect();
    testMatch.same(transportPolicy.exceptions(), []);
    agent.destroy();
  });

  test('[legacy-t262] every port of the WSDL is checked, not only the first; an endpoint takes their place', async () => {
    load('production');
    const urls: string[] = [];
    const port =
      '<port name="OldPort" binding="tns:EchoBinding">' +
      '<soap:address location="http://soap.bank.example/old"/></port></service>';
    const request = async (options: Record<string, unknown>): Promise<unknown> => {
      const answer = (await serve('https://soap.bank.example/echo', urls)(options)) as {
        readonly data: string;
      };
      return { ...answer, data: answer.data.replace('</service>', port) };
    };
    const options = {
      wsdlUrl: 'https://soap.bank.example/echo?wsdl',
      security: 'ws-security',
      user: USER,
      password: PASSWORD,
    } as const;
    const two = LegacySoap.create('two-ports')
      .configure(options)
      .native({ request: request as never })
      .attach();
    const error = await testTool.rejectionOf(two.connect());
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.core.transport.refused');
    testMatch.like(error.params, { kind: 'soap', name: 'two-ports', tls: 'none' });
    assert.equal(two.isConnected, false);
    // With an endpoint every call goes there, so the addresses of the WSDL do not count.
    const fixed = LegacySoap.create('fixed')
      .configure({ ...options, endpoint: 'https://soap.bank.example/echo' })
      .native({ request: request as never })
      .attach();
    await fixed.connect();
  });

  test('[legacy-t224] an exception from the options or LEGACY_SOAP_INSECURE_REASON lets plain http through; a blank reason is refused in production', async () => {
    load('production', {
      LEGACY_SOAP_WSDL_URL: 'http://soap.bank.example/echo?wsdl',
      LEGACY_SOAP_INSECURE_REASON: 'legacy bank line on a closed network',
    });
    const urls: string[] = [];
    const main = LegacySoap.create()
      .configure(LEGACY_SOAP_CONFIG)
      .native({ request: serve('http://soap.bank.example/echo', urls) as never })
      .attach();
    await main.connect();
    const own = LegacySoap.create('own')
      .configure({
        wsdlUrl: WSDL_FILE,
        endpoint: 'http://10.0.0.7/echo',
        insecure: { reason: 'service on a closed network' },
      })
      .attach();
    await own.connect();
    testMatch.like(transportPolicy.exceptions(), [
      {
        kind: 'soap',
        name: 'main',
        address: 'http://soap.bank.example',
        tls: 'none',
        hasCredentials: false,
        reason: 'legacy bank line on a closed network',
      },
      {
        kind: 'soap',
        name: 'own',
        address: 'http://10.0.0.7',
        reason: 'service on a closed network',
      },
    ]);
    const blank = LegacySoap.create('blank')
      .configure({ wsdlUrl: WSDL_FILE, endpoint: 'http://10.0.0.7/echo', insecure: { reason: '' } })
      .attach();
    const error = await testTool.rejectionOf(blank.connect());
    assert.equal((error as DeveloperError).code, 'leyyo.core.transport.no-reason');
  });
});

describe('config', () => {
  afterEach(() => {
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[legacy-t167] the main connection reads LEGACY_SOAP_*, another name its own keys', () => {
    vi.stubEnv('LEGACY_SOAP_WSDL_URL', 'https://efatura.example/service?wsdl');
    vi.stubEnv('LEGACY_SOAP_ENDPOINT', 'https://test.efatura.example/service');
    vi.stubEnv('LEGACY_SOAP_TIMEOUT_MS', '20000');
    vi.stubEnv('LEGACY_SOAP_KPS_WSDL_URL', '/etc/kps/kps.wsdl');
    vi.stubEnv('LEGACY_SOAP_KPS_SECURITY', 'ws-security');
    vi.stubEnv('LEGACY_SOAP_KPS_USER', USER);
    vi.stubEnv('LEGACY_SOAP_KPS_PASSWORD', PASSWORD);
    vi.stubEnv('LEGACY_SOAP_KPS_PASSWORD_TYPE', 'digest');
    vi.stubEnv('LEGACY_SOAP_KPS_CONNECT_TIMEOUT_MS', '3000');
    const main = LegacySoap.create().configure(LEGACY_SOAP_CONFIG).attach();
    const kps = LegacySoap.create('kps').configure(LEGACY_SOAP_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(main.$leyyo.options(), {
      wsdlUrl: 'https://efatura.example/service?wsdl',
      endpoint: 'https://test.efatura.example/service',
      security: 'none',
      passwordType: 'text',
      timeoutMs: 20000,
    });
    testMatch.like(kps.$leyyo.options(), {
      wsdlUrl: '/etc/kps/kps.wsdl',
      security: 'ws-security',
      user: USER,
      password: PASSWORD,
      passwordType: 'digest',
      connectTimeoutMs: 3000,
    });
  });

  test('[legacy-t168] the security mode of the config is checked against its literal', async () => {
    vi.stubEnv('LEGACY_SOAP_WSDL_URL', WSDL_FILE);
    vi.stubEnv('LEGACY_SOAP_SECURITY', 'kerberos');
    const db = LegacySoap.create().configure(LEGACY_SOAP_CONFIG).attach();
    config.load({ sources: [envSource()] });
    await assert.rejects(db.connect(), ConfigLoadError);
  });

  test('[legacy-t169] a connection of the config opens and calls', async () => {
    const server = await EchoServer.start();
    try {
      vi.stubEnv('LEGACY_SOAP_WSDL_URL', WSDL_FILE);
      vi.stubEnv('LEGACY_SOAP_ENDPOINT', `${server.url}/secure`);
      vi.stubEnv('LEGACY_SOAP_SECURITY', 'basic');
      vi.stubEnv('LEGACY_SOAP_USER', USER);
      vi.stubEnv('LEGACY_SOAP_PASSWORD', PASSWORD);
      const db = LegacySoap.create().configure(LEGACY_SOAP_CONFIG).attach();
      config.load({ sources: [envSource()] });
      await db.connect();
      assert.equal((await db.call<EchoResult>('Echo', { text: 'c' })).result.text, 'c');
    } finally {
      await server.stop();
    }
  });
});
