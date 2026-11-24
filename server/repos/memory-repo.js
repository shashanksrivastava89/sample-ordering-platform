/**
 * MemoryRepo — the v1 persistence adapter.
 *
 * App Service's filesystem is ephemeral and no database is provisioned yet, so the store
 * lives in process memory, hydrated from /seed on boot. That is a real constraint, not a
 * shortcut: the steward console exposes snapshot export/import so a demo survives a
 * restart, and the UI says plainly that data is held in memory.
 *
 * PostgresRepo implements this same surface. Keep every method here shaped so it can be
 * a single SQL statement on the other side — no callbacks into business logic, no
 * cross-collection joins that a query could not express.
 *
 * Reads return structured clones. Callers mutate what they get back constantly (the draft
 * editor especially), and shared references would let one request corrupt another's view.
 */

import { ids } from '../core/ids.js';
import { STALE_AFTER_DAYS } from '../core/env.js';
import { purposeInDivision } from '../../shared/divisions.js';

/**
 * Roles that can hold an approval step.
 *
 * CSR is not among them on purpose: customer service are told when approval completes and
 * approve nothing, so a sheet naming a CSR as an approver is a mistake worth catching.
 */
const APPROVER_ROLES = new Set([
  'APPROVER', 'SALES_ADMIN', 'REGION_ADMIN', 'PLATFORM_ADMIN', 'SUPER_APPROVER',
]);

/** A matrix with nothing in it. Named so the empty shape is stated in one place. */
const EMPTY_MATRIX = () => ({
  levels: [],
  informed: [],
  band_interpretation: null,
  band_ceiling_usd: null,
  columns: [],
  source: null,
  stats: null,
  warnings: [],
  bands: [],
  notes: [],
  sales_admin: null,
  sales_admin_note: null,
  rows: [],
});

const clone = (value) => (value === undefined ? undefined : structuredClone(value));

export class MemoryRepo {
  constructor() {
    this.regions = [];
    this.users = new Map();          // email → user
    this.purposes = [];              // PURPOSE_CONFIG rows
    this.matrix = EMPTY_MATRIX();
    this.divisions = [];
    this.fxRates = [];
    this.numberSeries = [];
    this.flags = [];
    this.syncSources = [];
    this.formTemplates = [];

    this.products = new Map();       // product_code → MASTER_PRODUCT
    // Keyed by "customer_code kind": one SAP code can exist as both a sold-to and a
    // ship-to with different addresses, so the role is part of the identity.
    this.customers = new Map();

    this.requests = new Map();       // id → REQUEST (lines/steps embedded, attachment metadata)
    this.refIndex = new Map();       // ref_no → id
    this.tokenIndex = new Map();     // action_token_hash → {requestId, seq}
    // attachment_id → base64. Beside the requests rather than inside them; see
    // readAttachmentBytes for why a 50 MB file cannot live in the document.
    this.attachmentBytes = new Map();

    this.auditEvents = [];
    this.mailMessages = [];
    this.syncRuns = new Map();       // id → SYNC_RUN (+ staging rows)
    this.stagedConfig = new Map();   // region → staged admin changes

    this.hydratedAt = null;
  }

  kind() { return 'MemoryRepo (in-process, hydrated from /seed)'; }
  isPersistent() { return false; }

  // --- directory ----------------------------------------------------------

  loadUsers(list) {
    for (const u of list) {
      this.users.set(u.email.toLowerCase(), {
        email: u.email,
        display_name: u.display_name,
        function: u.function ?? null,
        theme_pref: u.theme_pref || 'system',
        roles: u.roles || [],
        active: u.active !== false,
      });
    }
  }

  findUser(email) {
    if (!email) return null;
    return clone(this.users.get(String(email).toLowerCase())) || null;
  }

  /** Directory lookup by display name — the approval matrix stores names, not emails. */
  findUserByName(displayName) {
    if (!displayName) return null;
    const target = String(displayName).trim().toLowerCase();
    for (const user of this.users.values()) {
      if (user.display_name.trim().toLowerCase() === target) return clone(user);
    }
    return null;
  }

  listUsers({ region, role } = {}) {
    let out = [...this.users.values()];
    if (region) out = out.filter((u) => u.roles.some((r) => r.region === region));
    if (role) out = out.filter((u) => u.roles.some((r) => r.role === role));
    return clone(out.sort((a, b) => a.display_name.localeCompare(b.display_name)));
  }

  upsertUser(user) {
    const key = user.email.toLowerCase();
    const existing = this.users.get(key) || {};
    const merged = { ...existing, ...user, email: user.email };
    this.users.set(key, merged);
    return clone(merged);
  }

  rolesFor(email, region) {
    const user = this.users.get(String(email || '').toLowerCase());
    if (!user) return [];
    return user.roles.filter((r) => !region || r.region === region).map((r) => r.role);
  }

  setThemePref(email, pref) {
    const user = this.users.get(String(email || '').toLowerCase());
    if (!user) return null;
    user.theme_pref = pref;
    return clone(user);
  }

  /** Whose shoes the dev identity stub starts in. A requester — the busiest persona. */
  getDefaultDevUserEmail() {
    for (const user of this.users.values()) {
      if (user.roles.some((r) => r.role === 'REQUESTER')) return user.email;
    }
    return this.users.values().next().value?.email || null;
  }

  // --- regional configuration ---------------------------------------------

  listRegions() { return clone(this.regions); }
  getRegion(code) { return clone(this.regions.find((r) => r.code === code)) || null; }

  /**
   * Merge a patch into one region record.
   *
   * Today this carries exactly one editable setting — `approval_basis`, which decides
   * whether the approval band is read off list price or standard cost for every request in
   * the region. It is merged rather than replaced so that adding the next regional setting
   * does not mean remembering to resend the currency.
   */
  setRegion(code, patch) {
    const at = this.regions.findIndex((r) => r.code === code);
    if (at === -1) return null;
    this.regions[at] = { ...this.regions[at], ...patch, code };
    return clone(this.regions[at]);
  }

  /**
   * @param {string} region
   * @param {string} [division] only the purposes belonging to this division
   */
  listPurposesFor(region, division) {
    return this.listPurposes(region).filter((p) => purposeInDivision(p, division));
  }

  listPurposes(region) {
    return clone(this.purposes.filter((p) => !region || p.region === region));
  }

  getPurpose(region, purpose) {
    return clone(this.purposes.find((p) => p.region === region && p.purpose === purpose)) || null;
  }

  setPurposes(region, purposes) {
    this.purposes = this.purposes.filter((p) => p.region !== region)
      .concat(purposes.map((p) => ({ ...p, region })));
    return this.listPurposes(region);
  }

  // --- divisions ----------------------------------------------------------

  setDivisions(region, divisions) {
    this.divisions = (divisions || []).map((d) => ({ ...d, region: d.region || region }));
    return this.listDivisions(region);
  }

  listDivisions(region) {
    return clone(this.divisions.filter((d) => !region || d.region === region));
  }

  getDivision(region, code) {
    return clone(this.divisions.find(
      (d) => (!region || d.region === region) && d.code === String(code || '').toUpperCase()
    )) || null;
  }

  /**
   * Which divisions this person raises requests for.
   *
   * Read from their approval-matrix rows: the matrix is the record of who approves for
   * whom, so it already knows which part of the business someone sits in. Nobody has to
   * maintain a second list, and a person who genuinely works across both shows up in both.
   */
  divisionsForUser(region, email) {
    const target = String(email || '').trim().toLowerCase();
    const codes = new Set();
    for (const row of this.matrix.rows) {
      if (row.region && row.region !== region) continue;
      if (String(row.requester || '').trim().toLowerCase() !== target) continue;
      if (row.group) codes.add(String(row.group).toUpperCase());
    }
    return [...codes];
  }

  /**
   * @param {string} region
   * @param {string} [division] restrict to that division's rows
   *
   * The shape is the imported sheet's: `levels` declares the chain and its bands, `informed`
   * the customer-service columns, and each row carries a cell per level. Filtering by
   * division filters rows only — the levels are the sheet's and are the same for everyone,
   * which is what lets one row say "N/A" where another names somebody.
   */
  getMatrix(region, division) {
    const code = division ? String(division).toUpperCase() : null;
    const divisionRecord = code ? this.getDivision(region, code) : null;
    return clone({
      levels: this.matrix.levels,
      informed: this.matrix.informed,
      band_interpretation: this.matrix.band_interpretation,
      band_ceiling_usd: this.matrix.band_ceiling_usd,
      columns: this.matrix.columns,
      source: this.matrix.source,
      stats: this.matrix.stats,
      warnings: this.matrix.warnings,
      // Legacy fields, still read by the reporting views and the older seed shape.
      bands: this.matrix.bands,
      notes: this.matrix.notes,
      sales_admin: (divisionRecord ? divisionRecord.sales_admin : this.matrix.sales_admin) || null,
      sales_admin_note: this.matrix.sales_admin_note || null,
      division: code,
      rows: this.matrix.rows.filter(
        (r) => (!region || r.region === region || !r.region)
          && (!code || String(r.group || '').toUpperCase() === code)
      ),
    });
  }

  setMatrix(region, matrix) {
    const keep = (next, held) => (next === undefined ? held : next);
    this.matrix = {
      levels: keep(matrix.levels, this.matrix.levels) || [],
      informed: keep(matrix.informed, this.matrix.informed) || [],
      band_interpretation: keep(matrix.band_interpretation, this.matrix.band_interpretation) || null,
      band_ceiling_usd: keep(matrix.band_ceiling_usd, this.matrix.band_ceiling_usd) ?? null,
      columns: keep(matrix.columns, this.matrix.columns) || [],
      source: keep(matrix.source, this.matrix.source) || null,
      stats: keep(matrix.stats, this.matrix.stats) || null,
      warnings: keep(matrix.warnings, this.matrix.warnings) || [],
      bands: keep(matrix.bands, this.matrix.bands) || [],
      notes: keep(matrix.notes, this.matrix.notes) || [],
      // `undefined` means "not in this payload, keep it"; an explicit null clears it.
      sales_admin: matrix.sales_admin === undefined ? this.matrix.sales_admin : (matrix.sales_admin || null),
      sales_admin_note: matrix.sales_admin_note === undefined
        ? this.matrix.sales_admin_note
        : (matrix.sales_admin_note || null),
      rows: (matrix.rows || []).map((r) => ({ ...r, region: r.region || region })),
    };
    return this.getMatrix(region);
  }

  /** Matrix row for a requester, matched on the display name the sheet was authored with. */
  /**
   * @param {string} region
   * @param {string} displayName
   * @param {string} [division] when given, only that division's rows are considered — a
   *   person with a row in one division must not inherit an approval chain in another.
   */
  /**
   * Every lane a requester has, in sheet order.
   *
   * Keyed on their address, which is what the sheet carries. It used to be the display name,
   * and that was always one shared name away from routing somebody else's approvals — the
   * business moved the sheet to addresses for exactly that reason.
   *
   * One person can have several lanes: the sheet gives them a row each. They are merged into
   * one path by level when a request is raised (see policy.js).
   */
  /**
   * Does this account hold a role that can approve something?
   *
   * Asked when a sheet is uploaded, so that "Gogan has left and her replacement has no
   * access yet" is caught at the moment somebody can still fix it — rather than becoming a
   * request that cannot move, discovered by whoever raised it.
   */
  canApprove(email) {
    const user = this.findUser(email);
    if (!user) return false;
    const roles = (user.roles || []).map((r) => r.role);
    return roles.some((role) => APPROVER_ROLES.has(role));
  }

  findMatrixLanes(region, email, division) {
    const target = String(email || '').trim().toLowerCase();
    const code = division ? String(division).toUpperCase() : null;
    return clone(this.matrix.rows.filter(
      (r) => (!r.region || r.region === region)
        && (!code || String(r.group || '').toUpperCase() === code)
        && String(r.requester || '').trim().toLowerCase() === target
    ).sort((a, b) => (a.lane ?? 0) - (b.lane ?? 0)));
  }

  /**
   * The first lane, for callers that only need to know whether the person is in the sheet.
   * Anything deciding who approves should use findMatrixLanes — one lane is not the answer.
   */
  findMatrixRow(region, email, division) {
    return this.findMatrixLanes(region, email, division)[0] || null;
  }

  getFxRate(region, from = 'INR', to = 'USD') {
    const matches = this.fxRates
      .filter((r) => r.region === region && r.from === from && r.to === to)
      .sort((a, b) => String(b.effective_date).localeCompare(String(a.effective_date)));
    return clone(matches[0]) || null;
  }

  setFxRate(region, rate) {
    this.fxRates = this.fxRates.filter(
      (r) => !(r.region === region && r.from === rate.from && r.to === rate.to
        && r.effective_date === rate.effective_date)
    );
    this.fxRates.push({ ...rate, region });
    return this.getFxRate(region, rate.from, rate.to);
  }

  listFlags(region) { return clone(this.flags.filter((f) => !region || f.region === region)); }

  getFlag(region, key) {
    const flag = this.flags.find((f) => f.region === region && f.key === key);
    return flag ? clone(flag) : null;
  }

  flagValue(region, key, fallback = false) {
    const flag = this.flags.find((f) => f.region === region && f.key === key);
    return flag ? flag.value : fallback;
  }

  setFlag(region, key, value) {
    const flag = this.flags.find((f) => f.region === region && f.key === key);
    if (!flag) return null;
    flag.value = value;
    return clone(flag);
  }

  // --- numbering ----------------------------------------------------------

  getNumberSeries(region, type) {
    return clone(this.numberSeries.find((s) => s.region === region && s.type === type)) || null;
  }

  /**
   * Reserve the next sequence number. Single-process today, so a read-modify-write is
   * safe; PostgresRepo replaces this with a sequence or SELECT … FOR UPDATE.
   */
  takeNextSeq(region, type) {
    const series = this.numberSeries.find((s) => s.region === region && s.type === type);
    if (!series) return null;
    const seq = series.next_seq;
    series.next_seq += 1;
    return { ...series, seq };
  }

  peekNextSeq(region, type) {
    const series = this.numberSeries.find((s) => s.region === region && s.type === type);
    return series ? { ...series, seq: series.next_seq } : null;
  }

  // --- form templates -----------------------------------------------------

  listTemplates(region, requestType) {
    return clone(this.formTemplates.filter(
      (t) => t.region === region && (!requestType || t.request_type === requestType)
    ));
  }

  getPublishedTemplate(region, requestType) {
    const published = this.formTemplates
      .filter((t) => t.region === region && t.request_type === requestType && t.status === 'PUBLISHED')
      .sort((a, b) => b.version - a.version);
    return clone(published[0]) || null;
  }

  getTemplate(region, requestType, version) {
    return clone(this.formTemplates.find(
      (t) => t.region === region && t.request_type === requestType && t.version === version
    )) || null;
  }

  upsertTemplate(template) {
    const idx = this.formTemplates.findIndex(
      (t) => t.region === template.region && t.request_type === template.request_type
        && t.version === template.version
    );
    if (idx >= 0) this.formTemplates[idx] = { ...this.formTemplates[idx], ...template };
    else this.formTemplates.push({ ...template });
    return this.getTemplate(template.region, template.request_type, template.version);
  }

  // --- master data --------------------------------------------------------

  getProduct(code) { return clone(this.products.get(String(code ?? '').trim())) || null; }

  /**
   * How many master rows already hold a value at one path.
   *
   * Asked once per upload, by the guard that refuses a file which would blank a column it
   * has no header for — see stageRun in core/sync.js. A scan of a map already in memory,
   * which is why it can be a plain count rather than an index.
   *
   * Dotted paths and lists are both real here: a customer's postal address is nested and
   * its contacts are an array, so `address.city` and `emails` are the shapes to answer for.
   */
  countPopulated(dataset, path) {
    const rows = dataset === 'PRODUCT' ? this.products.values() : this.customers.values();
    const parts = String(path).split('.');
    let n = 0;
    for (const row of rows) {
      const value = parts.reduce((node, part) => (node == null ? node : node[part]), row);
      if (Array.isArray(value) ? value.length > 0 : !(value === null || value === undefined || String(value).trim() === '')) {
        n += 1;
      }
    }
    return n;
  }

  /**
   * @param {string} code
   * @param {string} [kind] omit to take whichever role is active — requests reference a
   *   customer by code alone, and the ship-to role is the one they mean.
   */
  getCustomer(code, kind) {
    const cleanCode = String(code ?? '').trim();
    if (!cleanCode) return null;
    if (kind) return clone(this.customers.get(MemoryRepo.customerKey({ customer_code: cleanCode, kind }))) || null;

    let fallback = null;
    for (const customer of this.customers.values()) {
      if (customer.customer_code !== cleanCode) continue;
      if (customer.status === 'ACTIVE') return clone(customer);
      fallback = fallback || customer;
    }
    return clone(fallback) || null;
  }

  searchProducts(query, { limit = 25, includeInactive = false } = {}) {
    const q = String(query || '').trim().toLowerCase();
    const out = [];
    for (const product of this.products.values()) {
      if (!includeInactive && product.status !== 'ACTIVE') continue;
      if (q) {
        // Code or description. Lot used to be searchable too, back when the master carried
        // lots — it cannot, so it does not.
        const hay = `${product.product_code} ${product.description}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push(product);
      if (out.length >= limit * 4) break; // bounded scan; the real list is ~36k rows
    }
    out.sort((a, b) => {
      const aExact = a.product_code.toLowerCase() === q ? 0 : 1;
      const bExact = b.product_code.toLowerCase() === q ? 0 : 1;
      return aExact - bExact || a.product_code.localeCompare(b.product_code);
    });
    return clone(out.slice(0, limit));
  }

  searchCustomers(query, { limit = 25, kind = null, includeInactive = false } = {}) {
    const q = String(query || '').trim().toLowerCase();
    const out = [];
    for (const customer of this.customers.values()) {
      if (!includeInactive && customer.status !== 'ACTIVE') continue;
      if (kind && customer.kind !== kind) continue;
      if (q) {
        const hay = `${customer.customer_code} ${customer.name} ${customer.address?.city || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push(customer);
      if (out.length >= limit * 4) break;
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return clone(out.slice(0, limit));
  }

  /**
   * A customer's key.
   *
   * One SAP account can be both a sold-to and a ship-to with different addresses, so the
   * partner role is part of the identity rather than an attribute. Written once, here,
   * because the cost of two places disagreeing about it is a lookup that silently misses —
   * which is exactly what a snapshot restore used to do.
   */
  static customerKey(customer) {
    return `${customer.customer_code} ${customer.kind || 'STANDARD'}`;
  }

  // Both return the stored record. PostgresRepo overrides these to queue a write and reads
  // the return value to build it, so returning nothing here breaks the adapter rather than
  // this class — the kind of coupling that only shows up on the write path.
  putProduct(product) {
    this.products.set(product.product_code, product);
    return product;
  }

  putCustomer(customer) {
    this.customers.set(MemoryRepo.customerKey(customer), customer);
    return customer;
  }

  /**
   * Apply a whole sync change set atomically.
   *
   * The next state is built in a scratch map and swapped in at the end, so a failure
   * part-way through leaves the live catalogue exactly as it was. PostgresRepo gets the
   * same guarantee from a transaction.
   */
  applyMasterChanges({ dataset, keyFields, writes, deactivations, at, runId, sourceId }) {
    const live = dataset === 'PRODUCT' ? this.products : this.customers;
    const next = new Map(live);
    const keyOf = (record) => keyFields.map((field) => record[field] ?? '').join(' ');

    for (const record of writes) {
      // `source_id` as well as the run: which feed owns a row decides whether the next FULL
      // extract from a *different* feed may retire it. See the deactivation block in sync.js.
      next.set(keyOf(record), {
        ...record, status: 'ACTIVE', synced_at: at, source_sync: runId, source_id: sourceId || null,
      });
    }
    // Keyed here, by the same function that keys the writes. A caller passing a key in
    // some other format is how customer deactivation quietly stopped working.
    for (const record of deactivations) {
      if (!record) continue;
      const key = keyOf(record);
      const existing = next.get(key);
      if (existing) {
        next.set(key, { ...existing, status: 'DEACTIVATED', synced_at: at, source_sync: runId });
      }
    }

    if (dataset === 'PRODUCT') this.products = next;
    else this.customers = next;
    return { written: writes.length, deactivated: deactivations.length };
  }

/**
   * Counts and freshness drive the badges shown wherever master values appear.
   *
   * `sourceId` narrows them to one feed. A dataset can have more than one from 8 Sep — LSG's
   * catalogue and CDG's are separate files maintained by separate people — and counting both
   * cards from the dataset made them identical twins showing the same 36,870 rows, which is
   * what they looked like on screen and told nobody anything.
   *
   * Rows no feed has claimed are counted separately rather than dropped. They are what a
   * dataset held before feeds were distinguishable, and quietly leaving them out of every
   * card is how a total stops adding up with nobody noticing.
   */
  datasetStats(dataset, sourceId = null) {
    const map = dataset === 'PRODUCT' ? this.products : this.customers;
    let active = 0;
    let latest = null;
    let total = 0;
    let unclaimed = 0;
    for (const row of map.values()) {
      if (sourceId) {
        if (!row.source_id) { unclaimed += 1; continue; }
        if (row.source_id !== sourceId) continue;
      }
      total += 1;
      if (row.status === 'ACTIVE') active += 1;
      if (row.synced_at && (!latest || row.synced_at > latest)) latest = row.synced_at;
    }
    const ageDays = latest ? Math.floor((Date.now() - new Date(latest).getTime()) / 86400000) : null;
    return {
      dataset,
      source_id: sourceId,
      total: sourceId ? total : map.size,
      active,
      inactive: (sourceId ? total : map.size) - active,
      unclaimed: sourceId ? unclaimed : 0,
      synced_at: latest,
      stale: ageDays !== null && ageDays > STALE_AFTER_DAYS,
      age_days: ageDays,
    };
  }

  listSyncSources(region) {
    return clone(this.syncSources.filter((s) => !region || s.region === region));
  }

  getSyncSource(id) { return clone(this.syncSources.find((s) => s.id === id)) || null; }

  setSyncSourceAuthority(id, authority) {
    const source = this.syncSources.find((s) => s.id === id);
    if (!source) return null;
    source.authority = authority;
    return clone(source);
  }

  // --- sync runs ----------------------------------------------------------

  createSyncRun(run) {
    const record = { id: ids.syncRun(), staging: [], ...run };
    this.syncRuns.set(record.id, record);
    return clone(record);
  }

  getSyncRun(id) { return clone(this.syncRuns.get(id)) || null; }

  updateSyncRun(id, patch) {
    const run = this.syncRuns.get(id);
    if (!run) return null;
    Object.assign(run, patch);
    return clone(run);
  }

  listSyncRuns({ region, dataset, limit = 25 } = {}) {
    let out = [...this.syncRuns.values()];
    if (region) out = out.filter((r) => r.region === region);
    if (dataset) out = out.filter((r) => r.dataset === dataset);
    out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    // Staging rows can be tens of thousands; the list view never needs them.
    return clone(out.slice(0, limit).map(({ staging, ...rest }) => ({
      ...rest,
      staging_count: staging?.length || 0,
    })));
  }

  // --- requests -----------------------------------------------------------

  createRequest(request) {
    const record = {
      id: request.id || ids.request(),
      lines: [],
      steps: [],
      attachments: [],
      closure: null,
      ...request,
    };
    this.requests.set(record.id, record);
    if (record.ref_no) this.refIndex.set(record.ref_no, record.id);
    return clone(record);
  }

  getRequest(id) { return clone(this.requests.get(id)) || null; }

  // --- attachment bytes -----------------------------------------------------

  /*
    Why the bytes are not in the request document.

    They were, base64 inline, and at 5 MB a file that was survivable. At 50 MB it is not:
    PostgresRepo reads every request document into memory at boot to build its projection, so
    ten files on one request would turn a slow start into an out-of-memory crash, and every
    save of that request would rewrite all of them. The document keeps the metadata — which
    is what lists, cards, mails and the audit trail actually read — and the bytes are fetched
    by id, only by the two callers that genuinely need them: a download and an outgoing mail.

    Deliberately async, even here where the answer is in a Map. PostgresRepo answers the same
    question with a query and does not cache the result, which is the whole point.
  */
  putAttachmentBytes(attachmentId, base64) {
    this.attachmentBytes.set(attachmentId, base64);
  }

  async readAttachmentBytes(attachmentId) {
    return this.attachmentBytes.get(attachmentId) || null;
  }

  dropAttachmentBytes(attachmentId) {
    this.attachmentBytes.delete(attachmentId);
  }

  getRequestByRef(refNo) {
    const id = this.refIndex.get(refNo);
    return id ? this.getRequest(id) : null;
  }

  /**
   * Replace a request wholesale. Callers read, mutate their clone, then save — which is
   * also exactly how the Postgres adapter will write, so behaviour stays identical.
   */
  saveRequest(request) {
    const existing = this.requests.get(request.id);
    if (!existing) return null;
    const record = structuredClone(request);
    record.updated_at = new Date().toISOString();

    /*
      An attachment removed from the request takes its bytes with it.

      Done here rather than in removeAttachment because this is the one place every write
      passes through, and customer service replacing an invoice on an approved request is a
      remove and an add that never calls removeAttachment.
    */
    const kept = new Set((record.attachments || []).map((a) => a.id));
    for (const attachment of existing.attachments || []) {
      if (!kept.has(attachment.id)) this.dropAttachmentBytes(attachment.id);
    }

    this.requests.set(record.id, record);
    if (record.ref_no) this.refIndex.set(record.ref_no, record.id);
    this.reindexTokens(record);
    return clone(record);
  }

  deleteRequest(id) {
    const record = this.requests.get(id);
    if (!record) return false;
    if (record.ref_no) this.refIndex.delete(record.ref_no);
    for (const attachment of record.attachments || []) this.dropAttachmentBytes(attachment.id);
    for (const step of record.steps || []) {
      for (const entry of step.action_tokens || []) this.tokenIndex.delete(entry.hash);
    }
    this.requests.delete(id);
    return true;
  }

  /** Rebuild this request's slice of the token index. Steps may hold several live tokens. */
  reindexTokens(request) {
    for (const [hash, ref] of this.tokenIndex) {
      if (ref.requestId === request.id) this.tokenIndex.delete(hash);
    }
    for (const step of request.steps || []) {
      for (const entry of step.action_tokens || []) {
        this.tokenIndex.set(entry.hash, { requestId: request.id, seq: step.seq });
      }
    }
    // Customer-service tokens hang on the request, not a step. Steps are numbered from 1,
    // so 0 is free to mean "no step" — and the Postgres index column is NOT NULL, so a
    // sentinel it has to be rather than a null.
    for (const entry of request.cs_tokens || []) {
      this.tokenIndex.set(entry.hash, { requestId: request.id, seq: 0, cs: true });
    }
  }

  findByActionToken(tokenHash) {
    const ref = this.tokenIndex.get(tokenHash);
    if (!ref) return null;
    const request = this.getRequest(ref.requestId);
    if (!request) return null;
    if (ref.cs || ref.seq === 0) return { request, step: null, cs: true };
    const step = request.steps.find((s) => s.seq === ref.seq);
    return step ? { request, step } : null;
  }

  /**
   * @param {object} filter
   *   region, status (string|string[]), createdBy, requester, assignee (current step),
   *   purpose, q (free text over ref/purpose/requester/product), limit, offset
   */
  listRequests(filter = {}) {
    const {
      region, status, createdBy, requester, assignee, decidedBy, informedEmail, csHandled, purpose, q,
      limit = 100, offset = 0,
    } = filter;
    const statuses = status ? (Array.isArray(status) ? status : [status]) : null;
    const needle = String(q || '').trim().toLowerCase();

    let out = [...this.requests.values()];
    if (region) out = out.filter((r) => r.region === region);
    if (statuses) out = out.filter((r) => statuses.includes(r.status));
    if (createdBy) out = out.filter((r) => eq(r.created_by, createdBy));
    if (requester) out = out.filter((r) => eq(r.requester_email, requester));
    if (purpose) out = out.filter((r) => r.purpose === purpose);
    if (assignee) {
      out = out.filter((r) => (r.steps || []).some(
        (s) => s.status === 'CURRENT' && eq(s.assignee_email, assignee)
      ));
    }
    if (decidedBy) {
      /*
        Anything this person has already acted on — approved, rejected or sent back. An
        approver's own record of what they signed off, which they had no way to see.

        Earlier rounds count. Somebody who approved round 1 and was then asked again did the
        work twice, and a list of "what I decided" that quietly drops the first one is worse
        than no list: it reads as though the decision never happened.
      */
      const acted = (steps) => (steps || []).some(
        (s) => eq(s.acted_by, decidedBy)
          && ['APPROVED', 'REJECTED', 'RETURNED'].includes(s.status)
      );
      out = out.filter((r) => acted(r.steps) || (r.rounds || []).some((round) => acted(round.steps)));
    }
    if (informedEmail) {
      // The customer-service desk the matrix named at submit, which is what "assigned to me"
      // means in that queue — nobody claims a row, the sheet decides.
      out = out.filter((r) => (r.informed || []).some((p) => eq(p.email, informedEmail)));
    }
    if (csHandled) {
      /*
        Everything customer service has actually touched: accepted, or sent back by them at
        any point in its history. Not "all requests" — a request that never reached the desk
        is not theirs to be curious about, and a list padded with those is one nobody reads.
      */
      const sentBackByCs = (r) => r.returned_by?.role === 'CS'
        || (r.rounds || []).some((round) => round.returned_by?.role === 'CS');
      out = out.filter((r) => r.status === 'CS_ACCEPTED' || sentBackByCs(r));
    }
    if (needle) {
      out = out.filter((r) => {
        const hay = [
          r.ref_no, r.purpose, r.requester_name, r.requester_email,
          r.header?.ship_to_name, r.header?.case_number, r.header?.original_invoice_number,
          r.header?.rr_contract_number,
          ...(r.lines || []).map((l) => `${l.product_code} ${l.description}`),
        ].filter(Boolean).join(' ').toLowerCase();
        return hay.includes(needle);
      });
    }

    out.sort((a, b) => String(b.updated_at || b.created_at).localeCompare(String(a.updated_at || a.created_at)));
    const total = out.length;
    return { total, rows: clone(out.slice(offset, offset + limit)) };
  }

  countRequests(filter = {}) { return this.listRequests({ ...filter, limit: Number.MAX_SAFE_INTEGER }).total; }

  // --- audit --------------------------------------------------------------

  addAudit(event) {
    const record = { id: ids.audit(), at: new Date().toISOString(), ...event };
    this.auditEvents.push(record);
    return clone(record);
  }

  /**
   * Amend an existing event. Used only to fold a run of draft edits into one session row
   * (see audit.js) — decisions are never rewritten.
   */
  updateAudit(id, patch) {
    const index = this.auditEvents.findIndex((e) => e.id === id);
    if (index === -1) return null;
    this.auditEvents[index] = { ...this.auditEvents[index], ...patch };
    return clone(this.auditEvents[index]);
  }

  listAudit({ entityId, region, limit = 200 } = {}) {
    let out = this.auditEvents;
    if (entityId) out = out.filter((e) => e.entity_id === entityId);
    if (region) out = out.filter((e) => e.region === region);
    return clone(out.slice(-limit).reverse());
  }

  /**
   * The audit trail, filtered and paged, newest first — for Admin › Audit trail.
   *
   * Separate from listAudit rather than a change to it: the tracker and the timeline read
   * listAudit and want "the last N for this request", while this answers "everything that
   * matches, and how much of it there is". PostgresRepo inherits it, because it keeps every
   * event in the same in-memory projection it loads at boot.
   *
   * @param {object} q {region, entityId, actor, action, from, to, limit, offset}
   *   actor matches the address or the name, case-insensitively; from/to are ISO instants.
   * @returns {{rows: object[], total: number}}
   */
  queryAudit({ region, entityId, actor, action, from, to, limit = 100, offset = 0 } = {}) {
    const who = String(actor || '').trim().toLowerCase();
    const fromMs = from ? Date.parse(from) : null;
    const toMs = to ? Date.parse(to) : null;
    const matches = this.auditEvents.filter((e) => {
      if (region && e.region !== region) return false;
      if (entityId && e.entity_id !== entityId) return false;
      if (action && e.action !== action) return false;
      if (who && !`${e.actor || ''} ${e.actor_name || ''}`.toLowerCase().includes(who)) return false;
      const at = Date.parse(e.at);
      if (fromMs !== null && !Number.isNaN(fromMs) && at < fromMs) return false;
      if (toMs !== null && !Number.isNaN(toMs) && at > toMs) return false;
      return true;
    });
    const newestFirst = [...matches].reverse();
    return {
      rows: clone(newestFirst.slice(offset, offset + limit)),
      total: matches.length,
    };
  }

  // --- mail ---------------------------------------------------------------

  addMail(message) {
    const record = { id: ids.mail(), at: new Date().toISOString(), ...message };
    this.mailMessages.push(record);
    return clone(record);
  }

  getMail(id) { return clone(this.mailMessages.find((m) => m.id === id)) || null; }

  updateMail(id, patch) {
    const mail = this.mailMessages.find((m) => m.id === id);
    if (!mail) return null;
    Object.assign(mail, patch);
    return clone(mail);
  }

  /**
   * @param {object} [filters]
   *   to         addressed to this person
   *   recipient  addressed to them or copied to them — what "my mail" means to a reader
   */
  listMail({ requestId, to, recipient, limit = 100 } = {}) {
    let out = this.mailMessages;
    if (requestId) out = out.filter((m) => m.request_id === requestId);
    if (to) out = out.filter((m) => eq(m.to_address, to));
    if (recipient) {
      out = out.filter((m) => eq(m.to_address, recipient)
        || String(m.cc || '').split(',').some((address) => eq(address.trim(), recipient)));
    }
    return clone(out.slice(-limit).reverse());
  }

  // --- staged admin changes ------------------------------------------------

  getStaged(region) { return clone(this.stagedConfig.get(region)) || null; }
  setStaged(region, staged) { this.stagedConfig.set(region, staged); return clone(staged); }
  clearStaged(region) { this.stagedConfig.delete(region); }

  // --- snapshot ------------------------------------------------------------

  /**
   * Everything the steward needs to restore a demo after a restart.
   *
   * Attachment bytes are inlined back into their request here, and split out again on
   * import. A snapshot that restored a request without its files would restore something
   * that could not be approved, and the steward has no other way to move them.
   */
  async exportSnapshot() {
    const requests = [];
    for (const request of this.requests.values()) {
      const record = clone(request);
      for (const attachment of record.attachments || []) {
        const bytes = await this.readAttachmentBytes(attachment.id);
        if (bytes) attachment.content_base64 = bytes;
      }
      requests.push(record);
    }

    return {
      format: 'nvf-snapshot',
      version: 1,
      exported_at: new Date().toISOString(),
      regions: this.regions,
      users: [...this.users.values()],
      purposes: this.purposes,
      matrix: this.matrix,
      divisions: this.divisions,
      fx_rates: this.fxRates,
      number_series: this.numberSeries,
      flags: this.flags,
      sync_sources: this.syncSources,
      form_templates: this.formTemplates,
      products: [...this.products.values()],
      customers: [...this.customers.values()],
      requests,
      audit_events: this.auditEvents,
      mail_messages: this.mailMessages,
      sync_runs: [...this.syncRuns.values()],
    };
  }

  importSnapshot(snapshot) {
    if (!snapshot || snapshot.format !== 'nvf-snapshot') {
      throw new Error('That file is not a snapshot exported by this app.');
    }
    this.regions = snapshot.regions || [];
    this.users = new Map((snapshot.users || []).map((u) => [u.email.toLowerCase(), u]));
    this.purposes = snapshot.purposes || [];
    this.matrix = snapshot.matrix || EMPTY_MATRIX();
    this.divisions = snapshot.divisions || [];
    this.fxRates = snapshot.fx_rates || [];
    this.numberSeries = snapshot.number_series || [];
    this.flags = snapshot.flags || [];
    this.syncSources = snapshot.sync_sources || [];
    this.formTemplates = snapshot.form_templates || [];
    this.products = new Map((snapshot.products || []).map((p) => [p.product_code, p]));
    /*
      Through putCustomer, not by code.

      A customer's key is (code, kind) — one SAP account can be both a sold-to and a ship-to,
      with different addresses, which is why the role is part of the identity rather than an
      attribute. Rebuilding this map keyed on the code alone did two things, both quiet: it
      dropped one of any two roles sharing a code, and it made every `getCustomer(code, kind)`
      lookup miss, because the key it goes looking for is not the key that was written.

      Snapshots are the restore path. A restore that silently loses half the customer master
      is worse than one that fails.
    */
    this.customers = new Map(
      (snapshot.customers || []).map((c) => [MemoryRepo.customerKey(c), c])
    );
    /*
      Requests come in with their files inline; the bytes are lifted straight back out.

      Anything the snapshot does not carry bytes for keeps its metadata and loses its file,
      which is the honest outcome for an old snapshot: the request still reads correctly and
      the download says the file is gone, rather than the import failing wholesale.
    */
    this.attachmentBytes = new Map();
    this.requests = new Map((snapshot.requests || []).map((request) => {
      const record = { ...request };
      record.attachments = (request.attachments || []).map((attachment) => {
        const { content_base64: bytes, ...meta } = attachment;
        /*
          Straight into the map, not through putAttachmentBytes.

          PostgresRepo overrides that method to enqueue a write, and calling it from here put
          every attachment INSERT at the head of the queue — ahead of the TRUNCATE and ahead
          of the request rows they point at, so the first one failed the foreign key and took
          the whole import with it. The adapter re-queues them itself, in the right place,
          once the requests are in.
        */
        if (bytes) this.attachmentBytes.set(meta.id, bytes);
        return meta;
      });
      return [record.id, record];
    }));
    this.auditEvents = snapshot.audit_events || [];
    this.mailMessages = snapshot.mail_messages || [];
    this.syncRuns = new Map((snapshot.sync_runs || []).map((r) => [r.id, r]));

    this.refIndex = new Map();
    this.tokenIndex = new Map();
    for (const request of this.requests.values()) {
      if (request.ref_no) this.refIndex.set(request.ref_no, request.id);
      this.reindexTokens(request);
    }
    return {
      requests: this.requests.size,
      products: this.products.size,
      customers: this.customers.size,
    };
  }
}

function eq(a, b) {
  return String(a || '').toLowerCase() === String(b || '').toLowerCase();
}
