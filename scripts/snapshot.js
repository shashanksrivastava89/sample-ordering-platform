#!/usr/bin/env node
/**
 * Inspect or verify a snapshot file.
 *
 * Because the app holds data in memory until PostgreSQL is provisioned, a snapshot is the
 * only durable artefact a pilot produces. Being able to check one from the command line —
 * before trusting it as a backup — is worth the twenty lines.
 *
 *   node scripts/snapshot.js snapshots/demo.json
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { MemoryRepo } from '../server/repos/memory-repo.js';
import { inr } from '../shared/format.js';
import { STATUS_GROUPS } from '../shared/status-map.js';

const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/snapshot.js <snapshot.json>');
  process.exit(1);
}

const text = await fs.readFile(path.resolve(file), 'utf8');
let snapshot;
try {
  snapshot = JSON.parse(text);
} catch (err) {
  console.error(`${file} is not valid JSON: ${err.message}`);
  process.exit(1);
}

// Load it into a real repo rather than just counting keys — that is the only way to know
// the file would actually restore.
const store = new MemoryRepo();
let restored;
try {
  restored = store.importSnapshot(snapshot);
} catch (err) {
  console.error(`This file cannot be restored: ${err.message}`);
  process.exit(1);
}

console.log(`\n${path.basename(file)}`);
console.log(`  exported     ${snapshot.exported_at}`);
console.log(`  requests     ${restored.requests}`);
console.log(`  products     ${restored.products}`);
console.log(`  customers    ${restored.customers}`);
console.log(`  users        ${store.users.size}`);
console.log(`  audit events ${store.auditEvents.length}`);
console.log(`  mail         ${store.mailMessages.length}`);

const byStatus = {};
let openValue = 0;
for (const request of store.requests.values()) {
  byStatus[request.status] = (byStatus[request.status] || 0) + 1;
  if (STATUS_GROUPS.OPEN.includes(request.status)) openValue += request.totals?.inr || 0;
}
console.log('\n  by status');
for (const [status, count] of Object.entries(byStatus).sort()) {
  console.log(`    ${status.padEnd(16)} ${count}`);
}
console.log(`\n  value in approval  ${inr(openValue)}`);
console.log('\n  Restores cleanly.\n');
