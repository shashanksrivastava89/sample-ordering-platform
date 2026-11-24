/**
 * Steward console endpoints: uploads, runs, reconciliation, authority, snapshots and
 * platform-authority CRUD.
 *
 * Uploads arrive as base64 in JSON rather than multipart. That avoids a body-parser
 * dependency for one screen, and the steward console is the only uploader.
 */

import { Router, json } from 'express';
import { context, requireCapability } from './context.js';
import { wrap, badRequest, notFound, forbidden, conflict } from '../core/errors.js';
import { applyRun, discardRun, reconciliation } from '../core/sync.js';
import { record } from '../core/audit.js';
import { toCsv } from '../core/csv.js';
import { writeXlsx } from '../core/xlsx.js';
import { MAX_UPLOAD_BYTES } from '../core/env.js';

export function syncRoutes({ requireUser }) {
  const router = Router();
  const steward = [requireUser, requireCapability('master.sync')];
  const manager = [requireUser, requireCapability('master.manage')];

  // --- datasets and history -------------------------------------------------
  router.get('/sync/sources', ...steward, wrap((req, res) => {
    const ctx = req.ctx;
    const sources = ctx.store.listSyncSources(ctx.region);
    // Counted per feed only where there is more than one, so a dataset with a single feed
    // still reports everything it holds — including rows written before feeds were told apart.
    const feedsFor = (dataset) => sources.filter((s) => s.dataset === dataset).length;
    res.json({
      sources: sources.map((source) => ({
        ...source,
        stats: ctx.store.datasetStats(
          source.dataset,
          feedsFor(source.dataset) > 1 ? source.id : null
        ),
      })),
      seam: ctx.providers.master.describe(),
    });
  }));

  router.get('/sync/runs', ...steward, wrap((req, res) => {
    const ctx = req.ctx;
    res.json({
      runs: ctx.store.listSyncRuns({
        region: ctx.region,
        dataset: req.query.dataset || undefined,
        limit: Number(req.query.limit) || 25,
      }),
    });
  }));

  router.get('/sync/runs/:id', ...steward, wrap((req, res) => {
    const ctx = req.ctx;
    const report = reconciliation(ctx.store, req.params.id);
    if (!report) throw notFound('That sync run does not exist.');
    res.json(report);
  }));

  /*
    The steward's upload parses its own body.

    MAX_UPLOAD_BYTES is 10 MB, which is 13.3 MB of base64 — already past the general 12 MB
    parser, so a product file at the documented limit was refused by Express before reaching
    the message that explains the limit. Wrong since the limit was raised for the
    35,000-row master.
  */
  const uploadBody = json({ limit: `${Math.ceil((MAX_UPLOAD_BYTES * 1.4) / 1048576) + 4}mb` });

  // --- upload ---------------------------------------------------------------
  router.post('/sync/upload', uploadBody, ...steward, wrap((req, res) => {
    const ctx = req.ctx;
    const { source_id, filename, content_base64, note } = req.body || {};
    if (!source_id) throw badRequest('Say which dataset this file is for.');
    if (!content_base64) throw badRequest('No file content was received.');

    const source = ctx.store.getSyncSource(source_id);
    if (!source) throw notFound('That dataset does not exist.');
    if (source.authority === 'PLATFORM') {
      throw conflict(
        'This dataset is edited in the platform, so uploads are paused. ' +
        'Switch the source of truth back to Excel upload first.'
      );
    }

    const buffer = Buffer.from(content_base64, 'base64');
    if (buffer.byteLength > MAX_UPLOAD_BYTES) {
      throw badRequest(`That file is larger than the ${Math.round(MAX_UPLOAD_BYTES / 1048576)} MB limit.`);
    }

    let run;
    try {
      run = ctx.providers.master.stage({
        sourceId: source_id,
        filename: filename || 'upload',
        buffer,
        actor: ctx.user,
        note,
      });
    } catch (err) {
      throw badRequest(err.message);
    }
    res.status(201).json({ run: reconciliation(ctx.store, run.id) });
  }));

  router.post('/sync/runs/:id/apply', ...steward, wrap((req, res) => {
    const ctx = req.ctx;
    try {
      applyRun(ctx.store, req.params.id, ctx.user);
    } catch (err) {
      throw conflict(err.message);
    }
    res.json({ run: reconciliation(ctx.store, req.params.id) });
  }));

  router.post('/sync/runs/:id/discard', ...steward, wrap((req, res) => {
    const ctx = req.ctx;
    try {
      discardRun(ctx.store, req.params.id, ctx.user);
    } catch (err) {
      throw conflict(err.message);
    }
    res.json({ run: reconciliation(ctx.store, req.params.id) });
  }));

  // --- authority ------------------------------------------------------------
  /**
   * Move a dataset's source of truth. Typed confirmation is required and the change is
   * audited, because it silently changes who may edit master records everywhere.
   */
  router.put('/sync/sources/:id/authority', ...manager, wrap((req, res) => {
    const ctx = req.ctx;
    const { authority, confirm } = req.body || {};
    if (!['EXTERNAL_EXCEL', 'PLATFORM'].includes(authority)) {
      throw badRequest('Source of truth must be EXTERNAL_EXCEL or PLATFORM.');
    }
    const source = ctx.store.getSyncSource(req.params.id);
    if (!source) throw notFound('That dataset does not exist.');
    if (source.authority === authority) return res.json({ source });

    const expected = authority === 'PLATFORM' ? 'PLATFORM' : 'EXCEL';
    if (String(confirm || '').trim().toUpperCase() !== expected) {
      throw badRequest(`Type ${expected} to confirm this change.`);
    }

    const updated = ctx.store.setSyncSourceAuthority(req.params.id, authority);
    record(ctx.store, {
      region: ctx.region,
      actor: ctx.user.email,
      actor_name: ctx.user.display_name,
      entity: 'SYNC_SOURCE',
      entity_id: req.params.id,
      action: 'AUTHORITY_CHANGED',
      before: { authority: source.authority },
      after: { authority },
    });
    res.json({ source: updated });
  }));

  // --- platform-authority CRUD -----------------------------------------------
  /**
   * In-app editing, allowed only while the dataset's authority is PLATFORM. While Excel
   * is the source of truth these records are a read model and writing to them would be
   * silently overwritten by the next sync.
   */
  router.post('/master/:dataset', ...manager, wrap((req, res) => {
    const ctx = req.ctx;
    const dataset = String(req.params.dataset).toUpperCase();
    if (!['PRODUCT', 'CUSTOMER'].includes(dataset)) throw notFound('Unknown dataset.');

    const source = ctx.store.listSyncSources(ctx.region).find((s) => s.dataset === dataset);
    if (!source) throw notFound('That dataset is not configured.');
    if (source.authority !== 'PLATFORM') {
      throw forbidden(
        'This dataset is maintained in Excel. Change the source of truth before editing records here.'
      );
    }

    const record_ = req.body?.record;
    if (!record_) throw badRequest('No record was supplied.');

    // Composite natural key: customers are identified by code *and* role.
    const keyFields = source.key_fields || [source.key_field];
    const missingKey = keyFields.filter((field) => !record_[field]);
    if (missingKey.length) throw badRequest(`${missingKey.join(' and ')} is needed.`);

    const now = new Date().toISOString();
    const existing = dataset === 'PRODUCT'
      ? ctx.store.getProduct(record_.product_code)
      : ctx.store.getCustomer(record_.customer_code, record_.kind);

    const merged = {
      ...(existing || {}),
      ...record_,
      status: record_.status || existing?.status || 'ACTIVE',
      source_sync: 'PLATFORM',
      synced_at: now,
    };
    if (dataset === 'PRODUCT') ctx.store.putProduct(merged);
    else ctx.store.putCustomer(merged);

    record(ctx.store, {
      region: ctx.region,
      actor: ctx.user.email,
      actor_name: ctx.user.display_name,
      entity_key: keyFields.map((f) => record_[f]).join(' '),
      entity: `MASTER_${dataset}`,
      entity_id: keyFields.map((f) => record_[f]).join(' '),
      action: existing ? 'MASTER_UPDATED' : 'MASTER_CREATED',
      before: existing || null,
      after: merged,
    });
    res.json({ record: merged });
  }));

  /**
   * The dataset as the file it arrived as.
   *
   * The same loop the approval matrix uses, in the same words: export the current state,
   * change what needs changing, upload it back. That only works if what comes out is what
   * the importer accepts, so the columns are the internal names - which every source
   * mapping in seed/sync_sources.json lists first among its aliases.
   *
   * .xlsx is the default because that is the format these files actually arrive in; .csv is
   * offered for anyone who would rather not open Excel.
   */
  function exportRows(store, dataset) {
    if (dataset === 'PRODUCT') return [...store.products.values()];
    return [...store.customers.values()].map((c) => ({
      customer_code: c.customer_code,
      name: c.name,
      ...c.address,
      gst: c.gst,
      pan: c.pan,
      classification: c.classification,
      customer_group: c.customer_group,
      terms_of_payment: c.terms_of_payment,
      kind: c.kind,
      status: c.status,
      synced_at: c.synced_at,
    }));
  }

  /** Flatten to a grid, filling every column on every row so a one-cell edit is safe. */
  function toGrid(rows) {
    const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    const cell = (value) => {
      if (value === null || value === undefined) return '';
      // A multi-valued field - a customer's contact addresses - is written the way the
      // importer coalesces it back: one cell, slash separated.
      if (Array.isArray(value)) return value.join('/');
      if (typeof value === 'object') return JSON.stringify(value);
      return String(value);
    };
    return [headers, ...rows.map((row) => headers.map((h) => cell(row[h])))];
  }

  router.get('/master/:dataset/export.xlsx', ...steward, wrap((req, res) => {
    const ctx = req.ctx;
    const dataset = String(req.params.dataset).toUpperCase();
    if (!['PRODUCT', 'CUSTOMER'].includes(dataset)) throw notFound('Unknown dataset.');

    const grid = toGrid(exportRows(ctx.store, dataset));
    res.setHeader('Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${dataset.toLowerCase()}s.xlsx"`);
    res.send(writeXlsx(grid, { sheetName: dataset === 'PRODUCT' ? 'Products' : 'Customers' }));
  }));

  router.get('/master/:dataset/export.csv', ...steward, wrap((req, res) => {
    const ctx = req.ctx;
    const dataset = String(req.params.dataset).toUpperCase();
    if (!['PRODUCT', 'CUSTOMER'].includes(dataset)) throw notFound('Unknown dataset.');

    const [headers, ...rows] = toGrid(exportRows(ctx.store, dataset));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${dataset.toLowerCase()}s.csv"`);
    res.send(toCsv(
      rows.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]]))),
      headers
    ));
  }));

  // --- snapshots --------------------------------------------------------------
  /**
   * The app holds data in memory, so a restart empties it. Snapshot export/import is how
   * a demo or a pilot survives that until PostgreSQL is provisioned.
   */
  router.get('/snapshot', requireUser, requireCapability('snapshot.manage'), wrap(async (req, res) => {
    const ctx = req.ctx;
    const snapshot = await ctx.store.exportSnapshot();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition',
      `attachment; filename="nvf-snapshot-${snapshot.exported_at.slice(0, 10)}.json"`);
    res.send(JSON.stringify(snapshot, null, 2));
  }));

  /*
    Parses its own body. A snapshot carries the whole product and customer master — UAT's
    real one is 35,000 products and runs past 30 MB — which the API's general 12 MB limit
    refused. server.js steps aside for this path so the limit here is the one that applies.
    Bounded all the same: the body is buffered in memory before it is parsed.
  */
  const snapshotBody = json({ limit: '128mb' });

  router.post('/snapshot/import', snapshotBody, requireUser, requireCapability('snapshot.manage'), wrap((req, res) => {
    const ctx = req.ctx;
    const snapshot = req.body?.snapshot;
    if (!snapshot) throw badRequest('No snapshot was supplied.');
    let result;
    try {
      result = ctx.store.importSnapshot(snapshot);
    } catch (err) {
      throw badRequest(err.message);
    }
    record(ctx.store, {
      region: ctx.region,
      actor: ctx.user.email,
      actor_name: ctx.user.display_name,
      entity: 'SNAPSHOT',
      entity_id: snapshot.exported_at || 'unknown',
      action: 'SNAPSHOT_IMPORTED',
      after: result,
    });
    res.json({ restored: result });
  }));

  return router;
}
