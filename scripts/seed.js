#!/usr/bin/env node
/**
 * Rebuild the seeded demo state and write it out as a snapshot.
 *
 * The server already hydrates from /seed on boot, so this is not needed to run the app.
 * It exists for two jobs: producing a snapshot file to restore after a restart, and
 * giving a quick readout of what the seed actually produced — which chains resolved,
 * which purposes could not route, what the demo requests are worth.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildTestRepo } from '../server/repos/index.js';
import { inr, usd } from '../shared/format.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const outFlag = args.indexOf('--out');
const outPath = outFlag >= 0 ? args[outFlag + 1] : null;

const store = await buildTestRepo();

console.log('\nMaster data');
for (const dataset of ['PRODUCT', 'CUSTOMER']) {
  const stats = store.datasetStats(dataset);
  console.log(`  ${dataset.padEnd(9)} ${String(stats.active).padStart(6)} active` +
    `${stats.inactive ? `, ${stats.inactive} deactivated` : ''}`);
}

console.log('\nSync runs');
for (const run of store.listSyncRuns({})) {
  const { added, updated, deactivated, rejected } = run.stats;
  console.log(`  ${run.dataset.padEnd(9)} ${run.status.padEnd(9)} ` +
    `+${added} ~${updated} -${deactivated} ✕${rejected}  ${run.filename}`);
}

console.log('\nDemo requests');
const { rows } = store.listRequests({ limit: 50 });
for (const request of rows.sort((a, b) => String(a.ref_no).localeCompare(String(b.ref_no)))) {
  const current = (request.steps || []).find((s) => s.status === 'CURRENT');
  console.log(
    `  ${(request.ref_no || '(draft)').padEnd(18)}` +
    `${request.status.padEnd(14)}` +
    `${inr(request.totals.inr).padStart(16)}  ${usd(request.totals.usd).padStart(11)}  ` +
    `${request.purpose}${current ? `  → ${current.assignee_name}` : ''}`
  );
}

/*
  What is still unconfigured, which is now a much shorter list.

  This used to report the purposes nobody could submit, because each one named approver
  roles and an unnamed role blocked it. Approvers come from the approval matrix alone now,
  so every purpose routes and the only gaps left are the ones CS feels: an order type or a
  sales office still marked TBC, which stops the order being punched rather than approved.
*/
const pending = store.listPurposes('IN')
  .filter((purpose) => purpose.order_type === 'TBC' || purpose.sales_office === 'TBC');
if (pending.length) {
  console.log('\nPurposes with no confirmed SAP mapping (approve fine, CS cannot punch them)');
  for (const purpose of pending) {
    console.log(`  ${purpose.purpose.padEnd(44)} ${purpose.note || ''}`);
  }
}

// Requesters the sheet names but the directory does not, which is the one failure that
// looks like nothing until somebody tries to raise a request for them.
const matrix = store.getMatrix('IN');
const missing = [...new Set((matrix.rows || [])
  .map((row) => row.requester)
  .filter((email) => email && !store.findUser(email)))];
if (missing.length) {
  console.log(`\n${missing.length} requesters in the matrix have no directory account:`);
  for (const email of missing) console.log(`  ${email}`);
}

if (outPath) {
  const target = path.isAbsolute(outPath) ? outPath : path.join(ROOT, outPath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, JSON.stringify(await store.exportSnapshot(), null, 2));
  console.log(`\nSnapshot written to ${path.relative(ROOT, target)}`);
} else {
  console.log('\nPass --out snapshots/demo.json to write a restorable snapshot.');
}

console.log('');
