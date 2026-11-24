/**
 * MasterSource port — where product and customer master data comes from.
 *
 * v1 is a manual upload in the steward console, running the full staged → diff → apply →
 * reconcile pipeline. The dormant adapter watches a shared OneDrive folder on a schedule
 * and feeds the *same* pipeline, so switching from "someone remembers to upload it" to
 * "it happens weekly" changes the trigger and nothing else.
 */

import { runSyncFromBuffer } from '../core/sync.js';

export class UploadMasterSource {
  constructor(store) {
    this.store = store;
    this.name = 'manual-upload';
  }

  /** Stage an uploaded file. Applying it stays a separate, human decision. */
  stage({ sourceId, filename, buffer, actor, note }) {
    return runSyncFromBuffer(this.store, { sourceId, filename, buffer, actor, note, autoApply: false });
  }

  describe() {
    return {
      name: this.name,
      seam: 'master',
      state: 'stub',
      copyKey: 'seam.syncManual',
      bodyKey: 'seam.syncManualBody',
    };
  }
}

/**
 * Graph drive watcher — dormant until OneDrive Files.Read consent is granted
 * (checkpoint H9). The folder path is configuration, not source.
 */
export class OneDriveMasterSource {
  constructor(store) {
    this.store = store;
    this.name = 'onedrive-watcher';
  }

  async poll() {
    throw new Error(
      'The OneDrive watcher needs Graph Files.Read consent and a configured folder path (checkpoint H9).'
    );
  }

  describe() {
    return { name: this.name, seam: 'master', state: 'not-connected' };
  }
}

export function createMasterSource(store) {
  return new UploadMasterSource(store);
}
