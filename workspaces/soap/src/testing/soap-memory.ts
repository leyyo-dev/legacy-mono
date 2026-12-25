import { DeveloperError, type HookSet } from '@leyyo/core';
import { LegacySetup, type LegacyHook, type LegacySettings } from '@leyyo/legacy';
import type { Client } from 'soap';
import {
  LegacySoapConfig,
  type LegacySoapConf,
  type LegacySoapOptions,
} from '../config/soap.config.ts';
import {
  LegacySoap,
  type LegacySoapCallOptions,
  type LegacySoapNative,
  type LegacySoapOperation,
  type LegacySoapResult,
} from '../soap.ts';

/** The setup of `LegacySoapMemory`: `.configure({ wsdlUrl: 'memory' })`, `.attach()`. */
export class LegacySoapMemorySetup extends LegacySetup<
  LegacySoapMemory,
  LegacySoapOptions,
  LegacySoapConf,
  LegacySoapNative
> {}

/** What an operation of `LegacySoapMemory` answers: the body of the answer, from the arguments. */
export type LegacySoapMemoryHandler = (args: unknown) => unknown;

/**
 * A SOAP Fault an operation of `LegacySoapMemory` answers with (`memory.fault(...)`): its code, as
 * a server writes it (`soap:Client`, `soap:Server`, `wsse:FailedAuthentication`), and its text.
 */
export interface LegacySoapMemoryFault {
  /** The fault code (SOAP 1.1 `faultcode`). */
  readonly code: string;
  /** The fault text (`faultstring`). */
  readonly text?: string | undefined;
}

/** A call `LegacySoapMemory` took. */
export interface LegacySoapMemoryCall {
  readonly operation: string;
  readonly args: unknown;
  readonly options: LegacySoapCallOptions;
}

/** The shape the soap library gives an error with a Fault, which the driver maps. */
interface FaultAnswer {
  readonly root: {
    readonly Envelope: {
      readonly Body: {
        readonly Fault: { readonly faultcode: string; readonly faultstring?: string };
      };
    };
  };
}

/**
 * A SOAP service in memory, for tests of code that uses `LegacySoap` without a WSDL or a server
 * (`prv.6.10`): `LegacySoapMemory.create().configure({ wsdlUrl: 'memory' }).attach()`. It is a
 * `LegacySoap`, so `legacies.get(LegacySoap)` and `@InjectLegacy(LegacySoap)` give it, and its calls
 * run through the base like the driver's (open check, metrics, connection state).
 *
 * The test gives each operation an answer (`answer(operation, (args) => result)`) or a Fault
 * (`fault(operation, { code, text })`); `operations()` lists them under the service and port
 * `memory`. `call` runs the handler and keeps every call in `calls`; an operation without an answer
 * is `leyyo.legacy.soap.unknown-operation`, as with the driver. A Fault is mapped as the driver
 * maps one (`soap:Client` `LegacyRequestError`, `soap:Server` `LegacySystemError`, an
 * authentication code `LegacyAuthenticationError`), with `faultCode` in its params and
 * `faultString` in its `sensitive`; any other error a handler throws becomes `LegacySystemError`. No
 * WSDL is read, no XML is written, no HTTP request is sent: headers, security and timeouts are not
 * used. Its `native` is no soap client; code that uses it directly is not covered.
 */
export class LegacySoapMemory extends LegacySoap {
  /**
   * Opens at start by default (the leyyo `dsr.3.8` rule): it opens nothing real, so its `native`
   * reads right after the start; `eager: false` still leaves it for its first operation.
   */
  static override defaultEager = true;

  /** The calls taken, in order. */
  readonly calls: LegacySoapMemoryCall[] = [];
  private readonly _handlers = new Map<string, LegacySoapMemoryHandler>();

  /** The setup of a SOAP service in memory. */
  static override create(name?: string): LegacySoapMemorySetup {
    return new LegacySoapMemorySetup(
      name,
      (settings, n, library, hooks) => new LegacySoapMemory(n, settings, library, hooks),
      LegacySoapConfig,
    );
  }

  protected constructor(
    name: string,
    settings: LegacySettings<LegacySoapOptions, LegacySoapConf>,
    library: LegacySoapNative | undefined,
    hooks: HookSet<LegacyHook> | undefined,
  ) {
    super(name, settings, library, hooks);
  }

  /** Answers an operation with what `handler` returns (or resolves to) for the arguments. */
  answer(operation: string, handler: LegacySoapMemoryHandler): this {
    this._handlers.set(operation, handler);
    return this;
  }

  /** Answers an operation with a SOAP Fault. */
  fault(operation: string, fault: LegacySoapMemoryFault): this {
    const answer: FaultAnswer = {
      root: {
        Envelope: {
          Body: {
            Fault: {
              faultcode: fault.code,
              ...(fault.text === undefined ? {} : { faultstring: fault.text }),
            },
          },
        },
      },
    };
    this._handlers.set(operation, () => {
      throw this.mapError(answer, 'call');
    });
    return this;
  }

  /** Runs the answer of the operation and keeps the call. */
  override call<R = unknown>(
    operation: string,
    args: unknown,
    options: LegacySoapCallOptions = {},
  ): Promise<LegacySoapResult<R>> {
    return this.run('call', async () => {
      const handler = this._handlers.get(operation);
      if (handler === undefined) {
        throw new DeveloperError(
          'leyyo.legacy.soap.unknown-operation',
          'The WSDL has no such operation',
          {
            connection: this.name,
            driver: this.tech,
            operation,
            hint: 'The SOAP service in memory knows the operations a test gave an answer.',
            fix: `Give the operation an answer first: memory.answer('${operation}', (args) => ({ ... })).`,
          },
        );
      }
      this.calls.push({ operation, args: args ?? {}, options });
      return { result: (await handler(args ?? {})) as R };
    });
  }

  /** The operations a test gave an answer or a Fault. */
  override operations(): readonly LegacySoapOperation[] {
    this.getOpenNative('operations');
    return [...this._handlers.keys()].map((operation) => ({
      service: 'memory',
      port: 'memory',
      operation,
      input: undefined,
      output: undefined,
    }));
  }

  /** No WSDL, no client of the soap library: a placeholder that is never called. */
  protected override open(): Promise<Client> {
    return Promise.resolve({} as Client);
  }

  /** Nothing to close. */
  protected override shut(): Promise<void> {
    return Promise.resolve();
  }

  /** Always up. */
  protected override check(): Promise<void> {
    return Promise.resolve();
  }
}
