import { builtin, connections, registry } from '@leyyo/core';
import type { LegacyBase } from './base.ts';
import { legacies, type LegacyBaseClass } from './pool.ts';
import { FQN } from './leyyo/namespace.ts';

/** What `@InjectLegacy` was given. */
interface InjectLegacyOptions {
  readonly cls?: LegacyBaseClass<LegacyBase>;
  readonly name?: string;
}

const injectLegacyDef = builtin(FQN.of('InjectLegacy'), () =>
  registry.define<InjectLegacyOptions, 'accessor'>({
    fqn: FQN.of('InjectLegacy'),
    targets: ['accessor'],
    category: 'di',
    tags: ['legacy'],
    replace: ({ cls, name }) => ({
      get(this: object): LegacyBase {
        const connection = cls === undefined ? legacies.get(name) : legacies.get(cls, name);
        // The class that injects it uses it (`usedBy` of /infra/ready).
        connections.find('legacy', connection.name)?.use(this.constructor.name);
        return connection;
      },
    }),
  }),
);

/** The accessor decorator of `@InjectLegacy`. */
type LegacyAccessorDecorator<T> = <This>(
  target: ClassAccessorDecoratorTarget<This, T>,
  context: ClassAccessorDecoratorContext<This, T>,
) => ClassAccessorDecoratorResult<This, T>;

/**
 * Injects a legacy connection of the pool, read on every access, so the order of setup and
 * bootstrap does not matter: `@InjectLegacy('files') accessor files!: LegacyBase`, typed with
 * `@InjectLegacy(LegacySftp, 'files') accessor sftp!: LegacySftp`. Without a name it is
 * `main`; a missing connection, or one of another class, throws on access.
 */
export const InjectLegacy = injectLegacyDef.factory(
  <D extends LegacyBase = LegacyBase>(
    clsOrName?: LegacyBaseClass<D> | string,
    name?: string,
  ): LegacyAccessorDecorator<D> => {
    const options: InjectLegacyOptions =
      typeof clsOrName === 'string'
        ? { name: clsOrName }
        : clsOrName === undefined
          ? {}
          : { cls: clsOrName, ...(name === undefined ? {} : { name }) };
    return injectLegacyDef.decorate(options) as unknown as LegacyAccessorDecorator<D>;
  },
);
