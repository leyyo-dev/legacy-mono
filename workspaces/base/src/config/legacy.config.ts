import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `LegacyConfig`. */
export const LEGACY_CONFIG = FQN.of('LegacyConfig');

/**
 * The settings of every legacy connection of the process, `LEGACY_*`: operations force the open
 * at start without code. It wins over the same key of a connection's own config
 * (`LEGACY_FTP_EAGER`) and over its `.configure(...)`.
 */
@Config(LEGACY_CONFIG, { prefix: 'LEGACY' })
export class LegacyConfig {
  /**
   * `LEGACY_EAGER`: every legacy connection opens at start; `false` leaves every one for its first
   * operation. When unset each connection's own `eager` decides (off by default, on for the memory
   * doubles: a connection opens on its first operation).
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
}
