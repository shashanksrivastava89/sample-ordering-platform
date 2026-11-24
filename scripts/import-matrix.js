#!/usr/bin/env node
/**
 * Turn the approval-matrix workbook into seed/approval_matrix.json.
 *
 * The same parser the upload route uses, run offline so the checked-in seed and a sheet
 * uploaded at runtime can never disagree about what the file means.
 *
 *   node scripts/import-matrix.js Approval_Matrix_India.xlsx [--region IN] [--out seed/approval_matrix.json]
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseMatrixSheet, peopleIn } from '../server/core/matrix-import.js';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? fallback : args[at + 1];
};

if (!file) {
  console.error('usage: node scripts/import-matrix.js <sheet.xlsx> [--region IN] [--out path]');
  process.exit(1);
}

const region = flag('region', 'IN');
const out = flag('out', 'seed/approval_matrix.json');

const buffer = readFileSync(file);
let matrix = parseMatrixSheet(buffer, { region });

matrix.source = {
  file: file.replace(/\\/g, '/').split('/').pop(),
  imported_by: 'scripts/import-matrix.js',
  // No timestamp: it would churn the seed on every run and land a moving value in the
  // snapshot files ADC compares.
  note: 'Generated from the agreed workbook format. Re-run after each sheet update, or '
    + 'upload the sheet in Admin › Approval matrix to stage it at runtime.',
};

writeFileSync(out, `${JSON.stringify(matrix, null, 2)}\n`);

const people = peopleIn(matrix.rows);
console.log(`${out}`);
console.log(`  ${matrix.rows.length} rows · ${matrix.levels.length} levels · ${people.length} people`);
console.log(`  groups: ${matrix.stats.groups.join(', ')}`);
console.log(`  zones:  ${matrix.stats.zones.join(', ')}`);
for (const level of matrix.levels) {
  const scope = level.band.label ? `${level.band.label} → from $${level.applies_from_usd}` : 'every request';
  console.log(`  ${level.code.padEnd(4)} ${level.title.padEnd(20)} ${level.kind.padEnd(9)} ${scope}`);
}
if (matrix.warnings.length) {
  console.log(`  ${matrix.warnings.length} warning(s):`);
  // Not every warning is about one row - a renamed header and a count of red cells are
  // about the sheet - so the prefix is only printed when there is a row to point at.
  for (const w of matrix.warnings) {
    console.log(w.sheet_row ? `    row ${w.sheet_row}: ${w.message}` : `    ${w.message}`);
  }
}
