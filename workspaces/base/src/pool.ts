import {
  dataSourcePools,
  DeveloperError,
  type DataSourceClass,
  type DataSourcePool,
} from '@leyyo/core';
import type { LegacyBase } from './base.ts';
import { legacyHooks, type LegacyHook } from './hooks.ts';

/**
 * A class of legacy connections, abstract ones included. Only its prototype and name are needed, so
 * classes with a protected constructor (every driver) fit too.
 */
export type LegacyBaseClass<D extends LegacyBase> = DataSourceClass<D>;

/**
 * The legacy connections of the process, by name (the pool of `@leyyo/core`): `get` throws `leyyo.legacy.not-found`, `leyyo.legacy.wrong-class`; `hook(...)` takes
 * a `LegacyHook` or a transport. A read attaches the setups left without `.attach()` first.
 */
export type LegacyPool = DataSourcePool<LegacyBase, LegacyHook>;

/** The legacy connections of the process: `legacies.get('reports')`. */
export const legacies: LegacyPool = dataSourcePools.create<LegacyBase, LegacyHook>({
  hooks: legacyHooks,
  resetKey: 'leyyo.legacy.legacies',
  errors: {
    notFound: (name) =>
      new DeveloperError('leyyo.legacy.not-found', 'No legacy connection of this name', {
        name,
        hint: 'Only the connections the application attached (or set up and built at start) are in the pool.',
        fix: `Attach it in the setup of the application: LegacyFtp.named('${name}').configure({ ... }).attach(), or ask for a name it has.`,
      }),
    wrongClass: (name, expected, found) =>
      new DeveloperError(
        'leyyo.legacy.wrong-class',
        'The legacy connection of this name is of another class',
        {
          name,
          expected,
          actual: found.constructor.name,
          hint: 'The pool holds one connection per name; the class asked for must be its driver class or a parent of it.',
          fix: `Ask for legacies.get(${found.constructor.name}, '${name}'), or attach a ${expected} under another name.`,
        },
      ),
    duplicateName: (connection) =>
      new DeveloperError(
        'leyyo.legacy.duplicate-name',
        'A legacy connection of this name is already attached',
        {
          name: connection.name,
          hint: 'Names are unique in the pool; a second connection of one name would hide the first.',
          fix: "Give each connection its own name: LegacyFtp.named('reports').configure({ ... }), or attach the setup once.",
        },
      ),
  },
});
