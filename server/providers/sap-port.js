/**
 * SapPort — read-side only in v1, and not exposed.
 *
 * The stub returns 501 and the UI says "SAP not connected — CS records the SO number
 * manually", which is the truth. When access arrives (earliest Q4, checkpoint H9), the
 * live adapter looks up order and outbound status by PO reference — CS already types the
 * NVF reference into the PO field, so the join key exists in today's process.
 *
 * Write-side (`submit_sample_order`) is not implemented and needs separate approval.
 */

import { SAP_ENABLED } from '../core/env.js';
import { notImplemented } from '../core/errors.js';

class SapPortBase {
  constructor(name, connected) {
    this.name = name;
    this.connected = connected;
  }
}

export class SapStubPort extends SapPortBase {
  constructor() { super('sap-stub', false); }

  async orderStatusByRef() {
    throw notImplemented('SAP is not connected. Customer service records the order number by hand.');
  }

  async outboundStatusByRef() {
    throw notImplemented('SAP is not connected. Customer service records despatch details by hand.');
  }

  async submitSampleOrder() {
    throw notImplemented('Writing orders to SAP is not part of this release.');
  }

  describe() {
    return {
      name: this.name,
      connected: false,
      seam: 'sap',
      state: 'not-connected',
      copyKey: 'seam.sapOff',
      bodyKey: 'seam.sapOffBody',
    };
  }
}

export class SapLivePort extends SapPortBase {
  constructor() { super('sap', true); }

  async orderStatusByRef() {
    throw new Error('SAP_ENABLED is on but the live adapter is not implemented. Run the contract test first.');
  }

  async outboundStatusByRef() {
    throw new Error('SAP_ENABLED is on but the live adapter is not implemented. Run the contract test first.');
  }

  describe() {
    return { name: this.name, connected: true, seam: 'sap', state: 'configured' };
  }
}

export function createSapPort() {
  return SAP_ENABLED ? new SapLivePort() : new SapStubPort();
}
