/**
 * The library of a driver, loaded on its first use: the driver's `open` awaits `load()`, so
 * importing the driver loads nothing and an application whose connection never opens never loads
 * it (the leyyo `dsr.3.8` rule). A driver makes one in its own module:
 * `new LegacyLibrary(() => import('basic-ftp'))`. Applications that need the library import it
 * from the `/sdk` entry of the driver.
 */
export class LegacyLibrary<M> {
  private readonly _importer: () => Promise<M>;
  private _loading: Promise<M> | undefined;
  private _module: M | undefined;

  /** Takes how the module is imported (`() => import('ldapts')`); nothing is imported here. */
  constructor(importer: () => Promise<M>) {
    this._importer = importer;
  }

  /**
   * The module, imported on the first call; concurrent first calls share one import, and a failed
   * import is tried again on the next call.
   * @throws {Error} what the import throws (a library that is not installed).
   */
  async load(): Promise<M> {
    if (this._module !== undefined) {
      return this._module;
    }
    const loading = (this._loading ??= this._importer());
    try {
      this._module = await loading;
      return this._module;
    } finally {
      if (this._loading === loading) {
        this._loading = undefined;
      }
    }
  }

  /**
   * The module once `load()` gave it, else `undefined`: for code that runs only after the open,
   * such as the mapping of the library's errors (an error of the library exists only once the
   * library is loaded).
   */
  get loaded(): M | undefined {
    return this._module;
  }
}
