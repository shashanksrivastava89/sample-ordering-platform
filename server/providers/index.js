/**
 * Provider registry.
 *
 * Nothing in the app constructs an adapter directly — routes and core services ask for a
 * port and get whichever adapter the configuration selected. That is what makes each seam
 * a config flip rather than a code change.
 */

import { getRepo } from '../repos/index.js';
import { createMailProvider } from './mail-provider.js';
import { createModelProvider } from './model-provider.js';
import { createSapPort } from './sap-port.js';
import { createInvoicePort } from './invoice-port.js';
import { createDirectoryPort } from './directory-port.js';
import { createMasterSource } from './master-source.js';

let providers = null;

export function getProviders() {
  if (!providers) {
    const store = getRepo();
    providers = {
      mail: createMailProvider(store),
      model: createModelProvider(),
      sap: createSapPort(),
      invoice: createInvoicePort(),
      directory: createDirectoryPort(store),
      master: createMasterSource(store),

      /**
       * Adapters whose failure should make /health report degraded.
       *
       * Mail is critical: approvals stop moving without it. The AI and SAP seams are
       * expected to be off in v1, so their absence is a configured state, not a fault —
       * reporting them as failures would train everyone to ignore the health probe.
       */
      criticalFailures() {
        const failing = [];
        if (!this.mail.isHealthy()) failing.push('mail');
        return failing;
      },

      /** Seam states for the UI, so screens can be honest without hardcoding copy. */
      describeAll() {
        return {
          mail: this.mail.describe(),
          model: this.model.describe(),
          sap: this.sap.describe(),
          invoice: this.invoice.describe(),
          directory: this.directory.describe(),
          master: this.master.describe(),
          // The copy follows the adapter. Reporting "data is held in memory" while running
          // on Postgres would be exactly the kind of stale seam text the honesty rule exists
          // to prevent — and the reassuring direction is the dangerous one to get wrong.
          data: {
            name: store.kind(),
            persistent: store.isPersistent(),
            seam: 'data',
            state: store.isPersistent() ? 'configured' : 'stub',
            copyKey: store.isPersistent() ? 'seam.dbPostgres' : 'seam.dbMemory',
            bodyKey: store.isPersistent() ? 'seam.dbPostgresBody' : 'seam.dbMemoryBody',
          },
        };
      },
    };
  }
  return providers;
}

/** Test seam — reset so a fresh repo gets fresh adapters. */
export function resetProviders() { providers = null; }
