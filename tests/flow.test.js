/**
 * Lifecycle tests — draft to closed, through the services the routes call.
 *
 * These exercise `server/core/requests.js` directly rather than over HTTP. The routes are
 * three-line wrappers around these functions by design, and the email action pages call
 * the identical ones, so testing here covers every entry point at once — and keeps the
 * test suite free of the hardcoded loopback URLs ADC scans for.
 */

import { test, describe, before, beforeEach } from 'node:test';
import { t } from '../shared/copy.js';
import assert from 'node:assert/strict';

import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { getProviders, resetProviders } from '../server/providers/index.js';
import {
  createDraft, patchDraft, previewDraft, reviewDraft, submitRequest, decideStep,
  recallRequest, copyRequest, csAccept,
  returnToRequester, getRequestDetail, listForScope,
} from '../server/core/requests.js';
import { validateRequest } from '../server/core/validation.js';
import { computeChain } from '../server/core/policy.js';
import { resolveActionToken, TOKEN_STATE } from '../server/core/tokens.js';
import { runSyncFromText, stageRun, applyRun, reconciliation } from '../server/core/sync.js';
import { parseCsv } from '../server/core/csv.js';
import { runReminderSweep } from '../server/jobs/schedulers.js';
import { shippableCustomer, incompleteCustomer } from './fixtures/customers.js';

let store;
let providers;

/** Personas, by the roles the seed gives them. */
const JAIRAJ = { email: 'jairaj_ware@example.com', display_name: 'Jairaj Ware' };
const RANBIR = { email: 'ranbir_barrqushi@example.com', display_name: 'Ranbir Barrqushi' };
const FEARGAL = { email: 'feargal_butala@example.com', display_name: 'Feargal Butala' };
const CSR = { email: 'nikita_butala@example.com', display_name: 'Nikita Butala' };
/** Sales admin — the first and most detailed reviewer. Resolved from the sheet, see below. */
let REVIEWER;
const ADMIN = { email: 'shashank_srivastava@example.com', display_name: 'Shashank Srivastava' };

const REQUESTER_ROLES = ['REQUESTER'];
const APPROVER_ROLES = ['APPROVER'];
const CSR_ROLES = ['CSR'];
const SALES_ADMIN_ROLES = ['SALES_ADMIN'];
const ADMIN_ROLES = ['PLATFORM_ADMIN'];

async function freshStore() {
  const next = await buildTestRepo({ withDemoRequests: false });
  setRepo(next);
  resetProviders();
  return next;
}

/**
 * The sales admin the sheet names for a requester, looked up rather than written down.
 *
 * The approval matrix is maintained by the business and changes often — the August sheet
 * replaced the sales admin on every LSG row at once. A lifecycle test that hardcodes the
 * name is a test that fails for a reason that has nothing to do with the lifecycle, and
 * after the second time that happens people start editing the assertion without reading it.
 *
 * What belongs here is the *shape* of the chain. Who fills it is data, and asserting on the
 * data is matrix.test.js's job.
 */
function reviewerFor(requester, division = 'LSG') {
  // By address, both ways: the sheet identifies people that way now, and so do its cells.
  const row = store.findMatrixRow('IN', requester.email, division);
  assert.ok(row, `${requester.display_name} should have a row in the ${division} matrix`);
  const level = store.getMatrix('IN', division).levels.find((l) => l.kind === 'REVIEWER');
  const named = row.levels?.[level.key]?.people?.[0];
  assert.ok(named, `${requester.display_name} should have a sales admin in the sheet`);
  const user = store.findUser(named);
  assert.ok(user, `${named} should be in the directory`);
  return { email: user.email, display_name: user.display_name };
}


/**
 * Submit a completed draft. It lands in review with the sales admin, which is where every
 * request now starts its journey through people.
 */
async function submitDraft(draftId, actor = JAIRAJ, roles = REQUESTER_ROLES) {
  const { confirmation_token: token } = reviewDraft(store, actor, roles, draftId);
  const { request } = await submitRequest(store, providers, actor, roles, draftId, token);
  return request;
}

/** Submit, then have the sales admin pass it on, leaving it with the first approver. */
async function pastReview(draftId, actor = JAIRAJ, roles = REQUESTER_ROLES) {
  const request = await submitDraft(draftId, actor, roles);
  const step = request.steps.find((s) => s.status === 'CURRENT');
  const result = await decideStep(
    store, providers, REVIEWER, SALES_ADMIN_ROLES, request.id, step.seq, 'approve', 'Checked'
  );
  return result.request;
}

/** The step waiting on a decision right now. */
function holding(id) {
  return store.getRequest(id).steps.find((s) => s.status === 'CURRENT');
}

/**
 * Whoever a request is currently with, as an actor.
 *
 * Lifecycle tests should not care who that is. The approval sheet is business data — the
 * August update replaced the sales admin on every LSG row and moved three managers into the
 * requester column — and a test that writes the name down fails for a reason that has
 * nothing to do with the lifecycle. Asserting on who is matrix.test.js's job.
 */
function holder(id) {
  const user = store.findUser(holding(id).assignee_email);
  return { email: user.email, display_name: user.display_name };
}

/** Somebody on the chain who is *not* holding it, for the "only the assignee may act" cases. */
function notHolder(id) {
  const current = holding(id);
  const other = store.getRequest(id).steps
    .find((s) => s.status === 'PENDING' && s.assignee_email !== current.assignee_email);
  assert.ok(other, 'this fixture needs at least two distinct approvers');
  const user = store.findUser(other.assignee_email);
  return { email: user.email, display_name: user.display_name };
}

/**
 * A complete, submittable Samples draft for Jairaj.
 *
 * `qty` is a parameter because the value decides how many levels the chain reaches, and the
 * lifecycle tests need more than one approval to walk. Two units keeps it in the base band —
 * reviewer, then one manager — which is what the validation tests want; a large quantity
 * carries it past $25,000 into the director and finance-partner levels.
 */
async function completeDraft(actor = JAIRAJ, roles = REQUESTER_ROLES, purpose = 'Samples', qty = 2) {
  const draft = createDraft(store, actor, roles, { purpose });
  const product = store.searchProducts('', { limit: 1 })[0];
  const customer = shippableCustomer(store);

  const { request, validation } = patchDraft(store, actor, roles, draft.id, {
    header: {
      sold_to_customer: customer.customer_code,
      sold_to_name: customer.name,
      case_number: 'N/A',
      ship_to_customer: customer.customer_code,
      ship_to_name: customer.name,
      address: customer.address.street || 'Street',
      city: customer.address.city || 'City',
      foc_justification: 'Evaluation units for a customer trial.',
      nib_testing_code: 'NIB-TEST-1',
      rr_contract_number: 'RR-1',
    },
    lines: [{
      product_code: product.product_code,
      description: product.description,
      qty,
      unit_price_inr: product.list_price_inr,
      // Lot is free text on every product now, so any string is a valid answer.
      line_attrs: {
        lot_number: '006D1750',
        mfg_date: '2026-01-01',
        expiry: '2027-01-01',
      },
    }],
  });
  return { request, validation };
}

before(async () => {
  store = await freshStore();
  providers = getProviders();
  REVIEWER = reviewerFor(JAIRAJ);
});

beforeEach(async () => {
  store = await freshStore();
  providers = getProviders();
  REVIEWER = reviewerFor(JAIRAJ);
});

// ---------------------------------------------------------------------------

describe('drafts and validation', () => {
  test('a new draft is blocked and says exactly why', () => {
    const draft = createDraft(store, JAIRAJ, REQUESTER_ROLES, { purpose: 'Samples' });
    const validation = validateRequest(store, draft);

    assert.equal(validation.can_submit, false);
    const blocking = validation.todo.filter((item) => item.severity !== 'warning');
    assert.ok(blocking.length >= 1, 'expected at least one outstanding item');

    // Every blocking item must be actionable: it names a place to go.
    for (const item of blocking) assert.ok(item.anchor, `no anchor on: ${JSON.stringify(item)}`);
  });

  /**
   * An empty form should ask the next question, not every question.
   *
   * Most of the ship-to block is filled in *by* choosing the customer, so listing those
   * fields as missing before a customer exists is noise that teaches people to ignore the
   * checklist. They come back the moment they can actually be answered.
   */
  test('fields that a later choice fills in are not reported missing yet', () => {
    const draft = createDraft(store, JAIRAJ, REQUESTER_ROLES, { purpose: 'Samples' });
    const before = validateRequest(store, draft);

    const gated = ['ship_to_name', 'address', 'city'];
    for (const key of gated) {
      assert.equal(before.fields[key].state, 'pending', `${key} should be waiting, not failing`);
      assert.ok(
        !before.todo.some((item) => item.field === key),
        `${key} should not be in the checklist before a customer is chosen`
      );
    }
    // The one question that unblocks them all is asked.
    assert.ok(before.todo.some((item) => item.field === 'ship_to_customer'));

    // The reason is not gated on anything. It is the one question every purpose has in
    // common and it can be answered before a customer has been chosen, so it is asked now.
    assert.equal(before.fields.foc_justification.state, 'error');
    assert.ok(before.todo.some((item) => item.field === 'foc_justification'));

    /*
      Choosing the customer answers them. Since 23 Sep these come from the SAP record and
      nothing else, so opening the gate fills them rather than asking for them.
    */
    const customer = shippableCustomer(store);
    const { validation: after, request } = patchDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id, {
      header: { ship_to_customer: customer.customer_code },
    });
    for (const key of gated) {
      assert.equal(after.fields[key].state, 'ok', `${key} should be filled once a customer is chosen`);
      assert.equal(request.provenance[key], 'MASTER', `${key} came from the master, not from typing`);
      assert.ok(!after.todo.some((item) => item.field === key), `${key} is not left to do`);
    }
  });

  test('an account whose SAP record is incomplete says what is missing, and where', () => {
    const draft = createDraft(store, JAIRAJ, REQUESTER_ROLES, { purpose: 'Samples' });
    const incomplete = incompleteCustomer(store);
    assert.ok(incomplete, 'the test master holds an account with no city, as the real one does');

    const { validation } = patchDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id, {
      header: { ship_to_customer: incomplete.customer_code, city: 'Typed anyway' },
    });

    // Not "City is still needed": there is no box to type it into.
    assert.equal(validation.fields.city.state, 'error');
    assert.equal(validation.fields.city.messageKey, 'validation.masterFieldMissing');
    const item = validation.todo.find((t) => t.field === 'city');
    assert.equal(item.anchor, 'field:ship_to_customer', 'the fix is choosing another ship-to');
    assert.equal(validation.can_submit, false);
  });

  test('a purpose reveals only the fields it needs', () => {
    const samples = createDraft(store, JAIRAJ, REQUESTER_ROLES, { purpose: 'Samples' });
    const samplesValidation = validateRequest(store, samples);
    assert.ok('foc_justification' in samplesValidation.fields, 'Samples must ask for FOC justification');
    assert.equal('case_number' in samplesValidation.fields, false,
      'Samples answers no invoice, so it must not ask for a case number');

    const regEval = createDraft(store, JAIRAJ, REQUESTER_ROLES, { purpose: 'Registration Evaluation' });
    const regValidation = validateRequest(store, regEval);
    assert.ok('nib_testing_code' in regValidation.fields, 'Registration Evaluation must ask for the NIB code');
  });

  /**
   * NIB is the exception, and only in one direction.
   *
   * Jorja asked for every field to be enabled once Registration Evaluation is chosen. That
   * is about what is *offered*, not about what is *demanded*: revealing a field and making
   * it mandatory are different decisions, and conflating them would block a submit on
   * information nobody agreed was required.
   */
  test('NIB offers its own fields and demands nothing extra on the header', () => {
    const samples = validateRequest(
      store, createDraft(store, JAIRAJ, REQUESTER_ROLES, { purpose: 'Samples' })
    );
    const nib = validateRequest(
      store, createDraft(store, JAIRAJ, REQUESTER_ROLES, { purpose: 'Registration Evaluation' })
    );

    // Offered: the three the purpose names, and the reason every purpose asks for.
    for (const key of ['nib_testing_code', 'nib_awb_number', 'nib_inbound_invoice_number', 'foc_justification']) {
      assert.ok(key in nib.fields, `NIB should offer ${key}`);
    }
    // And not the ones it was carrying only because the old switch opened everything.
    for (const key of ['case_number', 'rr_contract_number', 'original_invoice_number']) {
      assert.ok(!(key in nib.fields), `NIB should not carry ${key}`);
    }

    // Demanded on the header: no more than the purpose config says. Per item is a separate
    // decision and a deliberate one — see form.test.js.
    const purpose = store.getPurpose('IN', 'Registration Evaluation');
    const blocking = nib.todo
      .filter((item) => item.severity === 'blocking' && item.field && !item.anchor?.startsWith('line:'))
      .map((item) => item.field);
    for (const field of blocking) {
      assert.ok(
        purpose.required_fields.includes(field) || samples.todo.some((i) => i.field === field),
        `${field} became mandatory on NIB without anybody asking for it`
      );
    }
  });

  test('a complete draft clears and can be submitted', async () => {
    const { validation } = await completeDraft();
    assert.equal(validation.can_submit, true, JSON.stringify(validation.todo, null, 2));
    assert.equal(validation.blocking_count, 0);
  });

  test('totals extend and convert', async () => {
    const { request, validation } = await completeDraft();
    const line = request.lines[0];
    assert.equal(line.ext_price_inr, line.qty * line.unit_price_inr);
    assert.equal(validation.totals.inr, line.ext_price_inr);
    assert.ok(validation.totals.usd > 0);
  });

  test('a price matching the master is master-backed; anything else is flagged as typed', async () => {
    const { request: draft } = await completeDraft();
    const product = store.getProduct(draft.lines[0].product_code);
    assert.equal(draft.lines[0].price_source, 'MASTER');

    const overridden = patchDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id, {
      lines: [{ ...draft.lines[0], unit_price_inr: 1 }],
    });
    assert.equal(overridden.request.lines[0].price_source, 'USER');
    // A hand-typed price is legitimate — it is surfaced to approvers, not blocked.
    assert.equal(overridden.validation.can_submit, true);
    assert.ok(overridden.validation.lines[0].badges.includes('USER_PRICE'));
    void product;
  });

  test('an unknown product code blocks the submit', () => {
    const draft = createDraft(store, JAIRAJ, REQUESTER_ROLES, { purpose: 'Samples' });
    const { validation } = patchDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id, {
      lines: [{ product_code: 'NOT-A-REAL-CODE', description: 'x', qty: 1, unit_price_inr: 10 }],
    });
    assert.equal(validation.can_submit, false);
    assert.ok(validation.todo.some((item) => item.messageKey === 'validation.unknownProduct'));
  });

  test('expiry before manufacture is caught', () => {
    const draft = createDraft(store, JAIRAJ, REQUESTER_ROLES, { purpose: 'Registration Evaluation' });
    const product = store.searchProducts('', { limit: 1 })[0];
    const { validation } = patchDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id, {
      lines: [{
        product_code: product.product_code, description: product.description, qty: 1,
        unit_price_inr: product.list_price_inr,
        line_attrs: { lot_number: 'L', mfg_date: '2027-01-01', expiry: '2026-01-01' },
      }],
    });
    assert.ok(validation.todo.some((item) => item.messageKey === 'validation.dateOrder'));
  });

  test('someone else\'s draft cannot be edited', () => {
    const draft = createDraft(store, JAIRAJ, REQUESTER_ROLES, { purpose: 'Samples' });
    assert.throws(
      () => patchDraft(store, FEARGAL, APPROVER_ROLES, draft.id, { header: { city: 'X' } }),
      (err) => err.status === 403
    );
  });
});

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------

describe('approval chain', () => {
  test('a small order routes the reviewer then the matrix levels, and nothing else', async () => {
    const { validation } = await completeDraft();
    const chain = validation.chain;
    assert.equal(chain.resolved, true);
    // The band is derived from the levels' own thresholds now — the sheet carries a
    // threshold per column, not a band table — so it is described by its bounds.
    assert.equal(chain.band.min_usd, null, 'a small order is in the base band');
    assert.equal(chain.band.max_usd, 25000);
    assert.deepEqual(chain.band.levels, ['L1', 'L2']);

    const active = chain.steps.filter((s) => s.status !== 'SKIPPED');
    /*
      The shape, not the names. The reviewer first, then the matrix levels in the sheet's own
      column order — and then nothing, which is the part worth asserting. There used to be a
      second pass appending the purpose's own approvers, and it put a CDG manager on the end
      of LSG requests. Who fills each slot is data the business rewrites every few weeks;
      matrix.test.js asserts on that.
    */
    assert.deepEqual(
      active.map((s) => s.source),
      ['SALES_ADMIN', 'MATRIX'],
      'the reviewer and the matrix levels this value reaches, and no other source'
    );
    assert.ok(active.every((s) => s.assignee_email), 'every step resolves to a real account');
    assert.equal(new Set(active.map((s) => s.assignee_email)).size, active.length,
      'one person is never asked twice');
    assert.equal(active[0].source, 'SALES_ADMIN');
    assert.equal(active[0].review_depth, 'full');
    assert.ok(active.slice(1).every((s) => s.review_depth === 'skim'),
      'approvers after the reviewer should be skim-depth');

    // The levels the sheet declares but this value does not need are reported with the
    // reason, not silently dropped — the chain preview greys them.
    const below = chain.skipped_levels.filter((l) => l.reason === 'BELOW_BAND').map((l) => l.code);
    assert.deepEqual(below, ['L3', 'L3F']);
  });

  test('the reviewer is not conditional on the value — a tiny order gets read too', () => {
    const requester = store.findUser(JAIRAJ.email);
    const chain = computeChain(store, {
      region: 'IN', purpose: 'Samples', requester, totalInr: 100,
    });
    assert.equal(chain.steps[0].level_code, 'SA');
    assert.equal(chain.steps[0].source, 'SALES_ADMIN');
  });

  /**
   * The requester's own row decides their reviewer, because the sheet is the record and it
   * names one per row. Two rows in the same division can — and in CDG's case do — differ.
   */
  test('the reviewer comes from the requester row, not a division default', () => {
    const matrix = store.getMatrix('IN');
    const reviewerLevel = matrix.levels.find((l) => l.kind === 'REVIEWER');
    assert.ok(reviewerLevel, 'the sheet should declare a reviewer level');

    const chain = computeChain(store, {
      region: 'IN', division: 'LSG', purpose: 'Samples',
      requester: store.findUser(JAIRAJ.email), totalInr: 1000,
    });
    const reviewer = chain.steps.find((s) => s.source === 'SALES_ADMIN');
    const row = store.findMatrixRow('IN', JAIRAJ.email, 'LSG');
    // The sheet holds an address and the chain shows a name; they are two representations of
    // one person, and the question here is which person.
    assert.equal(reviewer.assignee_email, row.levels[reviewerLevel.key].people[0]);
  });

  /**
   * A cell naming two people means either may act. The request is assigned to one so it has
   * a definite owner, and the other rides along as an alternate rather than the desk being
   * blocked by whichever half of it is on leave.
   */
  test('a requester with two lanes is offered to both, and one step covers them', () => {
    // The sheet gives some people more than one row, each starting with a different desk.
    // Before anybody acts, the request is genuinely offered to all of them at once.
    const matrix = store.getMatrix('IN');
    const counts = new Map();
    for (const row of matrix.rows) {
      counts.set(row.requester, (counts.get(row.requester) || 0) + 1);
    }
    const [name] = [...counts].find(([, n]) => n > 1) || [];
    assert.ok(name, 'the sheet should contain a requester with more than one lane');
    const lanes = matrix.rows.filter((r) => r.requester === name);

    const chain = computeChain(store, {
      region: 'IN', division: lanes[0].group, purpose: 'Samples',
      requester: store.findUser(name), totalInr: 1000,
    });

    assert.ok(chain.lane_count > 1, 'the preview should carry every lane');
    const first = chain.steps.find((s) => s.status !== 'SKIPPED');
    assert.ok(first.branching, 'the first step should say it can go more than one way');
    assert.ok(first.alternates.length >= 1, 'the other lane owner must be able to act too');
  });

  /**
   * "N/A" in a level cell means that level does not exist for this row — which is how CDG's
   * field application rows say they have no sales-admin review. Distinct from a blank, and
   * distinct from a gap: neither warns, and neither is invented around.
   */
  test('N/A in the reviewer cell removes the step without complaining', () => {
    const matrix = store.getMatrix('IN');
    const reviewerLevel = matrix.levels.find((l) => l.kind === 'REVIEWER');
    const exempt = matrix.rows.find(
      (row) => row.levels?.[reviewerLevel.key]?.notation === 'N/A'
    );
    assert.ok(exempt, 'the sheet should contain a row with no review step');

    const chain = computeChain(store, {
      region: 'IN', division: exempt.group, purpose: 'Samples',
      requester: store.findUser(exempt.requester), totalInr: 1000,
    });
    assert.ok(!chain.steps.some((s) => s.source === 'SALES_ADMIN'),
      'N/A must not produce a review step');
    assert.ok(!chain.issues.some((i) => i.code === 'NO_SALES_ADMIN'),
      'N/A is a decision, not a gap to warn about');
    // One state, two spellings: the routing treats N/A and blank alike, and the notation is
    // kept only so the screen can quote what the author actually wrote.
    const skip = chain.skipped_levels.find((l) => l.code === 'SA');
    assert.equal(skip.notation, 'N/A');
    assert.equal(
      skip.reason,
      'SKIPPED'
    );
  });

  /**
   * A blank cell shortens the chain by one step on purpose. The shipped sheet has none yet,
   * so this builds one — the rule was specified for the updates still to come.
   */
  test('a blank cell shortens the chain rather than blocking it', () => {
    const matrix = store.getMatrix('IN');
    const rows = matrix.rows.map((row) => (row.requester === JAIRAJ.email
      ? {
        ...row,
        levels: {
          ...row.levels,
          L2_divisional_head: { state: 'SKIPPED', people: [], notation: 'BLANK' },
        },
      }
      : row));
    store.setMatrix('IN', { ...matrix, rows });
    try {
      const chain = computeChain(store, {
        region: 'IN', division: 'LSG', purpose: 'Samples',
        requester: store.findUser(JAIRAJ.email), totalInr: 1000,
      });
      assert.ok(!chain.steps.some((s) => s.level_code === 'L2'),
        'a blank cell should remove the step');
      const skip = chain.skipped_levels.find((l) => l.code === 'L2');
      assert.equal(skip.reason, 'SKIPPED');
      assert.equal(skip.notation, 'BLANK');
      assert.ok(!chain.issues.some((i) => i.severity === 'blocking'),
        'a deliberate blank must not block the submit');
    } finally {
      store.setMatrix('IN', matrix);
    }
  });

  /** Customer service are told, not asked. They must never appear as a step. */
  test('customer service is informed, never an approver', () => {
    const chain = computeChain(store, {
      region: 'IN', division: 'LSG', purpose: 'Samples',
      requester: store.findUser(JAIRAJ.email), totalInr: 1000,
    });
    assert.ok(chain.informed.length > 0, 'the sheet names customer service');
    const informedNames = new Set(chain.informed.map((person) => person.name));
    for (const step of chain.steps) {
      assert.ok(!informedNames.has(step.assignee_name),
        `${step.assignee_name} is informed and must not also be a step`);
    }
  });

  /**
   * A division that has been declared but not configured must refuse, not improvise.
   *
   * Declared here rather than borrowed from the seed. CDG played this part until the August
   * sheet arrived carrying its hierarchy; both live divisions are configured now, and a test
   * that depends on one of them being half-finished breaks the moment the business finishes
   * it. The behaviour still matters — the next region arrives the same way.
   */
  function declarePendingDivision(code = 'TBD') {
    store.setDivisions('IN', [...store.listDivisions('IN'), {
      region: 'IN',
      code,
      name: 'A division still being set up',
      short: code,
      status: 'PENDING',
      pending_checkpoint: 'H10',
      lot_tracking: 'NONE',
    }]);
    return code;
  }

  test('an unconfigured division blocks rather than borrowing another division rules', () => {
    const division = declarePendingDivision();
    const requester = store.findUser(JAIRAJ.email);
    const chain = computeChain(store, {
      region: 'IN', division, purpose: 'Samples', requester, totalInr: 1000,
    });
    assert.equal(chain.resolved, false);
    const issue = chain.issues.find((i) => i.code === 'DIVISION_PENDING');
    assert.ok(issue, 'expected a DIVISION_PENDING issue');
    assert.match(issue.fix, /H10/);
    assert.ok(!chain.steps.some((s) => s.source === 'MATRIX'),
      'it has no matrix rows, so no approver should be invented');
  });

  test('a request cannot be raised against an unconfigured division', () => {
    const division = declarePendingDivision();
    assert.throws(
      () => createDraft(store, JAIRAJ, REQUESTER_ROLES, { purpose: 'Samples', division }),
      // The refusal has to explain itself: what is missing, and what to do instead.
      (err) => err.status === 409 && /have not been set up/i.test(err.message)
        && /raise this under a division that is configured/i.test(err.message)
    );
  });

  test('a larger order pulls in the director and the finance partner', () => {
    const requester = store.findUser(JAIRAJ.email);
    // 2.2m INR is just over $25k at the seeded rate.
    const chain = computeChain(store, {
      region: 'IN', purpose: 'Reagent rental kits', requester, totalInr: 4_000_000,
    });
    assert.equal(chain.band.min_usd, 25000);
    assert.equal(chain.band.max_usd, 100000);
    const levels = chain.steps.filter((s) => s.source === 'MATRIX').map((s) => s.level_code);
    assert.deepEqual(levels, ['L1', 'L2', 'L3', 'L3F']);
  });

  test('above $100k is refused with the open-question reason, not guessed at', () => {
    const requester = store.findUser(JAIRAJ.email);
    const chain = computeChain(store, {
      region: 'IN', purpose: 'Reagent rental kits', requester, totalInr: 20_000_000,
    });
    assert.equal(chain.resolved, false);
    const issue = chain.issues.find((i) => i.code === 'BAND_OPEN');
    assert.ok(issue, 'expected a BAND_OPEN issue');
    assert.match(issue.fix, /H2/);
  });

  test('a purpose nobody has named an approver for still routes', () => {
    /*
      Marketing is the case. It used to name a MARKETING role that pointed at nobody, so the
      purpose could not be submitted at all — one of five in that state, including the
      logistics replacement CS actually needs. The requester's row in the sheet was complete
      the whole time; the block came from a second source that has now gone.
    */
    const requester = store.findUser(JAIRAJ.email);
    const chain = computeChain(store, {
      region: 'IN', purpose: 'Marketing', requester, totalInr: 1000,
    });
    assert.equal(chain.resolved, true);
    assert.ok(!chain.issues.some((i) => i.code === 'NO_PURPOSE_APPROVER'),
      'the purpose-approver layer is gone; nothing should raise its issue any more');
    assert.ok(chain.steps.some((s) => s.status !== 'SKIPPED'));
  });

  test('a requester with no matrix row is refused', () => {
    const chain = computeChain(store, {
      region: 'IN', purpose: 'Samples',
      requester: { email: 'nobody@example.com', display_name: 'Nobody At All' },
      totalInr: 1000,
    });
    assert.equal(chain.resolved, false);
    assert.ok(chain.issues.some((i) => i.code === 'NO_MATRIX_ROW'));
  });

  test('the same person appearing twice is asked once', () => {
    const requester = store.findUser('beauden_vasquez@example.com')
      || store.findUser(JAIRAJ.email);
    const chain = computeChain(store, {
      region: 'IN', purpose: 'Samples', requester, totalInr: 1000,
    });
    const emails = chain.steps.filter((s) => s.status !== 'SKIPPED').map((s) => s.assignee_email);
    assert.equal(new Set(emails).size, emails.length, 'an approver is listed twice');
  });
});

// ---------------------------------------------------------------------------

describe('submit', () => {
  test('submitting issues a reference, materialises the chain and mails the first approver', async () => {
    const { request: draft } = await completeDraft();
    const { confirmation_token: token } = reviewDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id);

    const { request } = await submitRequest(store, providers, JAIRAJ, REQUESTER_ROLES, draft.id, token);

    assert.match(request.ref_no, /^IN-NVF-\d{4}-\d{4}$/);
    // Review, not approval: the first pass is a different question and reports differently.
    assert.equal(request.status, 'IN_REVIEW');
    assert.ok(request.submitted_at);

    const current = request.steps.find((s) => s.status === 'CURRENT');
    assert.equal(current.assignee_name, REVIEWER.display_name);

    const mails = store.listMail({ requestId: request.id });
    assert.ok(mails.some((m) => m.template === 'approval-needed' && m.to_address === REVIEWER.email));
    assert.ok(mails.some((m) => m.template === 'submitted' && m.to_address === JAIRAJ.email));
    // Even the reviewer's mail keeps working action links — the platform promise is that
    // every decision can be made from a phone.
    const reviewMail = mails.find((m) => m.template === 'approval-needed');
    // Relative by design — no base URL is baked into the source (ADC scans for that).
    assert.match(reviewMail.action_url, /\/a\/[A-Za-z0-9_-]+\?d=approve$/);
  });

  test('the master rows are pinned at submit, so a later price change cannot rewrite history', async () => {
    const { request: draft } = await completeDraft();
    const { confirmation_token: token } = reviewDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id);
    const { request } = await submitRequest(store, providers, JAIRAJ, REQUESTER_ROLES, draft.id, token);

    const code = request.lines[0].product_code;
    const pinnedPrice = request.snapshot.products[code].list_price_inr;

    store.putProduct({ ...store.getProduct(code), list_price_inr: 999999 });

    assert.equal(store.getRequest(request.id).snapshot.products[code].list_price_inr, pinnedPrice);
    assert.equal(store.getRequest(request.id).totals.inr, request.totals.inr);
  });

  test('submitting without a confirmation token is refused', async () => {
    const { request: draft } = await completeDraft();
    await assert.rejects(
      () => submitRequest(store, providers, JAIRAJ, REQUESTER_ROLES, draft.id, 'not-the-token'),
      (err) => err.status === 409
    );
  });

  test('a token stops matching once the draft changes', async () => {
    const { request: draft } = await completeDraft();
    const { confirmation_token: token } = reviewDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id);

    patchDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id, { header: { contact_person: 'Somebody else' } });

    await assert.rejects(
      () => submitRequest(store, providers, JAIRAJ, REQUESTER_ROLES, draft.id, token),
      (err) => err.status === 409 && /changed/.test(err.message)
    );
  });

  test('references increment without gaps', async () => {
    const refs = [];
    for (let i = 0; i < 3; i += 1) {
      const { request: draft } = await completeDraft();
      const { confirmation_token: token } = reviewDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id);
      const { request } = await submitRequest(store, providers, JAIRAJ, REQUESTER_ROLES, draft.id, token);
      refs.push(request.ref_no);
    }
    assert.deepEqual(refs, ['IN-NVF-2026-0001', 'IN-NVF-2026-0002', 'IN-NVF-2026-0003']);
  });

  test('an abandoned draft burns no reference number', async () => {
    createDraft(store, JAIRAJ, REQUESTER_ROLES, { purpose: 'Samples' });
    const { request: draft } = await completeDraft();
    const { confirmation_token: token } = reviewDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id);
    const { request } = await submitRequest(store, providers, JAIRAJ, REQUESTER_ROLES, draft.id, token);
    assert.equal(request.ref_no, 'IN-NVF-2026-0001');
  });
});

// ---------------------------------------------------------------------------

describe('approvals', () => {
  /** Past the sales-admin review, so the request is with the first band approver. */
  /**
   * A submitted request with more than one approval left after the review.
   *
   * Deliberately over $25,000, which reaches the director and the finance partner. The chain
   * for a small order is short — reviewer, one manager — and got shorter still when the
   * purpose-approver layer went, so a lifecycle test that walks "the next approver" needs a
   * value that actually has one.
   */
  async function submitted() {
    const { request: draft } = await completeDraft(JAIRAJ, REQUESTER_ROLES, 'Samples', 50);
    return pastReview(draft.id);
  }

  test('the reviewer passing it on moves the request from review into approval', async () => {
    const { request: draft } = await completeDraft();
    const request = await submitDraft(draft.id);
    assert.equal(request.status, 'IN_REVIEW');

    const step = holding(request.id);
    const result = await decideStep(
      store, providers, REVIEWER, SALES_ADMIN_ROLES, request.id, step.seq, 'approve', 'Checked the lines'
    );
    assert.equal(result.outcome, 'ROUTED');
    assert.equal(result.request.status, 'IN_APPROVAL');
    // Whoever the chain said would be next when it was materialised at submit.
    assert.equal(result.next.seq, step.seq + 1);
    assert.equal(result.next.source, 'MATRIX');

    const actions = store.listAudit({ entityId: request.id }).map((e) => e.action);
    assert.ok(actions.includes('REVIEW_PASSED'), 'the review pass should read differently to an approval');
  });

  test('approving advances the chain and mails the next approver', async () => {
    const request = await submitted();
    const step = holding(request.id);
    const actor = store.findUser(step.assignee_email);
    const expectedNext = request.steps
      .filter((s) => s.seq > step.seq && s.status !== 'SKIPPED')
      .sort((a, b) => a.seq - b.seq)[0];

    const result = await decideStep(
      store, providers, { email: actor.email, display_name: actor.display_name },
      APPROVER_ROLES, request.id, step.seq, 'approve', 'Fine'
    );

    assert.equal(result.outcome, 'ROUTED');
    assert.equal(result.next.seq, expectedNext.seq);
    assert.equal(result.next.assignee_email, expectedNext.assignee_email);
    assert.equal(result.request.status, 'IN_APPROVAL');

    const mails = store.listMail({ requestId: request.id, to: expectedNext.assignee_email });
    assert.ok(mails.some((m) => m.template === 'approval-needed'));
  });

  test('the last approval completes the chain and hands off to customer service', async () => {
    let request = await submitted();
    // The chain the request itself carries, pinned at submit. Walking it rather than a
    // written-down list is the point: the sheet decides who, and the sheet changes.
    const order = request.steps
      .filter((s) => s.status === 'CURRENT' || s.status === 'PENDING')
      .map((s) => s.seq);
    assert.ok(order.length >= 2, 'this fixture should need more than one approval');

    for (const [index, seq] of order.entries()) {
      const step = store.getRequest(request.id).steps.find((s) => s.status === 'CURRENT');
      assert.equal(step.seq, seq);
      const actor = store.findUser(step.assignee_email);
      const result = await decideStep(
        store, providers, { email: actor.email, display_name: actor.display_name },
        APPROVER_ROLES, request.id, step.seq, 'approve', ''
      );
      request = result.request;
      if (index < order.length - 1) assert.equal(result.outcome, 'ROUTED');
      else assert.equal(result.outcome, 'APPROVED');
    }

    assert.equal(request.status, 'APPROVED');
    const handoffs = store.listMail({ requestId: request.id }).filter((m) => m.template === 'handoff');
    assert.ok(handoffs.length > 0, 'customer service was not told');
  });

  test('rejecting needs a reason, ends the chain, and tells the requester', async () => {
    const request = await submitted();

    const seq = holding(request.id).seq;
    const approver = holder(request.id);

    await assert.rejects(
      () => decideStep(store, providers, approver, APPROVER_ROLES, request.id, seq, 'reject', '   '),
      (err) => err.status === 400
    );

    const result = await decideStep(
      store, providers, approver, APPROVER_ROLES, request.id, seq, 'reject', 'Below NDP for this account.'
    );
    assert.equal(result.request.status, 'REJECTED');
    assert.equal(result.request.reject_reason, 'Below NDP for this account.');
    assert.ok(result.request.steps.filter((s) => s.seq > seq).every((s) => s.status === 'SKIPPED'));

    /*
      Two people are told, and only two.

      Gogan, 25 Aug: "only the requester and sales admin, because then their inboxes will be
      flooded with so many mails." The approvers who already acted are finished with it; the
      sales admin is who actually corrects and re-raises.
    */
    const told = store.listMail({ requestId: request.id })
      .filter((m) => m.template === 'rejected')
      .map((m) => m.to_address)
      .sort();
    assert.deepEqual(told, [JAIRAJ.email, REVIEWER.email].sort());
  });

  test('only the assignee may decide', async () => {
    const request = await submitted();
    const assignee = holder(request.id);
    const someoneElse = notHolder(request.id);
    await assert.rejects(
      () => decideStep(
        store, providers, someoneElse, APPROVER_ROLES, request.id, holding(request.id).seq, 'approve', ''
      ),
      // The refusal names who it is actually with, so the reader knows where to chase it.
      (err) => err.status === 403 && err.message.includes(assignee.display_name)
    );
  });

  test('a step cannot be decided twice', async () => {
    const request = await submitted();
    const seq = holding(request.id).seq;
    const approver = holder(request.id);
    await decideStep(store, providers, approver, APPROVER_ROLES, request.id, seq, 'approve', '');
    await assert.rejects(
      () => decideStep(store, providers, approver, APPROVER_ROLES, request.id, seq, 'approve', ''),
      (err) => err.status === 409
    );
  });

  test('recalling withdraws the request and tells the approver holding it', async () => {
    const request = await submitted();
    const result = await recallRequest(store, providers, JAIRAJ, REQUESTER_ROLES, request.id, 'Wrong customer');

    assert.equal(result.request.status, 'RECALLED');
    // Withdrawing cancels what has not happened yet. A decision already taken stays on the
    // record — the reviewer did read it, and erasing that would falsify the trail.
    const steps = result.request.steps;
    assert.ok(steps.filter((s) => s.status !== 'APPROVED').every((s) => s.status === 'SKIPPED'));
    assert.ok(steps.some((s) => s.status === 'APPROVED' && s.source === 'SALES_ADMIN'));
    assert.ok(store.listMail({ requestId: request.id }).some((m) => m.template === 'recalled'));
  });
});

// ---------------------------------------------------------------------------

describe('email action tokens', () => {
  async function submittedWithToken() {
    const { request: draft } = await completeDraft(JAIRAJ, REQUESTER_ROLES, 'Samples', 50);
    const request = await pastReview(draft.id);

    // The raw token only exists in the rendered mail; recover it the way an approver does.
    // Past review, so the mail to take the token from is the band approver's.
    const approver = holder(request.id);
    const mails = store.listMail({ requestId: request.id })
      .filter((m) => m.template === 'approval-needed' && m.to_address === approver.email);
    const mail = mails[mails.length - 1];
    const token = /\/a\/([A-Za-z0-9_-]+)\?/.exec(mail.action_url)[1];
    return { request, token, approver };
  }

  test('a live token resolves to its step', async () => {
    const { request, token, approver } = await submittedWithToken();
    const resolved = resolveActionToken(store, token);
    assert.equal(resolved.state, TOKEN_STATE.OK);
    assert.equal(resolved.request.id, request.id);
    assert.equal(resolved.step.assignee_email, approver.email);
  });

  test('an unknown token is rejected', () => {
    assert.equal(resolveActionToken(store, 'nonsense').state, TOKEN_STATE.UNKNOWN);
    assert.equal(resolveActionToken(store, '').state, TOKEN_STATE.UNKNOWN);
  });

  test('a token is single-use', async () => {
    const { request, token, approver } = await submittedWithToken();
    await decideStep(
      store, providers, approver, APPROVER_ROLES, request.id, holding(request.id).seq,
      'approve', '', { viaToken: true }
    );
    /*
      Used, so never OK again. It resolves to ACTED rather than UNKNOWN since 23 Sep: a used
      link is kept, retired, so that opening it again — or a colleague opening theirs — says
      who acted and when, instead of "this link has expired". The route refuses ACTED exactly
      as it refused UNKNOWN; see dry-run-defects.test.js.
    */
    const state = resolveActionToken(store, token).state;
    assert.equal(state, TOKEN_STATE.ACTED);
    assert.notEqual(state, TOKEN_STATE.OK);
  });

  test('deciding by email is recorded as such, and is otherwise identical', async () => {
    const { request, token, approver } = await submittedWithToken();
    const resolved = resolveActionToken(store, token);
    await decideStep(
      store, providers, approver, APPROVER_ROLES,
      resolved.request.id, resolved.step.seq, 'approve', 'From my phone', { viaToken: true }
    );
    const after = store.getRequest(request.id);
    const decided = after.steps.find((step) => step.assignee_email === approver.email);
    assert.equal(decided.acted_via, 'email');
    assert.equal(decided.status, 'APPROVED');
    // The next step actually waiting on somebody. A step the chain skipped — the same
    // person named at two levels — sits in between and is not it.
    const next = after.steps.find((step) => step.seq > decided.seq && step.status !== 'SKIPPED');
    assert.equal(next.status, 'CURRENT');
  });

  test('a reminder issues a second token without killing the first', async () => {
    const { request, token } = await submittedWithToken();

    const live = store.getRequest(request.id);
    const step = live.steps.find((s) => s.status === 'CURRENT');
    // Backdate the assignment past the SLA so the sweep picks it up.
    step.assigned_at = new Date(Date.now() - 30 * 86400000).toISOString();
    store.saveRequest(live);

    const swept = await runReminderSweep();
    assert.equal(swept.sent, 1);

    const reminder = store.listMail({ requestId: request.id }).find((m) => m.template === 'reminder');
    assert.ok(reminder, 'no reminder was sent');
    const reminderToken = /\/a\/([A-Za-z0-9_-]+)\?/.exec(reminder.action_url)[1];

    assert.notEqual(reminderToken, token);
    assert.equal(resolveActionToken(store, token).state, TOKEN_STATE.OK, 'the original link stopped working');
    assert.equal(resolveActionToken(store, reminderToken).state, TOKEN_STATE.OK);
  });

  test('a token stops working if the request changed after the mail was sent', async () => {
    const { request, token } = await submittedWithToken();

    // An admin reopens and re-materialises: the content the approver was shown is stale.
    const live = store.getRequest(request.id);
    live.header.city = 'Changed after the mail went out';
    store.saveRequest(live);

    assert.equal(resolveActionToken(store, token).state, TOKEN_STATE.CHANGED);
  });
});

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------

describe('scopes and audit', () => {
  test('an approver sees a request in their inbox only while it is theirs', async () => {
    const { request: draft } = await completeDraft(JAIRAJ, REQUESTER_ROLES, 'Samples', 50);
    const request = await submitDraft(draft.id);
    assert.equal(request.status, 'IN_REVIEW');

    // The first two distinct band approvers on this request's own chain, whoever the sheet
    // made them. A small order does not reach two, so this one is deliberately large enough.
    const pending = request.steps.filter((s) => s.status === 'PENDING');
    const first = store.findUser(pending[0].assignee_email);
    const secondStep = pending.find((s) => s.assignee_email !== pending[0].assignee_email);
    assert.ok(secondStep, 'this fixture needs two distinct approvers after the review');
    const second = store.findUser(secondStep.assignee_email);

    // In review it belongs to the sales admin, and to nobody else.
    assert.equal(listForScope(store, REVIEWER, SALES_ADMIN_ROLES, { scope: 'inbox' }).total, 1);
    assert.equal(listForScope(store, first, APPROVER_ROLES, { scope: 'inbox' }).total, 0);

    await decideStep(
      store, providers, REVIEWER, SALES_ADMIN_ROLES, request.id, holding(request.id).seq, 'approve', 'Checked'
    );
    assert.equal(listForScope(store, REVIEWER, SALES_ADMIN_ROLES, { scope: 'inbox' }).total, 0);
    assert.equal(listForScope(store, first, APPROVER_ROLES, { scope: 'inbox' }).total, 1);
    assert.equal(listForScope(store, second, APPROVER_ROLES, { scope: 'inbox' }).total, 0);

    await decideStep(store, providers, first, APPROVER_ROLES, request.id, holding(request.id).seq, 'approve', '');

    assert.equal(listForScope(store, first, APPROVER_ROLES, { scope: 'inbox' }).total, 0);
    assert.equal(listForScope(store, second, APPROVER_ROLES, { scope: 'inbox' }).total, 1);
  });

  test('a requester cannot list every request', () => {
    assert.throws(
      () => listForScope(store, JAIRAJ, REQUESTER_ROLES, { scope: 'all' }),
      (err) => err.status === 403
    );
    assert.doesNotThrow(() => listForScope(store, ADMIN, ADMIN_ROLES, { scope: 'all' }));
  });

  test('an unrelated user cannot read a request', async () => {
    const { request: draft } = await completeDraft();
    assert.throws(
      () => getRequestDetail(store, { email: 'idika_crawford@example.com', display_name: 'Idika Crawford' }, REQUESTER_ROLES, draft.id),
      (err) => err.status === 403
    );
  });

  test('every action leaves an audit event', async () => {
    const { request: draft } = await completeDraft();
    const request = await pastReview(draft.id);
    await decideStep(
      store, providers, holder(request.id), APPROVER_ROLES, request.id, holding(request.id).seq, 'approve', 'ok'
    );

    const actions = store.listAudit({ entityId: request.id }).map((event) => event.action);
    for (const expected of ['DRAFT_CREATED', 'DRAFT_UPDATED', 'SUBMITTED', 'ROUTED', 'REVIEW_PASSED', 'APPROVED']) {
      assert.ok(actions.includes(expected), `missing audit action ${expected}`);
    }
  });

  test('copying carries the content but not the identity of the original', async () => {
    const { request: draft } = await completeDraft();
    const { confirmation_token: ct } = reviewDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id);
    const { request } = await submitRequest(store, providers, JAIRAJ, REQUESTER_ROLES, draft.id, ct);

    const { request: copy } = copyRequest(store, JAIRAJ, REQUESTER_ROLES, request.id);
    assert.equal(copy.status, 'DRAFT');
    assert.equal(copy.ref_no, null);
    assert.equal(copy.purpose, request.purpose);
    assert.equal(copy.lines.length, request.lines.length);
    assert.notEqual(copy.lines[0].id, request.lines[0].id);
    assert.equal(copy.copied_from, request.ref_no);
  });
});

// ---------------------------------------------------------------------------

describe('master data sync', () => {
  const CSV = 'product_code,description,division,category,list_price_inr\n'
    + 'P-1,Widget one,DBG,Consumable,100\n'
    + 'P-2,Widget two,DBG,Consumable,200\n';

  test('a column header Excel wrapped still matches its alias', () => {
    /*
      The 8 Sep incident, exactly.

      Jorja's sheet heads the price column "List Price 2026 (INR)" with the text wrapped, so
      the cell value carries a literal carriage return between "2026" and "(INR)". Matching
      trimmed the ends and lowercased, and left the newline in the middle — no alias could
      match, the column resolved to nothing, and a FULL run wrote null over the list price of
      all 35,820 products in the middle of a business review.

      A header is words. How the person who made the sheet wrapped them is not information.
    */
    // Built from character codes rather than typed, so the break inside it survives every
    // editor, diff and copy-paste this test passes through. It is the whole point of the test.
    const WRAPPED = `List Price 2026 ${String.fromCharCode(13, 10)}(INR)`;
    const headers = ['Product Code', 'Product Description', 'Division', 'Category', WRAPPED];
    const rows = [{
      'Product Code': 'P-WRAP',
      'Product Description': 'Wrapped header probe',
      Division: 'DBG',
      Category: 'Consumable',
      [WRAPPED]: '4321',
    }];

    const run = stageRun(store, {
      sourceId: 'src_products_in', filename: 'wrapped.xlsx', headers, rows, actor: ADMIN,
    });

    assert.notEqual(run.status, 'FAILED', run.error);
    assert.equal(run.mapping_used.list_price_inr, WRAPPED);
    const added = run.staging.find((entry) => entry.outcome === 'ADDED');
    assert.equal(added.record.product_code, 'P-WRAP');
    assert.equal(added.record.list_price_inr, 4321, 'the price has to come through');
  });

  test('two full feeds for one dataset do not retire each other', () => {
    /*
      From 8 Sep there are two product catalogues: LSG's 35,828 rows from Jorja and CDG's
      1,052 from Gogan, maintained by different people and arriving as different files. "Full"
      means each is the complete truth for its own catalogue — read as the truth for the whole
      dataset, either one withdraws the other entirely the moment it is uploaded, and
      deactivated rows simply stop appearing in search, so nobody would be told.
    */
    store.products.clear();

    const cdg = parseCsv([
      'product_code,description,division,category,list_price_inr',
      'CDG-1,Monolisa probe,CSD,INSTRUMENT,18400',
      '',
    ].join('\n'));
    const first = stageRun(store, {
      sourceId: 'src_products_cdg_in', filename: 'cdg.csv', headers: cdg.headers, rows: cdg.rows, actor: ADMIN,
    });
    applyRun(store, first.id, ADMIN);
    assert.equal(store.getProduct('CDG-1').status, 'ACTIVE');

    // Now the other catalogue, in full, mentioning nothing of the first.
    const lsg = parseCsv(CSV);
    const second = stageRun(store, {
      sourceId: 'src_products_in', filename: 'lsg.csv', headers: lsg.headers, rows: lsg.rows, actor: ADMIN,
    });
    assert.equal(second.stats.deactivated, 0, 'another feed\'s catalogue is not this run\'s to retire');
    applyRun(store, second.id, ADMIN);

    assert.equal(store.getProduct('CDG-1').status, 'ACTIVE', 'CDG survived an LSG upload');
    assert.equal(store.getProduct('P-1').status, 'ACTIVE');
  });

  test('but a feed still retires what it used to carry and no longer does', () => {
    // The guarantee that makes FULL worth having, kept: within its own catalogue, absence
    // from the file still means withdrawn.
    store.products.clear();

    const both = parseCsv(CSV);
    applyRun(store, stageRun(store, {
      sourceId: 'src_products_in', filename: 'both.csv', headers: both.headers, rows: both.rows, actor: ADMIN,
    }).id, ADMIN);
    assert.equal(store.getProduct('P-2').status, 'ACTIVE');

    const fewer = parseCsv([
      'product_code,description,division,category,list_price_inr',
      'P-1,Widget one,DBG,Consumable,100',
      '',
    ].join('\n'));
    const run = stageRun(store, {
      sourceId: 'src_products_in', filename: 'fewer.csv', headers: fewer.headers, rows: fewer.rows, actor: ADMIN,
    });
    applyRun(store, run.id, ADMIN);

    assert.equal(store.getProduct('P-2').status, 'DEACTIVATED');
    assert.equal(store.getProduct('P-1').status, 'ACTIVE');
  });

  test('each catalogue is counted on its own card', () => {
    /*
      Two product feeds, two cards, and until 9 Sep both read "Products · 36,870 records ·
      last sync ..." because the count came from the dataset rather than the feed. Identical
      twins on screen, telling nobody which file was which or whether either had landed.
    */
    store.products.clear();

    const lsg = parseCsv(CSV);
    applyRun(store, stageRun(store, {
      sourceId: 'src_products_in', filename: 'lsg.csv', headers: lsg.headers, rows: lsg.rows, actor: ADMIN,
    }).id, ADMIN);

    const cdg = parseCsv([
      'product_code,description,division,category,list_price_inr',
      'CDG-1,Monolisa probe,CSD,INSTRUMENT,18400',
      '',
    ].join('\n'));
    applyRun(store, stageRun(store, {
      sourceId: 'src_products_cdg_in', filename: 'cdg.csv', headers: cdg.headers, rows: cdg.rows, actor: ADMIN,
    }).id, ADMIN);

    assert.equal(store.datasetStats('PRODUCT', 'src_products_in').active, 2);
    assert.equal(store.datasetStats('PRODUCT', 'src_products_cdg_in').active, 1);
    // Unnarrowed, it is still the whole dataset — which is what a single-feed card shows.
    assert.equal(store.datasetStats('PRODUCT').active, 3);
  });

  test('rows no feed has claimed are reported, not quietly dropped', () => {
    // A dataset can hold rows written before its feeds were told apart. Leaving them out of
    // every card is how a total stops adding up with nobody noticing.
    store.products.clear();
    store.putProduct({ product_code: 'OLD-1', description: 'From before feeds', status: 'ACTIVE' });

    const stats = store.datasetStats('PRODUCT', 'src_products_in');
    assert.equal(stats.active, 0);
    assert.equal(stats.unclaimed, 1);
  });

  test('the seed load ran through the pipeline, so there is real history', () => {
    const runs = store.listSyncRuns({});
    assert.equal(runs.length, 2);
    assert.ok(runs.every((run) => run.status === 'APPLIED'));
    assert.ok(store.datasetStats('PRODUCT').active > 0);
  });

  test('a staged run changes nothing until it is applied', () => {
    const before = store.datasetStats('PRODUCT').active;
    const { headers, rows } = parseCsv(CSV);
    const run = stageRun(store, {
      sourceId: 'src_products_in', filename: 'x.csv', headers, rows, actor: ADMIN,
    });

    assert.ok(['STAGED', 'NEEDS_REVIEW'].includes(run.status), `unexpected status ${run.status}`);
    assert.equal(run.stats.added, 2);
    assert.equal(run.stats.deactivated, before, 'everything absent from the file should be proposed for deactivation');
    assert.equal(store.datasetStats('PRODUCT').active, before, 'the store changed before Apply');

    applyRun(store, run.id, ADMIN);
    assert.equal(store.datasetStats('PRODUCT').active, 2);
  });

  /**
   * Two-field keys, which is where this went wrong.
   *
   * A customer is identified by code *and* partner role. Sync built one string key and the
   * repository built another, and for a single-field product key the two happened to be
   * identical — so products deactivated correctly and customers never did, for as long as
   * the feature has existed. The record is now handed over and keyed once, by the store.
   */
  test('customers deactivate too, despite their two-part key', () => {
    const existing = store.searchCustomers('', { limit: 1 })[0];
    assert.ok(existing.kind, 'the fixture customer should carry a partner role');

    /*
      Every column the master holds a value for, because a FULL extract that omits one is
      refused rather than allowed to blank it — see 'a file that would blank a column the
      master has' in xlsx.test.js. What this test is about is the row that is *not* in the
      file, which is deactivated rather than deleted.
    */
    const csv = [
      'Customer Code,Partner Function,Customer Name,Name 2,Street,City,Region,Postal Code,'
        + 'Country,E-Mail Address,GST Number,PAN Number,Customer classific.,Customer group,'
        + 'Terms of payment,Account group',
      'C-NEW,SHIP_TO,Somebody Else,Lab 2,1 Road,Chennai,TN,600001,IN,lab@example.com,'
        + '29ABCDE1234F1Z5,ABCDE1234F,A,Z1,NT30,ZDOM',
      '',
    ].join('\n');
    const { headers, rows } = parseCsv(csv);
    const run = stageRun(store, {
      sourceId: 'src_customers_in', filename: 'c.csv', headers, rows, actor: ADMIN,
    });
    applyRun(store, run.id, ADMIN);

    const after = store.getCustomer(existing.customer_code, existing.kind);
    assert.ok(after, 'the customer was deleted rather than deactivated');
    assert.equal(after.status, 'DEACTIVATED');
  });

  test('records are deactivated, never deleted', () => {
    const existing = store.searchProducts('', { limit: 1 })[0];
    const { headers, rows } = parseCsv(CSV);
    const run = stageRun(store, { sourceId: 'src_products_in', filename: 'x.csv', headers, rows, actor: ADMIN });
    applyRun(store, run.id, ADMIN);

    const after = store.getProduct(existing.product_code);
    assert.ok(after, 'the record was deleted rather than deactivated');
    assert.equal(after.status, 'DEACTIVATED');
  });

  test('bad rows are rejected individually and reported, not silently dropped', () => {
    // Carries every column the master populates, so the run reaches the row-by-row checks
    // this test is about rather than being refused for a missing one.
    const messy = 'product_code,description,division,category,list_price_inr\n'
      + 'P-1,Good,LSG,Consumable,100\n'
      + ',No code,LSG,Consumable,100\n'
      + 'P-2,Bad price,LSG,Consumable,not-a-number\n'
      + 'P-1,Duplicate,LSG,Consumable,100\n';
    const { headers, rows } = parseCsv(messy);
    const run = stageRun(store, { sourceId: 'src_products_in', filename: 'm.csv', headers, rows, actor: ADMIN });

    // A missing key and an unparseable number are rejected. The repeated P-1 is *not*:
    // rows sharing a natural key are one record with two source rows.
    assert.equal(run.stats.rejected, 2);
    assert.equal(run.stats.added, 1);
    assert.equal(run.stats.coalesced, 1);

    const report = reconciliation(store, run.id);
    assert.equal(report.by_outcome.REJECTED.count, 2);
    // Every rejection is shown, never sampled — a steward has to be able to fix them all.
    assert.equal(report.by_outcome.REJECTED.rows.length, 2);
    assert.ok(report.by_outcome.REJECTED.rows.every((row) => row.message));

    // The merge is reported too, naming the field that disagreed.
    assert.equal(report.merges.count, 1);
    assert.match(report.merges.rows[0].message, /conflicting description/);
  });

  test('a file missing a required column fails as a whole and says which', () => {
    const run = runSyncFromText(store, {
      sourceId: 'src_products_in', filename: 'wrong.csv',
      text: 'foo,bar\n1,2\n', actor: ADMIN, autoApply: true,
    });
    assert.equal(run.status, 'FAILED');
    assert.match(run.error, /product_code/);
  });

  test('column aliases let the real export headers work unchanged', () => {
    const withRealHeaders = 'Material,Material Description,Division,Category,List Price\n'
      + 'M-1,Real world header,DBG,Consumable,500\n';
    const { headers, rows } = parseCsv(withRealHeaders);
    const run = stageRun(store, { sourceId: 'src_products_in', filename: 'r.xlsx', headers, rows, actor: ADMIN });
    assert.equal(run.stats.added, 1);
    assert.ok(['STAGED', 'NEEDS_REVIEW'].includes(run.status));
  });

  test('an applied run cannot be applied twice', () => {
    const { headers, rows } = parseCsv(CSV);
    const run = stageRun(store, { sourceId: 'src_products_in', filename: 'x.csv', headers, rows, actor: ADMIN });
    applyRun(store, run.id, ADMIN);
    assert.throws(() => applyRun(store, run.id, ADMIN), /already applied/);
  });
});

// ---------------------------------------------------------------------------

describe('snapshots', () => {
  test('export and import round-trip a whole working state', async () => {
    const { request: draft } = await completeDraft();
    const request = await pastReview(draft.id);

    const snapshot = JSON.parse(JSON.stringify(await store.exportSnapshot()));

    const empty = await buildTestRepo({ withDemoRequests: false });
    empty.requests.clear();
    empty.products.clear();

    const restored = empty.importSnapshot(snapshot);
    assert.equal(restored.requests, store.requests.size);

    const back = empty.getRequestByRef(request.ref_no);
    assert.ok(back, 'the reference index was not rebuilt');
    assert.equal(back.status, 'IN_APPROVAL');

    // The token index has to be rebuilt too, or every approval link in every inbox dies.
    const mails = store.listMail({ requestId: request.id })
      .filter((m) => m.template === 'approval-needed' && m.to_address === holder(request.id).email);
    const token = /\/a\/([A-Za-z0-9_-]+)\?/.exec(mails[mails.length - 1].action_url)[1];
    assert.equal(resolveActionToken(empty, token).state, TOKEN_STATE.OK);
  });

  test('a foreign file is refused', async () => {
    assert.throws(() => store.importSnapshot({ format: 'something-else' }), /not a snapshot/);
  });
});

// ---------------------------------------------------------------------------

describe('seams', () => {
  test('the assistant is off and says why', () => {
    const described = providers.model.describe();
    assert.equal(described.enabled, false);
    assert.equal(described.state, 'off');
    assert.ok(described.reason);
  });

  test('SAP refuses rather than pretending', async () => {
    await assert.rejects(() => providers.sap.orderStatusByRef('IN-NVF-2026-0001'), (err) => err.status === 501);
    assert.equal(providers.sap.describe().connected, false);
  });

  test('mail is healthy in the dev outbox, so /health stays green', () => {
    assert.equal(providers.mail.isHealthy(), true);
    assert.equal(providers.criticalFailures().length, 0);
  });

  test('every seam reports a state the UI can render honestly', () => {
    /*
      `partial` is the fifth state, and the invoice seam is why.

      It reads an attached invoice PDF for real — that check runs and finds things — but it
      cannot look one up by number, because that needs SAP. Calling it 'configured' would
      claim a lookup that does not exist; calling it 'not-connected' would hide a check that
      does. Neither is true, so the vocabulary grew rather than the copy lying.
    */
    const allowed = ['stub', 'off', 'not-connected', 'partial', 'configured'];
    const all = providers.describeAll();
    for (const [name, seam] of Object.entries(all)) {
      assert.ok(seam.state, `${name} has no state`);
      assert.ok(allowed.includes(seam.state), `${name}: ${seam.state}`);
      // Whatever the state, there has to be something honest to put on screen for it.
      if (seam.copyKey) assert.notEqual(t(seam.copyKey), seam.copyKey, `${name}: ${seam.copyKey} missing`);
      if (seam.bodyKey) assert.notEqual(t(seam.bodyKey), seam.bodyKey, `${name}: ${seam.bodyKey} missing`);
    }
  });
});
