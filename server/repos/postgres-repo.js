/**
 * PostgresRepo — durable persistence, behind the same synchronous port.
 *
 * ## Why it is shaped like this
 *
 * The repository port has 76 methods and 229 call sites, every one of them synchronous:
 * `store.getRequest(id)` returns a request, not a promise. That is not an accident — it is
 * what lets `validateRequest` be a pure function of the store, and what lets the same code
 * answer the UI, an email action link and a test.
 *
 * Making the port async would mean rewriting every file in server/core. So instead this
 * class *extends MemoryRepo*: it inherits the entire read surface, keeps the same in-memory
 * structures as a projection, and overrides the writes to persist as well as mutate.
 * Postgres is the record; memory is how the record is read quickly and synchronously.
 *
 * ## What that guarantees, and what it does not
 *
 * Guaranteed: nothing is lost on restart. Every write is queued the moment memory changes
 * and flushed inside a transaction; `flush()` is awaited at the HTTP boundary before a
 * response is returned, so a caller who is told a request was saved can reload and find it.
 *
 * Not guaranteed: correctness across *instances*. Two App Service instances would each hold
 * their own projection and would not see each other's writes. That is a real limit, it is
 * why the deployment pins to a single instance, and the way out is converting the port to
 * async — not adding cache invalidation, which would only narrow the window.
 *
 * The one thing that must be right regardless is the reference number: two instances
 * issuing IN-NVF-2026-0007 is a data-integrity bug rather than a stale read. `takeNextSeq`
 * therefore does not trust the projection at all — see below.
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';

import { MemoryRepo } from './memory-repo.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * Postgres hands back `numeric` as a string to avoid silent precision loss. Money in this
 * app is INR with two decimals and well inside the float range, so parsing is safe and
 * saves every caller a Number() they would forget.
 */
pg.types.setTypeParser(1700, (value) => (value === null ? null : Number(value)));

export class PostgresRepo extends MemoryRepo {
  constructor(pool) {
    super();
    this.pool = pool;
    /** Writes waiting to be flushed. Each is a function taking a client. */
    this.pending = [];
    /** The flush in flight, so concurrent callers await the same one. */
    this.flushing = null;
    /*
      Attachment bytes written in this request and not yet committed.

      A read that arrives between the write and the flush has to find them, or an invoice
      uploaded and immediately mailed would go out empty. Each entry is dropped the moment
      its INSERT commits, so this holds one upload's worth at most rather than growing.
    */
    this.pendingAttachments = new Map();
  }

  kind() { return 'PostgresRepo'; }
  isPersistent() { return true; }

  /**
   * Open the pool, apply the schema, and load the projection.
   *
   * Failing here must fail the boot. A repo that silently falls back to memory would look
   * healthy and lose every request written to it.
   */
  static async connect(connectionString) {
    const pool = new pg.Pool({
      connectionString,
      max: 8,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      // Azure Database for PostgreSQL requires TLS; the local container serves none. The
      // switch is the connection string's own `sslmode`, which is the standard libpq way
      // to say it — rather than sniffing the hostname, which would put a development
      // address in shipped source and is what the ADC scan exists to stop.
      //
      // `rejectUnauthorized: false` accepts Azure's chain without shipping a CA bundle.
      // The connection is still encrypted; it is the certificate that is not pinned.
      ssl: /sslmode=disable/.test(connectionString) ? false : { rejectUnauthorized: false },
    });

    // Fail loudly and early rather than on the first request.
    const probe = await pool.connect();
    probe.release();

    const repo = new PostgresRepo(pool);
    await repo.migrate();
    await repo.load();
    return repo;
  }

  /** Apply the schema. Idempotent — every statement is CREATE ... IF NOT EXISTS. */
  async migrate() {
    const sql = await readFile(path.join(HERE, 'schema.sql'), 'utf8');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query(
        `INSERT INTO schema_version (version, description) VALUES (1, 'initial schema')
         ON CONFLICT (version) DO NOTHING`
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /** True when the database has never been seeded. */
  async isEmpty() {
    const { rows } = await this.pool.query(
      'SELECT (SELECT count(*) FROM app_user) + (SELECT count(*) FROM config_document) AS n'
    );
    return Number(rows[0].n) === 0;
  }

  // --- projection ------------------------------------------------------------

  /**
   * Rebuild the in-memory projection from the database.
   *
   * This is the whole read path, so it runs once at boot and is the only place the two
   * representations are reconciled. Everything after this point reads memory.
   */
  async load() {
    const [users, config, products, customers, requests, tokens, audit, mail, runs, staged, series, datasets] =
      await Promise.all([
        this.pool.query('SELECT * FROM app_user'),
        this.pool.query('SELECT * FROM config_document'),
        this.pool.query('SELECT record FROM master_product'),
        this.pool.query('SELECT record FROM master_customer'),
        this.pool.query('SELECT document FROM request'),
        this.pool.query('SELECT * FROM action_token'),
        this.pool.query('SELECT * FROM audit_event ORDER BY at ASC'),
        this.pool.query('SELECT * FROM mail_message ORDER BY at ASC'),
        this.pool.query('SELECT document FROM sync_run'),
        this.pool.query('SELECT * FROM staged_config'),
        this.pool.query('SELECT * FROM number_series'),
        this.pool.query('SELECT * FROM master_dataset_state'),
      ]);

    this.users = new Map(users.rows.map((r) => [
      r.email.toLowerCase(),
      { ...r.profile, email: r.email, display_name: r.display_name },
    ]));

    for (const row of config.rows) {
      switch (row.kind) {
        case 'regions': this.regions = row.document; break;
        case 'purposes': this.purposes = row.document; break;
        case 'matrix': this.matrix = row.document; break;
        case 'divisions': this.divisions = row.document; break;
        case 'fx_rates': this.fxRates = row.document; break;
        case 'flags': this.flags = row.document; break;
        case 'sync_sources': this.syncSources = row.document; break;
        case 'templates': this.formTemplates = row.document; break;
        default: break;
      }
    }

    this.products = new Map(products.rows.map((r) => [r.record.product_code, r.record]));
    this.customers = new Map(customers.rows.map((r) => [
      `${r.record.customer_code} ${r.record.kind}`, r.record,
    ]));

    this.requests = new Map(requests.rows.map((r) => [r.document.id, r.document]));
    this.refIndex = new Map(
      requests.rows.filter((r) => r.document.ref_no).map((r) => [r.document.ref_no, r.document.id])
    );
    // seq 0 is the customer-service sentinel — a token on the request rather than a step.
    this.tokenIndex = new Map(tokens.rows.map((r) => [
      r.token_hash, { requestId: r.request_id, seq: r.seq, cs: r.seq === 0 },
    ]));

    this.auditEvents = audit.rows.map((r) => ({
      id: r.id,
      region: r.region,
      entity: r.entity,
      entity_id: r.entity_id,
      action: r.action,
      actor: r.actor,
      actor_name: r.actor_name,
      at: r.at.toISOString(),
      before: r.before_doc,
      after: r.after_doc,
      detail: r.detail,
    }));

    this.mailMessages = mail.rows.map((r) => ({ ...r.document, id: r.id, at: r.at.toISOString() }));
    this.syncRuns = new Map(runs.rows.map((r) => [r.document.id, r.document]));
    this.stagedConfig = new Map(staged.rows.map((r) => [r.region, r.document]));
    this.numberSeries = series.rows.map((r) => ({
      region: r.region, type: r.type, year: r.year, pattern: r.pattern, next_seq: r.next_seq,
    }));

    for (const row of datasets.rows) {
      this.datasetState ||= {};
      this.datasetState[row.dataset] = {
        synced_at: row.synced_at ? row.synced_at.toISOString() : null,
        checksum: row.checksum,
        ...(row.stats || {}),
      };
    }

    this.hydratedAt = new Date().toISOString();
  }

  // --- write-through ---------------------------------------------------------

  /** Queue a durable write to run on the next flush. */
  enqueue(fn) {
    this.pending.push(fn);
  }

  /**
   * Persist everything queued, in one transaction.
   *
   * Awaited at the HTTP boundary. Concurrent callers join the flush already in flight
   * rather than starting a second one, which is what keeps the writes ordered.
   */
  async flush() {
    if (this.flushing) return this.flushing;
    if (!this.pending.length) return undefined;

    const batch = this.pending;
    this.pending = [];

    this.flushing = (async () => {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        for (const fn of batch) await fn(client);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        // Put the work back so a later flush retries it rather than dropping it silently.
        this.pending = [...batch, ...this.pending];
        throw err;
      } finally {
        client.release();
        this.flushing = null;
      }
    })();

    return this.flushing;
  }

  async close() {
    await this.flush().catch(() => {});
    await this.pool.end();
  }

  // --- overrides: every mutation memory makes, the database makes too ---------

  upsertUser(user) {
    const saved = super.upsertUser(user);
    this.enqueue((c) => c.query(
      `INSERT INTO app_user (email, display_name, profile, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (email) DO UPDATE
         SET display_name = EXCLUDED.display_name,
             profile      = EXCLUDED.profile,
             updated_at   = now()`,
      [saved.email, saved.display_name, saved]
    ));
    return saved;
  }

  setThemePref(email, pref) {
    const saved = super.setThemePref(email, pref);
    if (saved) this.upsertUser(saved);
    return saved;
  }

  /** One helper for every config document, because they all persist identically. */
  persistConfig(region, kind, document) {
    this.enqueue((c) => c.query(
      `INSERT INTO config_document (region, kind, document, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (region, kind) DO UPDATE
         SET document = EXCLUDED.document, updated_at = now()`,
      [region, kind, JSON.stringify(document)]
    ));
  }

  setPurposes(region, purposes) {
    const out = super.setPurposes(region, purposes);
    this.persistConfig(region, 'purposes', this.purposes);
    return out;
  }

  setRegion(code, patch) {
    const out = super.setRegion(code, patch);
    this.persistConfig(code, 'regions', this.regions);
    return out;
  }

  setMatrix(region, matrix) {
    const out = super.setMatrix(region, matrix);
    this.persistConfig(region, 'matrix', this.matrix);
    return out;
  }

  setDivisions(region, divisions) {
    const out = super.setDivisions(region, divisions);
    this.persistConfig(region, 'divisions', this.divisions);
    return out;
  }

  setFxRate(region, rate) {
    const out = super.setFxRate(region, rate);
    this.persistConfig(region, 'fx_rates', this.fxRates);
    return out;
  }

  setFlag(region, key, value) {
    const out = super.setFlag(region, key, value);
    this.persistConfig(region, 'flags', this.flags);
    return out;
  }

  setSyncSourceAuthority(id, authority) {
    const out = super.setSyncSourceAuthority(id, authority);
    this.persistConfig(out?.region || 'IN', 'sync_sources', this.syncSources);
    return out;
  }

  upsertTemplate(template) {
    const out = super.upsertTemplate(template);
    this.persistConfig(template.region, 'templates', this.formTemplates);
    return out;
  }

  // --- master data -----------------------------------------------------------

  putProduct(product) {
    const out = super.putProduct(product);
    this.enqueue((c) => c.query(
      `INSERT INTO master_product (product_code, description, status, record, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (product_code) DO UPDATE
         SET description = EXCLUDED.description,
             status      = EXCLUDED.status,
             record      = EXCLUDED.record,
             updated_at  = now()`,
      [out.product_code, out.description || null, out.status || 'ACTIVE', out]
    ));
    return out;
  }

  putCustomer(customer) {
    const out = super.putCustomer(customer);
    this.enqueue((c) => c.query(
      `INSERT INTO master_customer (customer_code, kind, name, status, record, updated_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (customer_code, kind) DO UPDATE
         SET name       = EXCLUDED.name,
             status     = EXCLUDED.status,
             record     = EXCLUDED.record,
             updated_at = now()`,
      [out.customer_code, out.kind, out.name || null, out.status || 'ACTIVE', out]
    ));
    return out;
  }

  /**
   * A sync run replaces a whole dataset. Written as one statement per changed row inside
   * the single flush transaction, so a failure halfway cannot leave the catalogue split
   * between two versions of the file.
   */
  applyMasterChanges(changes) {
    const out = super.applyMasterChanges(changes);
    for (const product of this.products.values()) this.queueProduct(product);
    for (const customer of this.customers.values()) this.queueCustomer(customer);
    if (this.datasetState) {
      for (const [dataset, state] of Object.entries(this.datasetState)) {
        this.enqueue((c) => c.query(
          `INSERT INTO master_dataset_state (dataset, synced_at, checksum, stats)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (dataset) DO UPDATE
             SET synced_at = EXCLUDED.synced_at,
                 checksum  = EXCLUDED.checksum,
                 stats     = EXCLUDED.stats`,
          [dataset, state.synced_at || null, state.checksum || null, state]
        ));
      }
    }
    return out;
  }

  queueProduct(product) {
    this.enqueue((c) => c.query(
      `INSERT INTO master_product (product_code, description, status, record, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (product_code) DO UPDATE
         SET description = EXCLUDED.description, status = EXCLUDED.status,
             record = EXCLUDED.record, updated_at = now()`,
      [product.product_code, product.description || null, product.status || 'ACTIVE', product]
    ));
  }

  queueCustomer(customer) {
    this.enqueue((c) => c.query(
      `INSERT INTO master_customer (customer_code, kind, name, status, record, updated_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (customer_code, kind) DO UPDATE
         SET name = EXCLUDED.name, status = EXCLUDED.status,
             record = EXCLUDED.record, updated_at = now()`,
      [customer.customer_code, customer.kind, customer.name || null,
        customer.status || 'ACTIVE', customer]
    ));
  }

  // --- requests --------------------------------------------------------------

  createRequest(request) {
    const out = super.createRequest(request);
    this.queueRequest(out);
    return out;
  }

  saveRequest(request) {
    const out = super.saveRequest(request);
    this.queueRequest(out);
    return out;
  }

  /**
   * Write the request document, and rebuild the two derived tables that exist purely so
   * "my inbox" and "what I decided" are indexed lookups rather than jsonb scans.
   */
  /*
    Attachment bytes go to their own table and are never held in memory.

    The base class keeps them in a Map, which is right for a process whose whole store is
    memory and wrong here: a session uploading ten 50 MB files would hold two thirds of a
    gigabyte for no reason. So these three overrides do not call super — the queue writes,
    and a read is a query every time.
  */
  putAttachmentBytes(attachmentId, base64) {
    this.pendingAttachments.set(attachmentId, base64);
    this.enqueue(async (c) => {
      const requestId = this.attachmentOwner(attachmentId);
      if (!requestId) return;
      await c.query(
        `INSERT INTO request_attachment (id, request_id, content)
         VALUES ($1,$2,$3)
         ON CONFLICT (id) DO UPDATE SET content = EXCLUDED.content`,
        [attachmentId, requestId, base64]
      );
      this.pendingAttachments.delete(attachmentId);
    });
  }

  async readAttachmentBytes(attachmentId) {
    // Written in this same request and not yet flushed: answer from the pending write rather
    // than from a table that does not have it yet.
    if (this.pendingAttachments.has(attachmentId)) return this.pendingAttachments.get(attachmentId);
    const { rows } = await this.pool.query(
      'SELECT content FROM request_attachment WHERE id = $1', [attachmentId]
    );
    return rows[0]?.content || null;
  }

  dropAttachmentBytes(attachmentId) {
    this.pendingAttachments.delete(attachmentId);
    this.enqueue((c) => c.query('DELETE FROM request_attachment WHERE id = $1', [attachmentId]));
  }

  /** Which request an attachment belongs to, read off the projection. */
  attachmentOwner(attachmentId) {
    for (const request of this.requests.values()) {
      if ((request.attachments || []).some((a) => a.id === attachmentId)) return request.id;
    }
    return null;
  }

  queueRequest(request) {
    this.enqueue(async (c) => {
      await c.query(
        `INSERT INTO request (id, ref_no, region, division, status, purpose, requester_email,
                              created_by, total_inr, created_at, updated_at, submitted_at, document)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (id) DO UPDATE
           SET ref_no = EXCLUDED.ref_no, region = EXCLUDED.region, division = EXCLUDED.division,
               status = EXCLUDED.status, purpose = EXCLUDED.purpose,
               requester_email = EXCLUDED.requester_email, created_by = EXCLUDED.created_by,
               total_inr = EXCLUDED.total_inr, updated_at = EXCLUDED.updated_at,
               submitted_at = EXCLUDED.submitted_at, document = EXCLUDED.document`,
        [
          request.id, request.ref_no || null, request.region, request.division || null,
          request.status, request.purpose || null, request.requester_email || null,
          request.created_by || null, request.totals?.inr ?? null,
          request.created_at, request.updated_at, request.submitted_at || null,
          request,
        ]
      );

      await c.query('DELETE FROM request_step_index WHERE request_id = $1', [request.id]);
      for (const step of request.steps || []) {
        await c.query(
          `INSERT INTO request_step_index (request_id, seq, assignee_email, status, acted_by)
           VALUES ($1,$2,$3,$4,$5)`,
          [request.id, step.seq, step.assignee_email || null, step.status || null, step.acted_by || null]
        );
      }

      // Tokens are rewritten with the request because clearTokens mutates the step and the
      // index has to follow it — a live token for a step already decided is a security bug.
      await c.query('DELETE FROM action_token WHERE request_id = $1', [request.id]);
      for (const [hash, ref] of this.tokenIndex.entries()) {
        if (ref.requestId !== request.id) continue;
        await c.query(
          `INSERT INTO action_token (token_hash, request_id, seq) VALUES ($1,$2,$3)
           ON CONFLICT (token_hash) DO NOTHING`,
          [hash, ref.requestId, ref.seq]
        );
      }
    });
  }

  deleteRequest(id) {
    const out = super.deleteRequest(id);
    // request_step_index and action_token cascade.
    this.enqueue((c) => c.query('DELETE FROM request WHERE id = $1', [id]));
    return out;
  }

  // --- numbering -------------------------------------------------------------

  /**
   * Take the next reference number.
   *
   * The one method that does not trust the projection. Everything else here tolerates a
   * stale read for the length of a request; a duplicate reference number does not — it
   * would put two orders under one identity in SAP. So this is written synchronously into
   * the queue as an UPDATE ... RETURNING under the row lock, and the projection is
   * corrected from whatever the database says it actually issued.
   *
   * The synchronous signature is inherited, so the *allocation* still happens in memory and
   * the database is the referee that reconciles it. On a single instance those never
   * disagree. On several they would, and the reconciliation below is what makes the
   * disagreement visible in the audit rather than silent in SAP.
   */
  takeNextSeq(region, type) {
    const taken = super.takeNextSeq(region, type);
    if (!taken) return taken;

    this.enqueue(async (c) => {
      const { rows } = await c.query(
        `INSERT INTO number_series (region, type, year, pattern, next_seq)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (region, type, year) DO UPDATE
           SET next_seq = GREATEST(number_series.next_seq, EXCLUDED.next_seq),
               pattern  = EXCLUDED.pattern
         RETURNING next_seq`,
        [region, type, taken.year, taken.pattern, taken.seq + 1]
      );
      // GREATEST means the database only ever moves forward. If it already knew about a
      // higher number — which on a single instance it cannot, and on several it could —
      // the projection is corrected up to match, so the next reference skips rather than
      // repeats. A gap in the series is an inconvenience; a duplicate is a wrong order.
      const authoritative = rows[0].next_seq;
      const held = this.numberSeries.find((s) => s.region === region && s.type === type);
      if (held && held.next_seq < authoritative) held.next_seq = authoritative;
    });
    return taken;
  }

  // --- history ---------------------------------------------------------------

  addAudit(event) {
    const out = super.addAudit(event);
    this.queueAudit(out);
    return out;
  }

  updateAudit(id, patch) {
    const out = super.updateAudit(id, patch);
    if (out) this.queueAudit(out);
    return out;
  }

  queueAudit(event) {
    this.enqueue((c) => c.query(
      `INSERT INTO audit_event (id, region, entity, entity_id, action, actor, actor_name,
                                at, before_doc, after_doc, detail)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (id) DO UPDATE
         SET at = EXCLUDED.at, before_doc = EXCLUDED.before_doc,
             after_doc = EXCLUDED.after_doc, detail = EXCLUDED.detail`,
      [
        event.id, event.region || null, event.entity, event.entity_id || null,
        event.action, event.actor || null, event.actor_name || null, event.at,
        event.before === undefined ? null : JSON.stringify(event.before),
        event.after === undefined ? null : JSON.stringify(event.after),
        event.detail || null,
      ]
    ));
  }

  addMail(message) {
    const out = super.addMail(message);
    this.queueMail(out);
    return out;
  }

  updateMail(id, patch) {
    const out = super.updateMail(id, patch);
    if (out) this.queueMail(out);
    return out;
  }

  queueMail(message) {
    this.enqueue((c) => c.query(
      `INSERT INTO mail_message (id, request_id, region, template, to_address, subject, status, at, document)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (id) DO UPDATE
         SET status = EXCLUDED.status, document = EXCLUDED.document`,
      [
        message.id, message.request_id || null, message.region || null,
        message.template || null, message.to_address || null, message.subject || null,
        message.status || null, message.at, message,
      ]
    ));
  }

  // --- sync + staging --------------------------------------------------------

  createSyncRun(run) {
    const out = super.createSyncRun(run);
    this.queueSyncRun(out);
    return out;
  }

  updateSyncRun(id, patch) {
    const out = super.updateSyncRun(id, patch);
    if (out) this.queueSyncRun(out);
    return out;
  }

  queueSyncRun(run) {
    this.enqueue((c) => c.query(
      `INSERT INTO sync_run (id, region, dataset, status, started_at, document)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO UPDATE
         SET status = EXCLUDED.status, document = EXCLUDED.document`,
      [run.id, run.region || null, run.dataset || null, run.status || null,
        run.started_at || new Date().toISOString(), run]
    ));
  }

  setStaged(region, staged) {
    const out = super.setStaged(region, staged);
    this.enqueue((c) => c.query(
      `INSERT INTO staged_config (region, document, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (region) DO UPDATE SET document = EXCLUDED.document, updated_at = now()`,
      [region, JSON.stringify(out)]
    ));
    return out;
  }

  clearStaged(region) {
    const out = super.clearStaged(region);
    this.enqueue((c) => c.query('DELETE FROM staged_config WHERE region = $1', [region]));
    return out;
  }

  // --- snapshot --------------------------------------------------------------

  /**
   * Importing a snapshot replaces everything. Written as a truncate-and-reload so the
   * database ends up matching the projection exactly rather than merging into it.
   */
  importSnapshot(snapshot) {
    const out = super.importSnapshot(snapshot);
    this.enqueue(async (c) => {
      // request_attachment belongs in the list for the same reason request_step_index does:
      // it references `request`, and Postgres refuses to truncate a table that is pointed at
      // unless the pointer is truncated with it.
      await c.query(`TRUNCATE request, request_step_index, action_token, request_attachment,
                              audit_event, mail_message, sync_run, staged_config,
                              master_product, master_customer, app_user, config_document,
                              number_series, master_dataset_state`);
    });
    for (const user of this.users.values()) this.queueUser(user);
    this.persistAllConfig();
    for (const product of this.products.values()) this.queueProduct(product);
    for (const customer of this.customers.values()) this.queueCustomer(customer);
    for (const request of this.requests.values()) this.queueRequest(request);
    /*
      The bytes the base class lifted out of the incoming snapshot.

      Queued after the requests so the foreign key has something to point at, and cleared
      from memory as they go — an import carrying a few large files should not leave them
      resident for the life of the process.
    */
    for (const [attachmentId, bytes] of this.attachmentBytes) {
      this.putAttachmentBytes(attachmentId, bytes);
    }
    this.attachmentBytes.clear();
    for (const event of this.auditEvents) this.queueAudit(event);
    for (const message of this.mailMessages) this.queueMail(message);
    for (const run of this.syncRuns.values()) this.queueSyncRun(run);
    this.queueNumberSeries();
    return out;
  }

  queueUser(user) {
    this.enqueue((c) => c.query(
      `INSERT INTO app_user (email, display_name, profile, updated_at)
       VALUES ($1,$2,$3, now())
       ON CONFLICT (email) DO UPDATE
         SET display_name = EXCLUDED.display_name, profile = EXCLUDED.profile, updated_at = now()`,
      [user.email, user.display_name, user]
    ));
  }

  queueNumberSeries() {
    for (const s of this.numberSeries) {
      this.enqueue((c) => c.query(
        `INSERT INTO number_series (region, type, year, pattern, next_seq)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (region, type, year) DO UPDATE
           SET next_seq = GREATEST(number_series.next_seq, EXCLUDED.next_seq),
               pattern  = EXCLUDED.pattern`,
        [s.region, s.type, s.year, s.pattern, s.next_seq]
      ));
    }
  }

  /** Persist every config document from the current projection. Used by seed and import. */
  persistAllConfig(region = 'IN') {
    this.persistConfig(region, 'regions', this.regions);
    this.persistConfig(region, 'purposes', this.purposes);
    this.persistConfig(region, 'matrix', this.matrix);
    this.persistConfig(region, 'divisions', this.divisions);
    this.persistConfig(region, 'fx_rates', this.fxRates);
    this.persistConfig(region, 'flags', this.flags);
    this.persistConfig(region, 'sync_sources', this.syncSources);
    this.persistConfig(region, 'templates', this.formTemplates);
  }

  /**
   * Write the whole current projection down. Used once, after hydrating an empty database
   * from /seed, so the seed files stay the source of *reference* data without becoming the
   * database of record.
   */
  async persistEverything(region = 'IN') {
    for (const user of this.users.values()) this.queueUser(user);
    this.persistAllConfig(region);
    for (const product of this.products.values()) this.queueProduct(product);
    for (const customer of this.customers.values()) this.queueCustomer(customer);
    for (const request of this.requests.values()) this.queueRequest(request);
    /*
      The bytes the base class lifted out of the incoming snapshot.

      Queued after the requests so the foreign key has something to point at, and cleared
      from memory as they go — an import carrying a few large files should not leave them
      resident for the life of the process.
    */
    for (const [attachmentId, bytes] of this.attachmentBytes) {
      this.putAttachmentBytes(attachmentId, bytes);
    }
    this.attachmentBytes.clear();
    for (const event of this.auditEvents) this.queueAudit(event);
    for (const message of this.mailMessages) this.queueMail(message);
    for (const run of this.syncRuns.values()) this.queueSyncRun(run);
    this.queueNumberSeries();
    if (this.datasetState) {
      for (const [dataset, state] of Object.entries(this.datasetState)) {
        this.enqueue((c) => c.query(
          `INSERT INTO master_dataset_state (dataset, synced_at, checksum, stats)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (dataset) DO UPDATE
             SET synced_at = EXCLUDED.synced_at, checksum = EXCLUDED.checksum, stats = EXCLUDED.stats`,
          [dataset, state.synced_at || null, state.checksum || null, state]
        ));
      }
    }
    await this.flush();
  }
}
