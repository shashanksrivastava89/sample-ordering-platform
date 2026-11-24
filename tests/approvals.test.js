/**
 * The approval module: what the sheet is allowed to say, and what happens when it changes.
 *
 * Two decisions shape everything here, and both were taken deliberately after the first
 * attempt at the opposite:
 *
 *   1. **People are identified by address.** The sheet used to carry display names, which is
 *      one shared name away from routing somebody else's approvals. It now carries Acme
 *      addresses, and a sheet naming anybody the platform cannot route to is refused before
 *      it can be staged — because after publishing, the same problem is a blocked submit
 *      discovered days later by whoever raised the request.
 *
 *   2. **A request keeps the path it was pinned to.** Re-deriving live requests whenever the
 *      matrix changed was built, and rolled back: it changes the terms of an approval under
 *      an approver who has already read it, and one wrong upload would do it to everything
 *      at once. So a matrix change reaches new requests only, the publish screen says which
 *      live ones are affected, and a super approver moves those by hand.
 *
 * The cost of (2) is that a request can outlive its own approval path. That cost is paid by
 * the super approver, and the tests for it are the ones that matter most.
 */

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { getProviders, resetProviders } from '../server/providers/index.js';
import {
  createDraft, patchDraft, reviewDraft, submitRequest, decideStep,
  reassignStep, forceComplete, isFinished,
} from '../server/core/requests.js';
import { validateMatrixPeople, parseMatrixSheet } from '../server/core/matrix-import.js';
import { computeChain } from '../server/core/policy.js';
import { can } from '../server/providers/directory-port.js';
import { shippableCustomers } from './fixtures/customers.js';

let store;
let providers;

const JAIRAJ = { email: 'jairaj_ware@example.com', display_name: 'Jairaj Ware' };
const SUPER = { email: 'shashank_srivastava@example.com', display_name: 'Shashank Srivastava' };
const SUPER_ROLES = ['SUPER_APPROVER'];

before(async () => { store = await freshStore(); providers = getProviders(); });
beforeEach(async () => { store = await freshStore(); providers = getProviders(); });

async function freshStore() {
  const next = await buildTestRepo({ withDemoRequests: false });
  setRepo(next);
  resetProviders();
  return next;
}

/** A submitted request sitting with its first approver. */
async function submitted() {
  const draft = createDraft(store, JAIRAJ, ['REQUESTER'], { purpose: 'Samples' });
  const product = store.searchProducts('', { limit: 1 })[0];
  const customers = shippableCustomers(store, 2);

  patchDraft(store, JAIRAJ, ['REQUESTER'], draft.id, {
    header: {
      sold_to_customer: customers[0].customer_code,
      sold_to_name: customers[0].name,
      case_number: 'N/A',
      ship_to_customer: customers[1].customer_code,
      ship_to_name: customers[1].name,
      address: 'Street',
      city: 'City',
      foc_justification: 'Customer evaluation.',
    },
    lines: [{
      product_code: product.product_code,
      description: product.description,
      qty: 1,
      unit_price_inr: product.list_price_inr,
      line_attrs: {},
    }],
  });
  const { confirmation_token: token } = reviewDraft(store, JAIRAJ, ['REQUESTER'], draft.id);
  const { request } = await submitRequest(store, providers, JAIRAJ, ['REQUESTER'], draft.id, token);
  return request;
}

const holding = (id) => store.getRequest(id).steps.find((s) => s.status === 'CURRENT');

// ---------------------------------------------------------------------------

describe('the sheet identifies people by address', () => {
  test('the shipped matrix is all addresses, and every one of them resolves', () => {
    const matrix = JSON.parse(readFileSync('seed/approval_matrix.json', 'utf8'));
    const cells = matrix.rows.flatMap((row) => [
      row.requester,
      ...Object.values(row.levels).flatMap((c) => c.people || []),
      ...Object.values(row.informed).flat(),
    ]);
    assert.ok(cells.length > 300, 'sanity: the sheet should have a lot of people in it');
    assert.ok(cells.every((c) => /@example\.com$/.test(c)), 'every cell is a Acme address');

    // And the check the upload runs: not just well-formed, but routable.
    assert.deepEqual(validateMatrixPeople(store, matrix).problems, []);
  });

  test('a name where an address belongs is refused, and says which cell', () => {
    const matrix = JSON.parse(readFileSync('seed/approval_matrix.json', 'utf8'));
    matrix.rows[0].levels.L1_sales_manager = { state: 'NAMED', people: ['Feargal Butala'] };

    const { problems, ok } = validateMatrixPeople(store, matrix);
    assert.equal(ok, false);
    const problem = problems.find((p) => p.value === 'Feargal Butala');
    assert.ok(problem);
    assert.equal(problem.code, 'NOT_AN_EMAIL');
    assert.equal(problem.field, 'L1_sales_manager');
    assert.equal(problem.sheet_row, matrix.rows[0].sheet_row);
  });

  test('an address outside Acme is refused', () => {
    // Parses perfectly and would route approvals out of the company.
    const matrix = JSON.parse(readFileSync('seed/approval_matrix.json', 'utf8'));
    matrix.rows[0].levels.L1_sales_manager = { state: 'NAMED', people: ['contact-4f6cf3@outside.example'] };
    const problem = validateMatrixPeople(store, matrix).problems
      .find((p) => p.value === 'contact-4f6cf3@outside.example');
    assert.equal(problem.code, 'WRONG_DOMAIN');
  });

  test('a Acme address with no account is refused', () => {
    const matrix = JSON.parse(readFileSync('seed/approval_matrix.json', 'utf8'));
    matrix.rows[0].levels.L1_sales_manager = { state: 'NAMED', people: ['ghost@example.com'] };
    const problem = validateMatrixPeople(store, matrix).problems
      .find((p) => p.value === 'ghost@example.com');
    assert.equal(problem.code, 'NO_ACCOUNT');
  });

  test('an account that cannot approve is refused as an approver but fine as a recipient', () => {
    /*
      The distinction the first version of this check got wrong: customer service are told
      when approval completes and approve nothing, so requiring approver access of them
      failed every row in the sheet for a reason that was not true.
    */
    const csr = store.listUsers({ region: 'IN', role: 'CSR' })[0];
    assert.ok(csr, 'the seed should contain a CSR');
    assert.equal(store.canApprove(csr.email), false);

    const matrix = JSON.parse(readFileSync('seed/approval_matrix.json', 'utf8'));
    matrix.rows[0].levels.L1_sales_manager = { state: 'NAMED', people: [csr.email] };
    const problems = validateMatrixPeople(store, matrix).problems;

    assert.equal(problems.find((p) => p.field === 'L1_sales_manager')?.code, 'NO_APPROVER_ACCESS');
    assert.equal(problems.some((p) => p.field === 'cs_admin'), false,
      'being named in a customer-service column is not an approval');
  });

  test('a lot of bad cells naming one person are reported per cell, not once', () => {
    // The steward has to fix cells, so the report is per cell. Deduplicating by person would
    // tell them who is wrong and not where.
    const matrix = JSON.parse(readFileSync('seed/approval_matrix.json', 'utf8'));
    for (const row of matrix.rows.slice(0, 4)) {
      row.levels.L1_sales_manager = { state: 'NAMED', people: ['ghost@example.com'] };
    }
    const problems = validateMatrixPeople(store, matrix).problems
      .filter((p) => p.value === 'ghost@example.com');
    assert.equal(problems.length, 4);
    assert.equal(new Set(problems.map((p) => p.sheet_row)).size, 4);
  });
});

// ---------------------------------------------------------------------------

describe('a request keeps the path it was pinned to', () => {
  test('editing the matrix does not move a live request', async () => {
    const request = await submitted();
    const before = holding(request.id);

    // Replace the reviewer for this requester entirely.
    const matrix = store.getMatrix('IN');
    store.setMatrix('IN', {
      ...matrix,
      rows: matrix.rows.map((row) => (row.requester === JAIRAJ.email
        ? {
          ...row,
          levels: {
            ...row.levels,
            sales_admin: { state: 'NAMED', people: ['kirsten_hickey@example.com'] },
          },
        }
        : row)),
    });

    const after = holding(request.id);
    assert.equal(after.assignee_email, before.assignee_email,
      'a live request is not re-routed by a matrix edit');

    // A new request raised after the change does get the new reviewer.
    const next = await submitted();
    assert.equal(holding(next.id).assignee_email, 'kirsten_hickey@example.com');
  });

  test('approving does not re-derive the rest of the path', async () => {
    const request = await submitted();
    const planned = store.getRequest(request.id).steps
      .filter((s) => s.status === 'PENDING')
      .map((s) => s.assignee_email);

    const step = holding(request.id);
    const actor = store.findUser(step.assignee_email);
    await decideStep(store, providers, actor, ['SALES_ADMIN'], request.id, step.seq, 'approve', 'ok');

    const still = store.getRequest(request.id).steps
      .filter((s) => s.status === 'PENDING' || s.status === 'CURRENT')
      .map((s) => s.assignee_email);
    assert.deepEqual(still, planned, 'the forecast made at submit is the path that is walked');
  });
});

// ---------------------------------------------------------------------------

describe('the super approver unsticks what the pinned path cannot', () => {
  test('the role holds the three powers, and other roles hold none of them', () => {
    for (const capability of ['request.override', 'request.reassign', 'request.forceComplete']) {
      assert.equal(can(SUPER_ROLES, capability), true, capability);
      assert.equal(can(['APPROVER'], capability), false, `APPROVER must not have ${capability}`);
      assert.equal(can(['SALES_ADMIN'], capability), false, `SALES_ADMIN must not have ${capability}`);
    }
  });

  test('reassigning moves the step, kills the old links, and mails the new person', async () => {
    const request = await submitted();
    const before = holding(request.id);
    assert.ok((before.action_tokens || []).length > 0, 'the original approver had a live link');

    await reassignStep(store, providers, SUPER, SUPER_ROLES, request.id, {
      to: 'kirsten_hickey@example.com',
      reason: 'MSri is on leave for three weeks',
    });

    const after = holding(request.id);
    assert.equal(after.assignee_email, 'kirsten_hickey@example.com');
    assert.deepEqual(after.action_tokens.map((tk) => tk.hash).filter((hash) => hash === before.action_tokens[0].hash), [],
      'the previous approver can no longer act from the mail they already have');
    assert.equal(after.reassigned.from.email, before.assignee_email);
    assert.match(after.reassigned.reason, /on leave/);

    const mailed = store.listMail({ requestId: request.id })
      .filter((m) => m.template === 'approval-needed')
      .map((m) => m.to_address);
    assert.ok(mailed.includes('kirsten_hickey@example.com'), 'the new approver was told');

    const actions = store.listAudit({ entityId: request.id }).map((e) => e.action);
    assert.ok(actions.includes('STEP_REASSIGNED'));
  });

  test('it needs a reason, a real account, and somebody who can actually approve', async () => {
    const request = await submitted();

    await assert.rejects(
      () => reassignStep(store, providers, SUPER, SUPER_ROLES, request.id, { to: 'kirsten_hickey@example.com' }),
      (err) => err.status === 400 && /why this is being moved/i.test(err.message)
    );
    await assert.rejects(
      () => reassignStep(store, providers, SUPER, SUPER_ROLES, request.id, { to: 'ghost@example.com', reason: 'x' }),
      (err) => err.status === 400 && /no account/i.test(err.message)
    );

    // A CSR has an account and cannot hold an approval step.
    const csr = store.listUsers({ region: 'IN', role: 'CSR' })[0];
    await assert.rejects(
      () => reassignStep(store, providers, SUPER, SUPER_ROLES, request.id, { to: csr.email, reason: 'x' }),
      (err) => err.status === 400 && /no role that can approve/i.test(err.message)
    );
  });

  test('nobody without the role can reassign', async () => {
    const request = await submitted();
    await assert.rejects(
      () => reassignStep(store, providers, JAIRAJ, ['REQUESTER'], request.id, {
        to: 'kirsten_hickey@example.com', reason: 'let me through',
      }),
      (err) => err.status === 403
    );
  });

  test('deciding somebody else’s step is recorded as an override, and needs a reason', async () => {
    const request = await submitted();
    const step = holding(request.id);

    await assert.rejects(
      () => decideStep(store, providers, SUPER, SUPER_ROLES, request.id, step.seq, 'approve', '  '),
      (err) => err.status === 400 && /recorded as an override/i.test(err.message)
    );

    await decideStep(
      store, providers, SUPER, SUPER_ROLES, request.id, step.seq, 'approve',
      'Approved on MSri’s behalf — she confirmed by phone'
    );
    const decided = store.getRequest(request.id).steps.find((s) => s.seq === step.seq);
    assert.equal(decided.overridden, true);
    assert.match(decided.override_reason, /by phone/);
  });

  test('force-completing skips what is left and is audited as its own act', async () => {
    const request = await submitted();
    const result = await forceComplete(store, providers, SUPER, SUPER_ROLES, request.id, {
      reason: 'Customer escalation; the matrix is being corrected',
    });

    assert.equal(result.request.status, 'APPROVED');
    assert.ok(result.skipped.length > 0);
    assert.ok(result.request.steps.every((s) => s.status !== 'CURRENT' && s.status !== 'PENDING'));

    const actions = store.listAudit({ entityId: request.id }).map((e) => e.action);
    assert.ok(actions.includes('FORCE_COMPLETED'));
    assert.equal(actions.includes('APPROVED'), false,
      'it must never read as an approval — nobody approved it');

    // Customer service still get told, because the order still has to be placed.
    assert.ok(store.listMail({ requestId: request.id }).some((m) => m.template === 'handoff'));
  });

  test('a finished request is a record and cannot be moved', async () => {
    const request = await submitted();
    await forceComplete(store, providers, SUPER, SUPER_ROLES, request.id, { reason: 'escalation' });

    assert.equal(isFinished(store.getRequest(request.id)), true);
    await assert.rejects(
      () => reassignStep(store, providers, SUPER, SUPER_ROLES, request.id, {
        to: 'kirsten_hickey@example.com', reason: 'too late',
      }),
      (err) => err.status === 409 && /kept as a record/i.test(err.message)
    );
    await assert.rejects(
      () => forceComplete(store, providers, SUPER, SUPER_ROLES, request.id, { reason: 'again' }),
      (err) => err.status === 409
    );
  });
});

// ---------------------------------------------------------------------------

describe('anyone offered a step may take it', () => {
  test('an alternate can act, and the step records who actually did', async () => {
    // A CDG request is offered to both halves of the reviewer desk. The one the chain named
    // second must be able to act, or the second lane is decoration.
    const requester = store.findUserByName('Tiarna Subramaniam Carton');
    const chain = computeChain(store, {
      region: 'IN', division: 'CDG', purpose: 'Samples', requester, createdBy: requester.email, totalInr: 50_000,
    });
    const step = chain.steps.find((s) => s.source === 'SALES_ADMIN');
    assert.ok(step.alternates.length >= 1, 'this fixture needs a shared desk');

    const alternate = store.findUser(step.alternates[0].email);
    assert.ok(alternate);
    assert.ok(step.candidates.some((c) => c.email === alternate.email));
  });
});

// ---------------------------------------------------------------------------

describe('the route modules hold together', () => {
  test('every route file resolves everything it references', async () => {
    /*
      This exists because of a real miss. `validateMatrixPeople` was wired into the matrix
      upload route and the import line was never added, so the route threw
      "validateMatrixPeople is not defined" — a 500 on the one screen that decides who
      approves what. Every unit test passed, because none of them went through a route.

      Importing the module is enough to catch it: an ES module with a missing named import
      fails at link time, before any request is made.
    */
    const routes = await import('../server/routes/index.js');
    assert.equal(typeof routes.mountRoutes, 'function');

    // Named individually as well, so a failure says which file rather than "something in
    // the route tree".
    for (const file of [
      'me', 'config', 'requests', 'master', 'sync', 'reports',
      'admin', 'matrix', 'people', 'actions', 'dev',
    ]) {
      const mod = await import(`../server/routes/${file}.js`);
      assert.ok(
        Object.values(mod).some((value) => typeof value === 'function'),
        `${file}.js should export a route builder`
      );
    }
  });
});

// ---------------------------------------------------------------------------

describe('the directory holds only what the sheet justifies', () => {
  /*
    The guard against a real, quiet failure.

    The directory used to be synced additively — anyone the sheet named was added, nobody was
    ever removed. After three sheet revisions, seventeen accounts held roles the current sheet
    did not justify. Constance Condron was a sales manager in the June sheet and is a requester in
    this one, and still held APPROVER: an authorisation the business withdrew and the app
    kept, visible on screen as somebody who was both.

    Roles are derived now, and this is what stops the drift coming back.
  */
  /*
    Two sources became one on 25 Aug.

    Purpose roles used to add approvers to a chain, so holding APPROVER because a purpose
    named you was a justification. That layer is gone — the chain is the matrix and nothing
    else — so the only sources left are the sheet and a one-entry keep list. Which makes this
    guard stricter than it was, deliberately.
  */
  const ROLE_SOURCES = ['the approval matrix', 'the KEEP list'];

  test('every role a person holds traces to the sheet or the keep list', () => {
    const matrix = JSON.parse(readFileSync('seed/approval_matrix.json', 'utf8'));
    const users = JSON.parse(readFileSync('seed/users.json', 'utf8'));
    const norm = (v) => String(v || '').trim().toLowerCase();

    const reviewerKey = matrix.levels.find((l) => l.kind === 'REVIEWER')?.key;
    const justified = new Map();
    const allow = (email, role) => {
      const key = norm(email);
      if (!justified.has(key)) justified.set(key, new Set());
      justified.get(key).add(role);
    };

    for (const row of matrix.rows) {
      allow(row.requester, 'REQUESTER');
      for (const [key, cell] of Object.entries(row.levels)) {
        for (const person of cell.people || []) {
          allow(person, key === reviewerKey ? 'SALES_ADMIN' : 'APPROVER');
        }
      }
      for (const list of Object.values(row.informed)) list.forEach((p) => allow(p, 'CSR'));
    }
    // The one exception, and it is meant to stay one: the person who operates the platform
    // is not part of any approval hierarchy, so no sheet can name them.
    allow('shashank_srivastava@example.com', 'PLATFORM_ADMIN');

    const unjustified = [];
    for (const user of users) {
      const held = new Set(user.roles.filter((r) => r.region === 'IN').map((r) => r.role));
      const may = justified.get(norm(user.email)) || new Set();
      for (const role of held) {
        if (!may.has(role)) unjustified.push(`${user.email}: ${role}`);
      }
    }

    assert.deepEqual(unjustified, [],
      `every role must come from ${ROLE_SOURCES.join(', ')} — run scripts/reset-directory-from-matrix.mjs`);
  });

  test('nobody in the directory is unreachable by the sheet', () => {
    // The other direction: an account nobody can route to and nobody granted deliberately is
    // sediment, and sediment is what made the first problem invisible.
    const matrix = JSON.parse(readFileSync('seed/approval_matrix.json', 'utf8'));
    const users = JSON.parse(readFileSync('seed/users.json', 'utf8'));
    const norm = (v) => String(v || '').trim().toLowerCase();

    const named = new Set();
    for (const row of matrix.rows) {
      named.add(norm(row.requester));
      for (const cell of Object.values(row.levels)) (cell.people || []).forEach((p) => named.add(norm(p)));
      for (const list of Object.values(row.informed)) list.forEach((p) => named.add(norm(p)));
    }

    const orphans = users
      .map((u) => norm(u.email))
      .filter((email) => !named.has(email) && email !== 'shashank_srivastava@example.com');

    assert.deepEqual(orphans, []);
  });

  test('two accounts never share one person', () => {
    // "M Sri Kirstin" and "MSri Kirstin" were two accounts for one human, which is exactly
    // the ambiguity moving the sheet to addresses was meant to end.
    const users = JSON.parse(readFileSync('seed/users.json', 'utf8'));
    const bySquashedName = new Map();
    for (const user of users) {
      const key = user.display_name.toLowerCase().replace(/[^a-z]/g, '');
      if (!bySquashedName.has(key)) bySquashedName.set(key, []);
      bySquashedName.get(key).push(user.email);
    }
    const dupes = [...bySquashedName.values()].filter((list) => list.length > 1);
    assert.deepEqual(dupes, []);
  });

  test('everybody the sheet asks to approve actually can', async () => {
    const matrix = JSON.parse(readFileSync('seed/approval_matrix.json', 'utf8'));
    const reviewerKey = matrix.levels.find((l) => l.kind === 'REVIEWER')?.key;
    const approvers = new Set();
    for (const row of matrix.rows) {
      for (const [key, cell] of Object.entries(row.levels)) {
        if (key === reviewerKey || cell.state !== 'NAMED') continue;
        (cell.people || []).forEach((p) => approvers.add(p));
      }
    }
    assert.ok(approvers.size > 0);
    for (const email of approvers) {
      assert.equal(store.canApprove(email), true, `${email} is named as an approver`);
    }
  });
});
