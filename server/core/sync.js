/**
 * Master-data sync pipeline: parse → coalesce → stage → diff → apply → reconcile.
 *
 * Every decision here is written up in docs/master-data-upsert.md. The ones that shape
 * the code most:
 *
 *   Deactivate, never delete. Live requests reference these rows, and a truncated export
 *   must not be able to erase a catalogue.
 *
 *   Nothing is applied until a human says so, and then it is applied atomically. A
 *   half-applied run is worse than a failed one.
 *
 *   Rows that collide on the natural key are coalesced, not rejected. The India customer
 *   extract carries one row per contact, so 150 rows are 134 customers — reading that as
 *   16 duplicates threw away real records and reported problems that did not exist.
 */

import { createHash } from 'node:crypto';
import { parseCsv } from './csv.js';
import { parseXlsx, looksLikeXlsx } from './xlsx.js';
import { toNumber } from '../../shared/format.js';

/** Share of the active set whose deactivation in one run demands a second look. */
const MASS_DEACTIVATION_RATIO = 0.2;

/**
 * One header, in the one form both sides are compared in.
 *
 * Case and surrounding space were already ignored. Space *inside* the header was not, and
 * that is what emptied the price of 35,820 products during the 8 Sep review: the column is
 * headed "List Price 2026 (INR)" in Excel with the text wrapped, so the cell value carries a
 * literal carriage return between "2026" and "(INR)". No alias could ever have matched it,
 * the column resolved to nothing, and a FULL sync wrote null over every price.
 *
 * A header is words. How the person who made the sheet chose to wrap them is not information.
 */
function normaliseHeader(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Resolve each target field to whichever alias the uploaded file actually used. */
function resolveMapping(mapping, headers) {
  const normalised = new Map(headers.map((h) => [normaliseHeader(h), h]));
  const resolved = {};
  const missing = [];
  for (const [field, aliases] of Object.entries(mapping)) {
    const hit = (Array.isArray(aliases) ? aliases : [aliases])
      .map((alias) => normalised.get(normaliseHeader(alias)))
      .find(Boolean);
    if (hit) resolved[field] = hit;
    else missing.push(field);
  }
  return { resolved, missing };
}

/** Trim, and treat an empty string as absent. Keys stay text — leading zeros matter. */
function clean(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

/**
 * A product.
 *
 * No lots. The extract used to be read one row per lot and the lots gathered onto the
 * product, which was a faithful reading of a file that should not have existed: lot numbers
 * belong to inventory that is replenished every fortnight, and Jorja was explicit that they
 * cannot be master data. A stale list of lots is worse than none, because the form then
 * refuses the correct answer.
 */
function buildProduct(values) {
  return {
    product_code: clean(values.product_code),
    description: clean(values.description),
    division: clean(values.division),
    category: clean(values.category),
    list_price_inr: toNumber(values.list_price_inr),
    // What the goods cost Acme, as against what they are listed at. Some purposes route
    // on this rather than on list price (Jorja, 20 Aug) - a free sample has no revenue, so
    // the number that decides how far up the chain it goes is what it costs to give away.
    //
    // Deliberately null rather than 0 when the column is absent, which it is in the file in
    // hand. Zero would read as "costs nothing" and quietly shorten the approval chain; null
    // says the master has not told us, and the policy engine refuses rather than guesses.
    standard_cost_inr: toNumber(values.standard_cost_inr),
  };
}

function buildCustomer(values) {
  return {
    customer_code: clean(values.customer_code),
    // The partner role. One SAP code can be both a sold-to and a ship-to with different
    // addresses, so it is part of the identity, not an attribute.
    kind: clean(values.kind) || clean(values.account_group) || 'STANDARD',
    name: clean(values.name),
    address: {
      name2: clean(values.name2),
      street: clean(values.street),
      city: clean(values.city),
      state: clean(values.state),
      postal_code: clean(values.postal_code),
      country: clean(values.country),
    },
    // Multi-valued: the extract has one row per contact.
    emails: clean(values.email) ? [clean(values.email)] : [],
    gst: clean(values.gst),
    pan: clean(values.pan),
    classification: clean(values.classification),
    customer_group: clean(values.customer_group),
    terms_of_payment: clean(values.terms_of_payment),
    account_group: clean(values.account_group),
  };
}

/*
  Where a mapped field ends up on a stored record.

  Only the ones that are not simply `record[field]`: buildCustomer nests the postal address
  and keeps contacts as a list. Declared beside the builders so the pair can be read together
  — the blanking guard in stageRun is the only reader, and it is wrong the moment these two
  disagree.
*/
const STORED_AT = {
  name2: 'address.name2',
  street: 'address.street',
  city: 'address.city',
  state: 'address.state',
  postal_code: 'address.postal_code',
  country: 'address.country',
  email: 'emails',
};

const BUILDERS = { PRODUCT: buildProduct, CUSTOMER: buildCustomer };

/** Fields compared to decide UPDATED vs UNCHANGED — bookkeeping columns are excluded. */
const COMPARE_IGNORE = new Set(['source_sync', 'synced_at', 'status']);

function differs(existing, next) {
  for (const key of Object.keys(next)) {
    if (COMPARE_IGNORE.has(key)) continue;
    const a = existing?.[key];
    const b = next[key];
    if (typeof a === 'object' || typeof b === 'object') {
      if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) return true;
    } else if ((a ?? null) !== (b ?? null)) {
      return true;
    }
  }
  return false;
}

/** Natural key as a single comparable string. Text throughout. */
function keyOf(record, keyFields) {
  // JSON rather than a delimiter. The obvious choice is a character that cannot appear in
  // the data, and the obvious such character is NUL — which is what this used to be, and
  // which Postgres rejects outright: jsonb accepts every code point except U+0000, so the
  // staged rows carrying these keys could not be stored at all. MemoryRepo never noticed.
  //
  // JSON.stringify is unambiguous for the same reason NUL was ("AB","C" and "A","BC" do
  // not collide), storable, and legible in the reconciliation report where these keys are
  // shown to a human.
  // String() before stringify, because JSON distinguishes 1 from '1' and the old
  // delimiter join did not. A customer code that arrives as a number in one file and a
  // string in the next must still match the record already stored, or the sync deactivates
  // every row and re-adds it.
  return JSON.stringify(keyFields.map((field) => String(record[field] ?? '')));
}

export function checksum(buffer) {
  return createHash('sha256').update(buffer).digest('hex').slice(0, 32);
}

/**
 * Merge rows that share a natural key.
 *
 * Scalars: first non-null wins, and a genuine conflict is recorded rather than rejected —
 * losing a customer over a mistyped city helps nobody. Multi-valued fields collect.
 */
function coalesce(rows, { keyFields, multiFields }) {
  const merged = new Map();

  for (const row of rows) {
    const key = keyOf(row.record, keyFields);
    const existing = merged.get(key);

    if (!existing) {
      merged.set(key, { ...row, conflicts: [], mergedRows: [row.row_no] });
      continue;
    }

    existing.mergedRows.push(row.row_no);

    for (const [field, value] of Object.entries(row.record)) {
      if (multiFields.includes(field)) {
        const combined = new Set([...(existing.record[field] || []), ...(value || [])]);
        existing.record[field] = [...combined];
        continue;
      }
      const held = existing.record[field];
      if (held === null || held === undefined) {
        existing.record[field] = value;
      } else if (value !== null && value !== undefined
          && JSON.stringify(held) !== JSON.stringify(value)) {
        if (!existing.conflicts.includes(field)) existing.conflicts.push(field);
      }
    }
  }

  return [...merged.values()];
}

/**
 * Read an upload and stage it against the current master list.
 * Nothing in the store is modified: the run holds the whole proposed change set.
 */
export function stageRun(store, {
  sourceId, filename, headers, rows, actor, note, mode, contentChecksum,
}) {
  const source = store.getSyncSource(sourceId);
  if (!source) throw new Error(`Unknown sync source "${sourceId}".`);

  const at = new Date().toISOString();
  const extractMode = mode || source.mode || 'FULL';
  const keyFields = source.key_fields || [source.key_field];
  const multiFields = source.multi_fields || [];

  const run = store.createSyncRun({
    source: sourceId,
    region: source.region,
    dataset: source.dataset,
    filename,
    note: note || null,
    mode: extractMode,
    checksum: contentChecksum || null,
    status: 'STAGED',
    at,
    by: actor?.email || null,
    by_name: actor?.display_name || null,
    stats: { added: 0, updated: 0, reactivated: 0, unchanged: 0, deactivated: 0, rejected: 0, coalesced: 0 },
    staging: [],
  });

  const { resolved, missing } = resolveMapping(source.mapping, headers);
  const requiredMissing = (source.required || []).filter((f) => missing.includes(f));

  if (requiredMissing.length) {
    return store.updateSyncRun(run.id, {
      status: 'FAILED',
      error: `The file is missing required columns: ${requiredMissing.join(', ')}. ` +
             `Expected one of ${requiredMissing.map((f) => (source.mapping[f] || []).join(' / ')).join('; ')}.`,
      headers_seen: headers,
      mapping_used: resolved,
    });
  }

  if (!rows.length) {
    // Never read as "deactivate everything".
    return store.updateSyncRun(run.id, {
      status: 'FAILED',
      error: 'The file has a header row but no data rows.',
      headers_seen: headers,
      mapping_used: resolved,
    });
  }

  /*
    A column the file does not have must not empty the one the master does.

    This is what happened to the pricing on 8 Sep, in the middle of the review. The product
    master was re-uploaded from a file whose price header the mapping did not recognise, the
    column resolved to nothing, and a FULL sync wrote null over the list price of all 35,820
    products — silently, because only product_code and description are declared `required`.
    Every price in the demo went blank and the rest of the call was walked with hand-typed
    ones.

    Absent columns are still perfectly legal, which is why they cannot simply be required:
    `standard_cost_inr` is deliberately not in the file in hand and the source says so. What
    is not legal is destroying data that is already there, so the test is on the data and not
    on the declaration — if the master holds values for a field the file cannot supply, the
    run stops and says how many rows were at risk.

    Same principle as the empty-file check above: a sync says what a file contains, never
    what it happens to omit.

    Note what this does not stop: a file that carries the column with every cell empty still
    blanks the field, row by row. That is a legitimate operation — clearing a value has to be
    expressible — and it is one the steward can see in the reconciliation before applying.
    The case worth refusing is the one nobody can see, where the column simply is not there.
  */
  const blanking = missing
    .map((field) => ({
      field,
      rows: store.countPopulated(source.dataset, STORED_AT[field] || field),
    }))
    .filter((entry) => entry.rows > 0);

  if (blanking.length) {
    const one = blanking.length === 1;
    return store.updateSyncRun(run.id, {
      status: 'FAILED',
      error: `This file has no column for ${blanking.map((b) => b.field).join(', ')}. `
        + `Applying it would erase ${blanking.map((b) => `${b.rows} ${b.field}`).join(', ')} `
        + `${one && blanking[0].rows === 1 ? 'value' : 'values'} already on file. `
        + `Add the ${one ? 'column' : 'columns'} — headed `
        + `${blanking.map((b) => (source.mapping[b.field] || []).join(' or ')).join('; ')} `
        + '— or ask for the mapping to be widened to match what this file calls them.',
      headers_seen: headers,
      mapping_used: resolved,
      would_blank: blanking,
    });
  }

  const build = BUILDERS[source.dataset];
  const isProduct = source.dataset === 'PRODUCT';
  const getExisting = isProduct
    ? (record) => store.getProduct(record.product_code)
    : (record) => store.getCustomer(record.customer_code, record.kind);

  const staging = [];
  const stats = { added: 0, updated: 0, reactivated: 0, unchanged: 0, deactivated: 0, rejected: 0, coalesced: 0 };
  const accepted = [];
  const deletions = [];

  // --- read and validate each row -------------------------------------------
  rows.forEach((row, index) => {
    const rowNo = index + 2; // +1 for zero-index, +1 for the header line
    const values = {};
    for (const [field, header] of Object.entries(resolved)) values[field] = row[header];

    const record = build(values);
    const missingKey = keyFields.filter((field) => !record[field]);
    if (missingKey.length) {
      stats.rejected += 1;
      staging.push({ row_no: rowNo, outcome: 'REJECTED', message: `${missingKey.join(' and ')} is empty`, raw: row });
      return;
    }

    const missingRequired = (source.required || []).filter((f) => {
      const v = record[f] ?? values[f];
      return v === null || v === undefined || String(v).trim() === '';
    });
    if (missingRequired.length) {
      stats.rejected += 1;
      staging.push({
        row_no: rowNo, outcome: 'REJECTED', key: keyOf(record, keyFields),
        message: `Empty ${missingRequired.join(', ')}`, raw: row,
      });
      return;
    }

    for (const numericField of source.numeric || []) {
      const raw = values[numericField];
      if (raw !== undefined && raw !== null && String(raw).trim() !== '' && toNumber(raw) === null) {
        stats.rejected += 1;
        staging.push({
          row_no: rowNo, outcome: 'REJECTED', key: keyOf(record, keyFields),
          message: `${numericField} is not a number ("${raw}")`, raw: row,
        });
        return;
      }
    }

    // DELTA files may mark a row for removal instead of carrying its data.
    const opColumn = source.operation_column && row[source.operation_column];
    const operation = clean(opColumn)?.toUpperCase();
    if (extractMode === 'DELTA' && (operation === 'D' || operation === 'X' || operation === 'DELETE')) {
      deletions.push({ row_no: rowNo, record, key: keyOf(record, keyFields) });
      return;
    }

    accepted.push({ row_no: rowNo, record });
  });

  // --- coalesce rows sharing a key ------------------------------------------
  const merged = coalesce(accepted, { keyFields, multiFields });
  stats.coalesced = accepted.length - merged.length;

  // --- diff against the store -----------------------------------------------
  const seenKeys = new Set();

  for (const entry of merged) {
    const { record, conflicts, mergedRows } = entry;
    const key = keyOf(record, keyFields);
    seenKeys.add(key);

    const existing = getExisting(record);
    let outcome;
    if (!existing) outcome = 'ADDED';
    else if (existing.status !== 'ACTIVE') outcome = 'REACTIVATED';
    else if (differs(existing, record)) outcome = 'UPDATED';
    else outcome = 'UNCHANGED';

    stats[outcome.toLowerCase()] += 1;
    staging.push({
      row_no: mergedRows[0],
      merged_rows: mergedRows.length > 1 ? mergedRows : undefined,
      outcome,
      key,
      record,
      before: existing || null,
      message: conflicts.length
        ? `Merged ${mergedRows.length} rows; conflicting ${conflicts.join(', ')} — first row kept`
        : mergedRows.length > 1 ? `Merged ${mergedRows.length} rows` : undefined,
    });
  }

  // --- explicit DELTA deletions ---------------------------------------------
  for (const deletion of deletions) {
    const existing = getExisting(deletion.record);
    if (!existing || existing.status !== 'ACTIVE') continue;
    stats.deactivated += 1;
    staging.push({
      row_no: deletion.row_no, outcome: 'DEACTIVATED', key: deletion.key,
      before: existing, message: 'Marked for deletion in this file',
    });
  }

  /*
    FULL extracts deactivate what they do not mention — within their own feed.

    "Full" means this file is the complete truth for the catalogue it describes, and from
    8 Sep there are two: LSG's 35,828 rows and CDG's 1,052, maintained by different people and
    arriving as different files. Read as the truth for the whole PRODUCT dataset, either one
    would deactivate the other's entire catalogue the moment it was uploaded — silently, since
    deactivated rows simply stop appearing in search.

    So a run only retires rows its own source last wrote. A row nobody has claimed yet stays
    deactivatable, which is the behaviour every existing feed had before there were two.
  */
  let activeCount = 0;
  if (extractMode === 'FULL' && source.deactivate_missing !== false) {
    const map = isProduct ? store.products : store.customers;
    for (const existing of map.values()) {
      if (existing.status !== 'ACTIVE') continue; // already gone; do not report again
      if (existing.source_id && existing.source_id !== source.id) continue; // another feed's
      activeCount += 1;
      if (seenKeys.has(keyOf(existing, keyFields))) continue;
      stats.deactivated += 1;
      staging.push({
        row_no: null, outcome: 'DEACTIVATED', key: keyOf(existing, keyFields),
        before: existing, message: 'Not present in this file',
      });
    }
  }

  // A file that would wipe out a large share of the catalogue is far more likely to be a
  // truncated export than a real change. Stage it, but never let it be a one-click apply.
  const needsReview = activeCount > 0
    && stats.deactivated > Math.max(5, activeCount * MASS_DEACTIVATION_RATIO);

  return store.updateSyncRun(run.id, {
    staging,
    stats,
    status: needsReview ? 'NEEDS_REVIEW' : 'STAGED',
    review_reason: needsReview
      ? `This file would deactivate ${stats.deactivated} of ${activeCount} active records. ` +
        'That usually means a truncated or partial export. Check the file before applying.'
      : null,
    headers_seen: headers,
    mapping_used: resolved,
    unmapped_columns: headers.filter((h) => !Object.values(resolved).includes(h)),
    row_count: rows.length,
    key_fields: keyFields,
  });
}

/**
 * Write a staged run into the master list, atomically.
 *
 * The whole change set is built first and handed to the repository in one call, so a
 * failure part-way through cannot leave the catalogue half-updated.
 */
export function applyRun(store, runId, actor) {
  const run = store.getSyncRun(runId);
  if (!run) throw new Error('Sync run not found.');
  if (run.status === 'APPLIED') throw new Error('This run was already applied.');
  if (run.status === 'FAILED') throw new Error('This run could not be read and cannot be applied.');
  if (run.status === 'DISCARDED') throw new Error('This run was discarded.');
  if (run.status === 'NO_CHANGE') throw new Error('This file matched the previous run; there is nothing to apply.');

  const source = store.getSyncSource(run.source);
  if (source?.authority === 'PLATFORM') {
    throw new Error(
      'This dataset is edited in the platform, so sync runs are paused. ' +
      'Switch the source of truth back to Excel upload before applying.'
    );
  }

  const at = new Date().toISOString();
  const writes = [];
  const deactivations = [];

  for (const staged of run.staging || []) {
    if (['ADDED', 'UPDATED', 'REACTIVATED'].includes(staged.outcome)) {
      writes.push({ ...staged.record, status: 'ACTIVE', synced_at: at, source_sync: run.id });
    } else if (staged.outcome === 'DEACTIVATED') {
      // The record, not the staged key. Sync's key and the repository's map key are two
      // different string formats that happened to coincide for single-field product keys
      // and never did for two-field customer keys — so customer deactivation silently did
      // nothing. Handing over the record lets the repository compute its own key, which is
      // the only one that can be right.
      deactivations.push(staged.before);
    }
  }

  store.applyMasterChanges({
    dataset: run.dataset,
    keyFields: run.key_fields || source?.key_fields || [source?.key_field],
    writes,
    deactivations,
    at,
    runId: run.id,
    sourceId: run.source,
  });

  const applied = store.updateSyncRun(runId, {
    status: 'APPLIED',
    applied_at: at,
    applied_by: actor?.email || null,
    applied_by_name: actor?.display_name || null,
  });

  store.addAudit({
    region: run.region,
    actor: actor?.email || 'system',
    entity: 'SYNC_RUN',
    entity_id: runId,
    action: 'SYNC_APPLIED',
    after: { dataset: run.dataset, stats: run.stats, filename: run.filename, mode: run.mode },
  });

  return applied;
}

export function discardRun(store, runId, actor) {
  const run = store.getSyncRun(runId);
  if (!run) throw new Error('Sync run not found.');
  if (run.status === 'APPLIED') throw new Error('An applied run cannot be discarded.');
  const discarded = store.updateSyncRun(runId, {
    status: 'DISCARDED',
    discarded_at: new Date().toISOString(),
    discarded_by: actor?.email || null,
  });
  store.addAudit({
    region: run.region,
    actor: actor?.email || 'system',
    entity: 'SYNC_RUN',
    entity_id: runId,
    action: 'SYNC_DISCARDED',
    after: { filename: run.filename },
  });
  return discarded;
}

/** Stage (and optionally apply) from CSV/TSV text. Used by the seed loader. */
export function runSyncFromText(store, { sourceId, filename, text, actor, autoApply, note, mode }) {
  const { headers, rows } = parseCsv(text);
  const run = stageRun(store, {
    sourceId, filename, headers, rows, actor, note, mode,
    contentChecksum: checksum(Buffer.from(text, 'utf8')),
  });
  if (run.status === 'FAILED') return run;
  return autoApply ? applyRun(store, run.id, actor) : run;
}

/**
 * Stage from an uploaded file. The format is sniffed from the bytes rather than trusted
 * from the extension, because "export to CSV" in Excel is a rename away from lying.
 *
 * A byte-identical re-upload short-circuits: the analyst replaces the same files weekly
 * and an unchanged one should cost nothing (ERD § 7).
 */
export function runSyncFromBuffer(store, { sourceId, filename, buffer, actor, autoApply, note, mode }) {
  const digest = checksum(buffer);

  const previous = store.listSyncRuns({ dataset: store.getSyncSource(sourceId)?.dataset, limit: 50 })
    .find((run) => run.checksum === digest && run.status === 'APPLIED');

  if (previous) {
    const run = store.createSyncRun({
      source: sourceId,
      region: store.getSyncSource(sourceId)?.region,
      dataset: store.getSyncSource(sourceId)?.dataset,
      filename,
      note: note || null,
      checksum: digest,
      status: 'NO_CHANGE',
      at: new Date().toISOString(),
      by: actor?.email || null,
      by_name: actor?.display_name || null,
      stats: { added: 0, updated: 0, reactivated: 0, unchanged: 0, deactivated: 0, rejected: 0, coalesced: 0 },
      staging: [],
      matched_run: previous.id,
      review_reason: `This file is byte-identical to the run applied on ${previous.applied_at}. Nothing to do.`,
    });
    return run;
  }

  let headers;
  let rows;
  if (looksLikeXlsx(buffer)) {
    ({ headers, rows } = parseXlsx(buffer));
  } else {
    ({ headers, rows } = parseCsv(buffer.toString('utf8')));
  }
  if (!headers.length) throw new Error('The file has no header row.');

  const run = stageRun(store, {
    sourceId, filename, headers, rows, actor, note, mode, contentChecksum: digest,
  });
  if (run.status === 'FAILED') return run;
  return autoApply ? applyRun(store, run.id, actor) : run;
}

/** Reconciliation view: stats, sample rows per outcome, and every rejection. */
export function reconciliation(store, runId, { sampleSize = 50 } = {}) {
  const run = store.getSyncRun(runId);
  if (!run) return null;
  const staging = run.staging || [];
  const byOutcome = {};
  for (const outcome of ['ADDED', 'UPDATED', 'REACTIVATED', 'UNCHANGED', 'DEACTIVATED', 'REJECTED']) {
    const rows = staging.filter((s) => s.outcome === outcome);
    byOutcome[outcome] = {
      count: rows.length,
      // Every rejection is shown; the rest are sampled so the page stays usable at 36k rows.
      rows: outcome === 'REJECTED' ? rows : rows.slice(0, sampleSize),
      truncated: outcome !== 'REJECTED' && rows.length > sampleSize,
    };
  }
  const merges = staging.filter((s) => s.merged_rows);
  const { staging: _omit, ...header } = run;
  return {
    ...header,
    staging_count: staging.length,
    by_outcome: byOutcome,
    merges: { count: merges.length, rows: merges.slice(0, sampleSize) },
  };
}
