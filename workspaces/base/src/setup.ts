import {
  attachGuard,
  DeveloperError,
  sourceSettings,
  type ConfigClass,
  type ConfigRef,
} from '@leyyo/core';
import { LEGACY_DEFAULT_NAME, type LegacyBase, type LegacySettings } from './base.ts';
import { legacies, type LegacyPoolImpl } from './pool.ts';

// The pool with the methods the package uses itself.
const connectionPool = legacies as LegacyPoolImpl;

/** Creates a legacy connection from where its settings come from, its name and `.native(...)`. */
export type LegacyFactory<D extends LegacyBase, O extends object, C extends object, L> = (
  settings: LegacySettings<O, C>,
  name: string,
  native: L | undefined,
) => D;

/**
 * What only the packages of leyyo use of a setup (`nam.1.6`).
 * @internal
 */
export interface LegacySetupLeyyo<D extends LegacyBase> {
  /**
   * Creates the connection without adding it to the pool, for a package that owns it: no
   * `attachGuard`, no name in `legacies`; the package opens and closes it.
   * @throws {DeveloperError} `leyyo.legacy.missing-options`, `leyyo.legacy.no-config`,
   * `leyyo.legacy.attached`.
   */
  build(): D;
}

/**
 * The setup of a legacy connection: `.configure(...)` (required), `.native(...)` (optional), `.attach()`.
 * Each method is called at most once; a setup is attached once, and one never attached stops the
 * start. `L` is the type of the library's own options.
 */
export class LegacySetup<D extends LegacyBase, O extends object, C extends object = O, L = never> {
  private readonly _name: string;
  private readonly _create: LegacyFactory<D, O, C, L>;
  private readonly _own: ConfigClass<C> | undefined;
  private _given: { readonly value: O | ConfigRef<C> } | undefined;
  private _native: { readonly value: L } | undefined;
  private _isUsed = false;
  private _leyyo: LegacySetupLeyyo<D> | undefined;

  /**
   * Takes the name given to `create`, how the connection is made and the driver's own config class
   * (none for a driver without one).
   */
  constructor(
    name: string | undefined,
    create: LegacyFactory<D, O, C, L>,
    own: ConfigClass<C> | undefined,
  ) {
    this._name = name ?? LEGACY_DEFAULT_NAME;
    this._create = create;
    this._own = own;
    connectionPool.track(this);
  }

  /**
   * The settings of the connection: its options (`{ host, user, password }`), or its config, read
   * at bootstrap from the environment and the config files: the FQN token (`LEGACY_SFTP_CONFIG`),
   * the config class, or an arrow returning it. A connection named other than `main` reads
   * `<PREFIX>_<NAME>_*` (`LEGACY_SFTP_FILES_HOST`).
   * @throws {DeveloperError} `leyyo.legacy.repeated-option`, `leyyo.legacy.attached`.
   */
  configure(value: O | ConfigRef<C>): this {
    this._assertOpen();
    this._assertOnce(this._given, 'configure');
    this._given = { value };
    return this;
  }

  /**
   * The library's own options, which no environment variable carries (TLS objects, credential objects,
   * timeouts of the client). Leyyo's own settings win over them; the driver says which.
   * @throws {DeveloperError} `leyyo.legacy.repeated-option`, `leyyo.legacy.attached`.
   */
  native(options: L): this {
    this._assertOpen();
    this._assertOnce(this._native, 'native');
    this._native = { value: options };
    return this;
  }

  /**
   * Creates the connection and adds it to the pool; it opens at bootstrap.
   * @throws {DeveloperError} `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package` (`attachGuard`), `leyyo.legacy.missing-options` without
   * `.configure(...)`, `leyyo.legacy.no-config`, `leyyo.legacy.attached`,
   * `leyyo.legacy.duplicate-name` and the checks of the connection.
   */
  attach(): D {
    this._assertOpen();
    attachGuard.check({
      kind: 'legacy connection',
      name: this._name,
      owner: '@leyyo/legacy',
    });
    const connection = this._build();
    connectionPool.add(this, connection);
    return connection;
  }

  /**
   * The view of the setup for the packages of leyyo.
   * @internal
   */
  get $leyyo(): LegacySetupLeyyo<D> {
    this._leyyo ??= {
      build: () => {
        this._assertOpen();
        const connection = this._build();
        connectionPool.untrack(this);
        return connection;
      },
    };
    return this._leyyo;
  }

  /** Creates the connection from what the setup was given. */
  private _build(): D {
    if (this._given === undefined) {
      throw new DeveloperError(
        'leyyo.legacy.missing-options',
        'A legacy setup needs .configure(...) before .attach()',
        { name: this._name, method: 'configure' },
      );
    }
    this._isUsed = true;
    const settings = sourceSettings.of(
      this._given.value,
      this._own,
      { area: 'legacy', name: this._name },
      LEGACY_DEFAULT_NAME,
    );
    return this._create(settings, this._name, this._native?.value);
  }

  private _assertOnce(value: unknown, method: string): void {
    if (value !== undefined) {
      throw new DeveloperError(
        'leyyo.legacy.repeated-option',
        `.${method}() can be called once on a legacy setup`,
        { method },
      );
    }
  }

  private _assertOpen(): void {
    if (this._isUsed) {
      throw new DeveloperError(
        'leyyo.legacy.attached',
        'This legacy setup is already attached; create a new one',
      );
    }
  }
}
