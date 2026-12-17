import { connections } from '@leyyo/core';
import {
  LegacyHost,
  legacies,
  legacyMetrics,
  LegacyUnavailableError,
  InjectLegacy,
} from '@leyyo/legacy';
import { dataSourceContractSuite } from '@leyyo/test/vitest';
import { FakeLegacy, fakeLibraryError } from './fake.ts';

// The contract of a data source area (the leyyo `dsr` rule), through the fake driver.
dataSourceContractSuite(9, {
  area: 'legacy',
  tech: 'fake',
  pool: legacies,
  // The contract opens every connection at bootstrap: eager; `lazy` tests the open on the first
  // operation (dsr.3.8), lazy.test.ts what is the area's own.
  setup: (name) => FakeLegacy.create(name).configure({ eager: true }),
  bare: (name) => FakeLegacy.create(name),
  host: () => new LegacyHost(),
  operate: (connection) => (connection as FakeLegacy).echo('a'),
  unavailable: LegacyUnavailableError,
  failOpen: (connection, isFailing) => {
    (connection as FakeLegacy).failOpen = isFailing
      ? fakeLibraryError('unavailable', 'refused')
      : undefined;
  },
  drop: (connection, isDropped) => {
    (connection as FakeLegacy).isDropped = isDropped;
  },
  inject: (name) => InjectLegacy(name),
  // Health checks and metrics through the core contracts, read from testTool.infra().
  infra: true,
  lazy: {
    setup: (name) => FakeLegacy.create(name).configure({}),
    native: (connection) => connection.native,
    hold: (connection) => {
      let release = (): void => undefined;
      (connection as FakeLegacy).openGate = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        release();
      };
    },
  },
  reset: () => {
    connections.$testReset();
    // Forgets the metrics; they are created again at their first use.
    legacyMetrics.$testReset();
  },
});
