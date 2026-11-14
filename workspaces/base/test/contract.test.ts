import { connections } from '@leyyo/core';
import '@leyyo/app-infra';
import { health, metrics, MetricsService } from '@leyyo/app-infra';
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
  setup: (name) => FakeLegacy.create(name).configure({}),
  bare: (name) => FakeLegacy.create(name),
  host: () => new LegacyHost(),
  operate: (connection) => (connection as FakeLegacy).echo('a'),
  unavailable: LegacyUnavailableError,
  failOpen: (connection, isFailing) => {
    (connection as FakeLegacy).failOpen = isFailing
      ? fakeLibraryError('unavailable', 'refused')
      : undefined;
  },
  health,
  inject: (name) => InjectLegacy(name),
  metrics: {
    service: () => new MetricsService(),
    attach: (service) => {
      legacyMetrics.attach(service);
    },
    render: (service) => service.render(),
  },
  reset: () => {
    connections.$testReset();
    health.$testReset();
    // The host attaches the metrics to the service of the process; forget them on both sides.
    metrics.registry.clear();
    legacyMetrics.$testReset();
  },
});
