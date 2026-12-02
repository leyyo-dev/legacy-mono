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
  // The contract opens every connection at bootstrap: eager, as before a connection opened on its
  // first operation (sql-22); the lazy open is covered by lazy.test.ts.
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
  reset: () => {
    connections.$testReset();
    // Forgets the metrics; they are created again at their first use.
    legacyMetrics.$testReset();
  },
});
