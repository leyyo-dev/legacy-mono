import type { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { DeveloperError, type HookSet } from '@leyyo/core';
import {
  LegacyQuotaError,
  LegacyRequestError,
  type LegacyHook,
  type LegacySettings,
} from '@leyyo/legacy';
import { Client } from 'ssh2';
import { LegacySshConfig, type LegacySshOptions } from '../config/ssh.config.ts';
import {
  LegacySsh,
  LegacySshSetup,
  type LegacySshExecOptions,
  type LegacySshExecResult,
  type LegacySshNative,
} from '../ssh.ts';

/** A command `LegacySshMemory` was asked to run, with what it was given. */
export interface LegacySshMemoryCommand {
  /** The command as the caller gave it, without `cwd` and `env`. */
  readonly command: string;
  /** The folder it was to run in. */
  readonly cwd?: string | undefined;
  /** Its environment variables. */
  readonly env?: Readonly<Record<string, string>> | undefined;
  /** What it read on its standard input, as UTF-8 text; `undefined` without one. */
  readonly stdin?: string | undefined;
}

/**
 * What `LegacySshMemory` answers a command with: a result (`stdout` and `stderr` default to `''`,
 * `code` to `0`), or a function of the command that gives one; a function that throws fails the
 * call with what it throws.
 */
export type LegacySshMemoryAnswer =
  | Partial<LegacySshExecResult>
  | ((
      command: LegacySshMemoryCommand,
    ) => Partial<LegacySshExecResult> | Promise<Partial<LegacySshExecResult>>);

/** How many bytes of output a command may give when its options give no limit: 16 MiB. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/** The name of an environment variable `exec` can set. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The setup of `LegacySshMemory`: `.configure({ host: 'memory', user: 'test' })`, `.attach()`. */
export class LegacySshMemorySetup extends LegacySshSetup<LegacySshOptions, LegacySshMemory> {}

/**
 * An SSH server in memory, for tests of code that uses `LegacySsh` without a server (`prv.6.10`):
 * `LegacySshMemory.create('build').configure({ host: 'memory', user: 'test' }).attach()`. It is a
 * `LegacySsh`, so `legacies.get(LegacySsh, 'build')` and `@InjectLegacy(LegacySsh, ...)` give it,
 * and `exec` runs through the base like the driver's (open check, metrics, connection state).
 *
 * The test says what each command answers (`answer`); every command asked is kept in `commands`,
 * the answered ones and the refused ones. The subset: no shell runs; a command matches an answer
 * by its exact text or a regular expression, the newest answer first, and one without an answer
 * is a `DeveloperError` (`leyyo.legacy.ssh.memory-unknown-command`). As with the driver a non-zero
 * exit code is a result, an `env` name that is no variable name a `LegacyRequestError`, and output
 * past `maxOutputBytes` a `LegacyQuotaError`; `timeoutMs` is not applied. It opens no socket: its
 * `native` is an ssh2 client that never connects.
 */
export class LegacySshMemory extends LegacySsh {
  /**
   * Opens at start by default (the leyyo `dsr.3.8` rule): it opens nothing real, so its `native`
   * reads right after the start; `eager: false` still leaves it for its first operation.
   */
  static override defaultEager = true;

  /** The commands asked, oldest first. */
  readonly commands: LegacySshMemoryCommand[] = [];
  private readonly _answers: { match: string | RegExp; answer: LegacySshMemoryAnswer }[] = [];

  /** The setup of an SSH server in memory. */
  static override create(name?: string): LegacySshMemorySetup {
    return new LegacySshMemorySetup(
      name,
      (settings, n, library, hooks) => new LegacySshMemory(n, settings, library, hooks),
      LegacySshConfig,
    );
  }

  protected constructor(
    name: string,
    settings: LegacySettings<LegacySshOptions, LegacySshOptions>,
    library: LegacySshNative | undefined,
    hooks: HookSet<LegacyHook> | undefined,
  ) {
    super(name, settings, library, hooks);
  }

  /**
   * Says what a command answers: its exact text, or a regular expression it matches. A later
   * answer of a command wins over an earlier one. Returns the server, so answers chain.
   */
  answer(match: string | RegExp, answer: LegacySshMemoryAnswer): this {
    this._answers.unshift({ match, answer });
    return this;
  }

  /**
   * Answers a command from the answers the test gave, and keeps it in `commands`.
   * @throws {DeveloperError} `leyyo.legacy.ssh.memory-unknown-command` without an answer.
   * @throws {LegacyRequestError} for an `env` name that is no variable name.
   * @throws {LegacyQuotaError} for output past `maxOutputBytes`.
   */
  override exec(command: string, options: LegacySshExecOptions = {}): Promise<LegacySshExecResult> {
    return this.run('exec', async () => {
      for (const name of Object.keys(options.env ?? {})) {
        if (!ENV_NAME.test(name)) {
          throw new LegacyRequestError({
            connection: this.name,
            driver: this.tech,
            op: 'exec',
            name,
          });
        }
      }
      const asked: LegacySshMemoryCommand = {
        command,
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        ...(options.env === undefined ? {} : { env: { ...options.env } }),
        ...(options.stdin === undefined ? {} : { stdin: await this._textOf(options.stdin) }),
      };
      this.commands.push(asked);
      const found = this._answers.find((a) =>
        typeof a.match === 'string' ? a.match === command : a.match.test(command),
      );
      if (found === undefined) {
        throw new DeveloperError(
          'leyyo.legacy.ssh.memory-unknown-command',
          'The SSH server in memory has no answer for this command',
          {
            connection: this.name,
            driver: this.tech,
            command,
            hint: 'An SSH server in memory runs no shell; it answers only the commands the test gave an answer for.',
            fix: "Give the command an answer before the code runs it: memory.answer('ls -1', { stdout: 'a\\n' }), or a regular expression.",
          },
        );
      }
      const given = typeof found.answer === 'function' ? await found.answer(asked) : found.answer;
      const result: LegacySshExecResult = {
        stdout: given.stdout ?? '',
        stderr: given.stderr ?? '',
        code: given.code === undefined ? 0 : given.code,
        ...(given.signal === undefined ? {} : { signal: given.signal }),
      };
      const maxOutputBytes = options.maxOutputBytes ?? MAX_OUTPUT_BYTES;
      if (Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr) > maxOutputBytes) {
        throw new LegacyQuotaError({
          connection: this.name,
          driver: this.tech,
          op: 'exec',
          maxOutputBytes,
        });
      }
      return result;
    });
  }

  /** An ssh2 client that never connects; no host check, no login. */
  protected override open(): Promise<Client> {
    return Promise.resolve(new Client());
  }

  /** Drops the client that never connected. */
  protected override shut(native: Client): Promise<void> {
    native.destroy();
    return Promise.resolve();
  }

  /** Always up. */
  protected override check(): Promise<void> {
    return Promise.resolve();
  }

  /** The standard input as UTF-8 text. */
  private async _textOf(stdin: string | Uint8Array | Readable): Promise<string> {
    if (typeof stdin === 'string') {
      return stdin;
    }
    return Buffer.from(stdin instanceof Uint8Array ? stdin : await buffer(stdin)).toString('utf8');
  }
}
