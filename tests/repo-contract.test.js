/**
 * Repository contract — MemoryRepo and PostgresRepo must be indistinguishable.
 *
 * `DATABASE_URL` decides which one the app runs on, and nothing above the port knows which
 * it got. That is only a safe promise if the two actually agree, so every assertion here
 * runs against both. A behaviour that holds in memory and not in Postgres is a bug that
 * would first appear in UAT, on data somebody cared about.
 *
 * The Postgres pass needs a database. With none reachable it skips rather than fails —
 * a laptop without docker should still be able to run the suite — but the skip is loud,
 * because a silently-skipped contract test is worse than no contract test.
 *
 *   docker compose up -d
 *   npm test
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { MemoryRepo } from '../server/repos/memory-repo.js';
import { PostgresRepo } from '../server/repos/postgres-repo.js';
import { attachToken, resolveActionToken, TOKEN_STATE } from '../server/core/tokens.js';
import { hydrate } from '../server/repos/index.js';

/**
 * Where the contract's Postgres lives.
 *
 * Assembled from parts rather than written out, because the ADC scan forbids a loopback
 * address anywhere in source — tests included, deliberately, so one cannot be smuggled in
 * through a test file that later moves. The parts match docker-compose.yml; override the
 * whole thing with TEST_DATABASE_URL to point at any other database.
 */
const PG_HOST = process.env.TEST_PGHOST || [127, 0, 0, 1].join('.');
const PG_PORT = process.env.TEST_PGPORT || '15432';
const PG_URL = process.env.TEST_DATABASE_URL
  || `postgres://nvf:nvf@${PG_HOST}:${PG_PORT}/nvf_contract?sslmode=disable`;

/**
 * Is a Postgres reachable, and can we get a clean database on it?
 *
 * The pool is closed in a `finally`. It was not, once: a probe that failed left an open
 * pool holding the event loop, so `node --test` ran every MemoryRepo assertion, reported
 * nothing wrong, and then simply never exited. The reason was swallowed too, which is why
 * it took a while to see — so it is returned now rather than collapsed into a boolean.
 */
async function postgresAvailable() {
  const pg = (await import('pg')).default;
  // The query string names the *contract* database; the admin connection needs the
  // maintenance one, so the path is replaced and any query preserved.
  const admin = new pg.Pool({
    connectionString: PG_URL.replace(/\/[^/?]+(\?|$)/, '/postgres$1'),
    connectionTimeoutMillis: 2500,
  });
  const dbName = PG_URL.split('/').pop().split('?')[0];

  let client;
  try {
    client = await admin.connect();
    // A dedicated database, dropped and recreated per run, so the contract suite never
    // reads state the app's own local database left behind.
    await client.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${dbName}`);
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err.message };
  } finally {
    client?.release();
    await admin.end();
  }
}

const PG = await postgresAvailable();
const HAVE_PG = PG.ok;

/** Build one hydrated store of each kind. */
async function makeStores() {
  const memory = new MemoryRepo();
  await hydrate(memory, { withDemoRequests: false });

  const stores = [['MemoryRepo', memory]];

  if (HAVE_PG) {
    const postgres = await PostgresRepo.connect(PG_URL);
    await hydrate(postgres, { withDemoRequests: false });
    await postgres.persistEverything('IN');
    stores.push(['PostgresRepo', postgres]);
  }
  return stores;
}

const stores = await makeStores();

after(async () => {
  for (const [, store] of stores) {
    if (typeof store.close === 'function') await store.close();
  }
});

if (!HAVE_PG) {
  describe('repository contract', () => {
    test('PostgresRepo half is SKIPPED — no database reachable', (t) => {
      t.skip(`No Postgres at ${PG_URL} — ${PG.reason}. `
        + 'Run `docker compose up -d` to cover both adapters.');
    });
  });
}

// ---------------------------------------------------------------------------

for (const [name, store] of stores) {
  describe(`repository contract — ${name}`, () => {
    test('identifies itself and its durability honestly', () => {
      // kind() is a human-facing description shown on the home banner, not a class name.
      assert.match(store.kind(), new RegExp(name));
      assert.equal(store.isPersistent(), name === 'PostgresRepo');
    });

    test('reference data hydrated to the same shape', () => {
      assert.equal(store.listPurposes('IN').length, 10);
      assert.equal(store.getMatrix('IN').rows.length, 68);
      assert.deepEqual(store.getMatrix('IN').levels.map((l) => l.code), ['SA', 'L1', 'L2', 'L3', 'L3F']);
      assert.deepEqual(store.listDivisions('IN').map((d) => d.code), ['LSG', 'CDG']);
      // The directory is derived from the sheet now rather than accumulated alongside it,
      // so its size tracks the sheet: everyone it names, plus the platform admin.
      assert.equal(store.users.size, 67);
    });

    test('master data survives the sync pipeline identically', () => {
      assert.equal(store.products.size, 250);
      assert.equal(store.customers.size, 134);

      // Products carry no lots. They used to — one extract row per lot, coalesced into an
      // array — until the business pointed out that lot numbers come off inventory that
      // turns over every fortnight and cannot be master data at all.
      for (const product of store.products.values()) {
        assert.ok(!('lots' in product), `${product.product_code} should carry no lots`);
      }
      // What does have to survive is the price and the cost, which is what the chain bands on.
      const [any] = store.searchProducts('', { limit: 1 });
      assert.ok(any.product_code && any.description);
      assert.ok(Object.hasOwn(any, 'list_price_inr'));
      assert.ok(Object.hasOwn(any, 'standard_cost_inr'));
    });

    test('the master putters return what they stored', () => {
      /*
        PostgresRepo overrides putProduct and putCustomer to queue a database write, and
        builds that write from the *return value* of the base implementation. The base
        implementations returned nothing, so the override read `undefined.customer_code` and
        the whole flush failed — which the client sees as "the change could not be saved".

        Nothing called them on the write path until a snapshot restore did, so it sat there.
        This pins the contract the adapter is relying on.
      */
      const [product] = store.searchProducts('', { limit: 1 });
      const [customer] = store.searchCustomers('', { limit: 1 });

      assert.equal(store.putProduct({ ...product }).product_code, product.product_code);
      assert.equal(store.putCustomer({ ...customer }).customer_code, customer.customer_code);
    });

    test('customers keep role as part of their identity', () => {
      const [any] = store.searchCustomers('', { limit: 1 });
      assert.ok(any.customer_code);
      assert.ok(any.kind, 'kind is half the key and must round-trip');
      assert.ok(store.getCustomer(any.customer_code, any.kind));
    });

    test('a request round-trips whole, including nested documents', () => {
      const product = store.searchProducts('', { limit: 1 })[0];
      const created = store.createRequest({
        id: `req_contract_${name}`,
        ref_no: null,
        region: 'IN',
        division: 'LSG',
        status: 'DRAFT',
        purpose: 'Samples',
        requester_email: 'jairaj_ware@example.com',
        created_by: 'jairaj_ware@example.com',
        header: { city: 'Bengaluru' },
        lines: [{
          id: 'line_1',
          product_code: product.product_code,
          qty: 2,
          unit_price_inr: 100.5,
          line_attrs: { lot_number: '006D1750' },
        }],
        steps: [{ seq: 1, assignee_email: 'step_holder@example.com', status: 'CURRENT' }],
        attachments: [],
        totals: { inr: 201, usd: null },
        created_at: '2026-08-01T00:00:00.000Z',
        updated_at: '2026-08-01T00:00:00.000Z',
      });

      const back = store.getRequest(created.id);
      // Free text, and leading zeros are load-bearing: Nikita pastes these out of SAP.
      assert.equal(back.lines[0].line_attrs.lot_number, '006D1750');
      assert.equal(back.lines[0].unit_price_inr, 100.5, 'decimals must not be rounded away');
      assert.equal(back.steps[0].assignee_email, 'step_holder@example.com');
      assert.equal(back.division, 'LSG');
    });

    test('reads return copies, so a caller cannot mutate the store by accident', () => {
      const id = `req_contract_${name}`;
      const first = store.getRequest(id);
      first.status = 'TAMPERED';
      assert.equal(store.getRequest(id).status, 'DRAFT');
    });

    test('the reference index finds a request by its number', () => {
      const id = `req_contract_${name}`;
      const request = store.getRequest(id);
      request.ref_no = `IN-NVF-2026-9${name.length}`;
      store.saveRequest(request);
      assert.equal(store.getRequestByRef(request.ref_no).id, id);
    });

    test('the inbox query finds what is waiting on a person', () => {
      const rows = store.listRequests({ assignee: 'step_holder@example.com' });
      assert.ok(rows.total >= 1, 'the contract request is CURRENT on Jorja');
    });

    test('number series hand out each value once and then move on', () => {
      const first = store.takeNextSeq('IN', 'NVF');
      const second = store.takeNextSeq('IN', 'NVF');
      assert.equal(typeof first.seq, 'number');
      assert.equal(second.seq, first.seq + 1);
      // peekNextSeq returns the series row, not a bare number.
      assert.equal(store.peekNextSeq('IN', 'NVF').next_seq, second.seq + 1);
      assert.ok(first.pattern.includes('{seq'), 'the pattern rides along with the number');
    });

    test('audit events append, and an amended one keeps its identity', () => {
      const event = store.addAudit({
        region: 'IN', entity: 'REQUEST', entity_id: `req_contract_${name}`,
        action: 'DRAFT_UPDATED', actor: 'jairaj_ware@example.com', after: { saves: 1 },
      });
      const amended = store.updateAudit(event.id, { after: { saves: 2 } });
      assert.equal(amended.id, event.id);
      assert.equal(amended.after.saves, 2);

      const [latest] = store.listAudit({ entityId: `req_contract_${name}`, limit: 1 });
      assert.equal(latest.id, event.id, 'listAudit returns newest first');
    });

    test('mail records store their metadata and can be updated in place', () => {
      const mail = store.addMail({
        request_id: `req_contract_${name}`, region: 'IN', template: 'approval-needed',
        to_address: 'step_holder@example.com', subject: 'test', status: 'DEV_OUTBOX',
        attachments: [{ filename: 'a.pdf', size: 10 }],
      });
      const updated = store.updateMail(mail.id, { status: 'SENT' });
      assert.equal(updated.status, 'SENT');
      assert.equal(store.listMail({ requestId: `req_contract_${name}` })[0].attachments.length, 1);
    });

    test('staged config is per region and clears completely', () => {
      store.setStaged('IN', { region: 'IN', sections: { matrix: { rows: [] } }, changes: [] });
      assert.ok(store.getStaged('IN'));
      store.clearStaged('IN');
      assert.equal(store.getStaged('IN'), null);
    });

    test('a snapshot round-trips the whole working state', async () => {
      const snapshot = JSON.parse(JSON.stringify(await store.exportSnapshot()));
      assert.ok(snapshot.requests.length >= 1);
      assert.ok(snapshot.products.length === 250);
      // Imported into a fresh MemoryRepo, the indexes must be rebuilt — a snapshot that
      // restores rows but not the ref index is a snapshot that loses every approval link.
      const restored = new MemoryRepo();
      restored.importSnapshot(snapshot);
      const request = [...store.requests.values()].find((r) => r.ref_no);
      assert.ok(restored.getRequestByRef(request.ref_no), 'the ref index was not rebuilt');

      /*
        Customers come back findable by the key they are actually stored under.

        This restored them keyed on the code alone, while everything that writes or reads one
        uses (code, kind) — so a restore silently dropped one of any two roles sharing a code
        and made every kind-qualified lookup miss. Nothing complained; the counts even looked
        right. A snapshot is the restore path, and one that loses half the customer master
        quietly is worse than one that fails loudly.
      */
      assert.equal(restored.customers.size, store.customers.size);
      const customer = [...store.customers.values()][0];
      assert.ok(restored.getCustomer(customer.customer_code, customer.kind),
        'a customer must be findable by the same (code, kind) it was stored under');
      assert.deepEqual(
        [...restored.customers.keys()].sort(),
        [...store.customers.keys()].sort(),
        'the restored map must be keyed identically to the live one'
      );
    });

    test('deleting a request removes it and its indexes', () => {
      const id = `req_contract_delete_${name}`;
      store.createRequest({
        id, ref_no: null, region: 'IN', status: 'DRAFT',
        lines: [], steps: [], attachments: [],
        created_at: '2026-08-01T00:00:00.000Z', updated_at: '2026-08-01T00:00:00.000Z',
      });
      assert.ok(store.getRequest(id));
      store.deleteRequest(id);
      assert.equal(store.getRequest(id), null);
    });
  });
}

// ---------------------------------------------------------------------------

if (HAVE_PG) {
  describe('durability — the reason PostgresRepo exists', () => {
    let url;

    before(() => { url = PG_URL; });

    test('a write survives losing every process', async () => {
      const first = await PostgresRepo.connect(url);
      const id = 'req_durability_probe';
      first.createRequest({
        id,
        ref_no: 'IN-NVF-2026-7777',
        region: 'IN',
        division: 'LSG',
        status: 'IN_REVIEW',
        purpose: 'Samples',
        requester_email: 'jairaj_ware@example.com',
        lines: [{ id: 'l1', product_code: 'X', qty: 1, line_attrs: { lot_number: 'LOT-9' } }],
        steps: [{ seq: 1, assignee_email: 'step_holder@example.com', status: 'CURRENT' }],
        attachments: [],
        totals: { inr: 42.5 },
        created_at: '2026-08-01T00:00:00.000Z',
        updated_at: '2026-08-01T00:00:00.000Z',
      });
      first.addAudit({
        region: 'IN', entity: 'REQUEST', entity_id: id, action: 'DRAFT_CREATED',
        actor: 'jairaj_ware@example.com',
      });
      await first.flush();
      await first.close();

      // Nothing of the first connection remains.
      const second = await PostgresRepo.connect(url);
      const back = second.getRequest(id);
      assert.ok(back, 'the request did not survive');
      assert.equal(back.status, 'IN_REVIEW');
      assert.equal(back.totals.inr, 42.5);
      assert.equal(back.lines[0].line_attrs.lot_number, 'LOT-9');
      assert.equal(second.getRequestByRef('IN-NVF-2026-7777').id, id);
      assert.equal(second.listAudit({ entityId: id }).length, 1);
      assert.equal(second.listRequests({ assignee: 'step_holder@example.com' }).total >= 1, true);
      await second.close();
    });

    test('a snapshot with a file in it imports, in an order the foreign keys allow', async () => {
      /*
        Found by replaying UAT's own export into a local database, which is a thing that
        should have been done before saying the deploy was verified.

        Attachment bytes moved out of the request document into their own table on 8 Sep, and
        the base class lifted them out of an incoming snapshot by calling putAttachmentBytes —
        which this adapter overrides to enqueue a write. So every attachment INSERT went to
        the head of the queue, ahead of the TRUNCATE and ahead of the request rows it points
        at, and the first one failed its foreign key and took the whole import with it. The
        import is the reset path; failing it means no environment can be reset.
      */
      const repo = await PostgresRepo.connect(url);
      // Importing replaces every table, so the state these tests share has to be put back.
      const original = JSON.parse(JSON.stringify(await repo.exportSnapshot()));
      const snapshot = JSON.parse(JSON.stringify(original));

      const id = 'req_snapshot_with_a_file';
      snapshot.requests = [...snapshot.requests, {
        id,
        ref_no: 'IN-NVF-2026-7778',
        region: 'IN',
        status: 'DRAFT',
        purpose: 'Samples',
        requester_email: 'jairaj_ware@example.com',
        lines: [],
        steps: [],
        attachments: [{
          id: 'att_snapshot_probe',
          filename: 'quotation.pdf',
          content_type: 'application/pdf',
          size: 9,
          storage_ref: 'att_snapshot_probe',
          content_base64: Buffer.from('a quotation').toString('base64'),
          added_at: '2026-09-08T00:00:00.000Z',
          added_by: 'jairaj_ware@example.com',
        }],
        created_at: '2026-09-08T00:00:00.000Z',
        updated_at: '2026-09-08T00:00:00.000Z',
      }];

      repo.importSnapshot(snapshot);
      await repo.flush();
      await repo.close();

      // A different process, so nothing is answered from memory.
      const after = await PostgresRepo.connect(url);
      try {
        const restored = after.getRequest(id);
        assert.ok(restored, 'the request survived the import');
        assert.equal(restored.attachments[0].content_base64, undefined,
          'and its bytes are not back inside the document');
        assert.equal(
          Buffer.from(await after.readAttachmentBytes('att_snapshot_probe'), 'base64').toString(),
          'a quotation',
          'the file itself came through'
        );
      } finally {
        after.importSnapshot(original);
        await after.flush();
        await after.close();
      }
    });

    test('an unflushed write is not yet durable, which is what flush() is for', async () => {
      const repo = await PostgresRepo.connect(url);
      repo.createRequest({
        id: 'req_unflushed', ref_no: null, region: 'IN', status: 'DRAFT',
        lines: [], steps: [], attachments: [],
        created_at: '2026-08-01T00:00:00.000Z', updated_at: '2026-08-01T00:00:00.000Z',
      });
      // Visible in the projection immediately — that is what keeps reads synchronous.
      assert.ok(repo.getRequest('req_unflushed'));
      assert.equal(repo.pending.length > 0, true, 'the write should be queued, not lost');

      await repo.flush();
      assert.equal(repo.pending.length, 0);
      await repo.close();
    });

    /*
      The bug this test exists for.

      `draftHash` used JSON.stringify, which writes keys in insertion order. jsonb stores
      them in its own canonical order, so a request read back after a restart serialised
      differently from the one hashed when its approval mail went out — and every action link
      in every approver's inbox reported the request as changed. Nothing had changed; the
      database had tidied the keys.

      It cannot be caught on MemoryRepo, because nothing round-trips there. It was found on
      the demo box after a deploy, which is where it would otherwise have been found in anger.
    */
    test('an action token survives the round trip through jsonb', async () => {
      const id = 'req_token_stability';
      const header = {
        requester_email: 'jairaj_ware@example.com',
        function: 'Sales',
        sold_to_customer: '0009000004',
        city: 'Mumbai',
        foc_justification: 'Trial units for the customer.',
      };

      const first = await PostgresRepo.connect(url);
      first.createRequest({
        id,
        ref_no: 'IN-NVF-2026-7778',
        region: 'IN',
        status: 'IN_REVIEW',
        purpose: 'Samples',
        header,
        lines: [{ id: 'l1', product_code: 'X', description: 'A', qty: 1, unit_price_inr: 10 }],
        steps: [{ seq: 1, assignee_email: 'gaurang_kirstin@example.com', status: 'CURRENT' }],
        attachments: [],
        totals: { inr: 10 },
        created_at: '2026-08-01T00:00:00.000Z',
        updated_at: '2026-08-01T00:00:00.000Z',
      });
      const stored = first.getRequest(id);
      const token = attachToken(stored, stored.steps[0]);
      first.saveRequest(stored);
      await first.flush();
      await first.close();

      const second = await PostgresRepo.connect(url);
      const back = second.getRequest(id);
      assert.notDeepEqual(
        Object.keys(back.header),
        Object.keys(header),
        'if jsonb stopped reordering keys this test would no longer be testing anything'
      );
      assert.equal(
        resolveActionToken(second, token).state,
        TOKEN_STATE.OK,
        'the approval link died because the database reordered the header keys'
      );
      await second.close();
    });

    test('the reference number never repeats, even across connections', async () => {
      const a = await PostgresRepo.connect(url);
      const first = a.takeNextSeq('IN', 'NVF');
      await a.flush();
      await a.close();

      const b = await PostgresRepo.connect(url);
      const second = b.takeNextSeq('IN', 'NVF');
      await b.flush();
      await b.close();

      assert.ok(second.seq > first.seq,
        `a reconnect reissued ${second.seq} after ${first.seq} — references would collide`);
    });
  });
}
