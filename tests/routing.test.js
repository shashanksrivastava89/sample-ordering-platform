/**
 * Who approves what, after the August sheet.
 *
 * The lifecycle suites deliberately assert on the *shape* of a chain and never on names,
 * because the sheet is business data that changes every few weeks. This file is the other
 * half of that bargain: the place where names are asserted on purpose, so a matrix update
 * that changes routing fails somewhere that says so rather than in a lifecycle test that
 * looks unrelated.
 *
 * Everything here traces to something a person said:
 *
 *   - Gogan and Jorja's 20 Aug sheet: CDG's own hierarchy, and the footnote that NIB requests
 *     are raised by the sales admin.
 *   - Jorja: "sales admin also should have access to create and process request and when we
 *     select requester name (Account Manager /FAS) accordingly approval workflow should go".
 *   - Jorja: "we need to incorporate Standard cost ... approval also should trigger on the
 *     basis of standard cost".
 */

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { buildTestRepo } from '../server/repos/index.js';
import { computeChain } from '../server/core/policy.js';
import {
  createDraft, patchDraft, reviewDraft, submitRequest,
} from '../server/core/requests.js';
import { transition } from '../server/core/state-machine.js';
import { getProviders, resetProviders } from '../server/providers/index.js';
import { setRepo } from '../server/repos/index.js';
import { can } from '../server/providers/directory-port.js';
import { shippableCustomer } from './fixtures/customers.js';

let store;

/** Small enough to stay in the base band, so the value is never what is being tested. */
const SMALL = 50_000;

/*
  A fresh store per test, installed globally as well as held locally.

  Most of this file only computes chains and needs the local handle. The submit path goes
  through the request service, which reaches for the installed repo and its providers — so
  both have to point at the same store, or a test quietly exercises a different one.
*/
async function freshStore() {
  const next = await buildTestRepo({ withDemoRequests: false });
  setRepo(next);
  resetProviders();
  return next;
}

before(async () => { store = await freshStore(); });
beforeEach(async () => { store = await freshStore(); });

function chainFor(name, { division = 'LSG', purpose = 'Samples', by = null, ...rest } = {}) {
  const requester = store.findUserByName(name);
  assert.ok(requester, `${name} should be in the directory`);
  const creator = by ? store.findUserByName(by) : requester;
  assert.ok(creator, `${by} should be in the directory`);
  return computeChain(store, {
    region: 'IN',
    division,
    purpose,
    requester,
    createdBy: creator.email,
    totalInr: SMALL,
    ...rest,
  });
}

/** The people a request actually waits on, in order. */
const waitsOn = (chain) => chain.steps
  .filter((s) => s.status !== 'SKIPPED')
  .map((s) => s.assignee_name);

const skipReason = (chain, code) =>
  chain.skipped_levels.find((l) => l.code === code)?.reason ?? null;

// ---------------------------------------------------------------------------

describe('the sheet as imported', () => {
  test('both divisions are configured and share the NVF purposes', () => {
    assert.deepEqual(store.listDivisions('IN').map((d) => d.code), ['LSG', 'CDG']);
    assert.ok(store.listDivisions('IN').every((d) => d.status === 'CONFIGURED'));
    assert.equal(store.listPurposesFor('IN', 'LSG').length, 10);
    assert.equal(store.listPurposesFor('IN', 'CDG').length, 10);
  });

  test('the sales admin is per zone, not one person for the division', () => {
    // The August sheet replaced a single division-wide sales admin with three by zone.
    // Getting this wrong sends every request to the same desk, which is what used to happen.
    const admins = ['Jairaj Ware', 'Gerard Grennan', 'Sheila Keary']
      .map((name) => waitsOn(chainFor(name))[0]);
    assert.deepEqual(admins, ['MSri Kirstin', 'Mcknightsudiksha Uppal', 'Kirsten Hickey']);
  });

  test('CDG routes through its own hierarchy, not LSG borrowed', () => {
    const chain = chainFor('Tiarna Subramaniam Carton', { division: 'CDG' });
    assert.equal(chain.resolved, true, JSON.stringify(chain.issues));
    // Sales admin, then CDG's divisional head — a level that shifted in the August sheet.
    assert.equal(waitsOn(chain)[0], 'Gogan Boylan');
    assert.ok(waitsOn(chain).includes('Beauden Vasquez'));
    assert.ok(!waitsOn(chain).includes('Feargal Butala'), 'that is LSG’s sales manager');
  });

  test('a large CDG order reaches the director and the finance partner', () => {
    const chain = chainFor('Tiarna Subramaniam Carton', { division: 'CDG', totalInr: 4_000_000 });
    assert.ok(waitsOn(chain).includes('Manus Ware'), 'CDG’s director after the August shift');
    assert.ok(waitsOn(chain).includes('TeckSing Ong'));
  });

  test('customer service is told, and LSG’s is a shared mailbox', () => {
    const lsg = chainFor('Jairaj Ware').informed;
    assert.ok(lsg.some((p) => p.email === 'india_orderservice@example.com' && p.mailbox),
      'the sheet names an address here, not a person');
    assert.ok(lsg.every((p) => p.email), 'everyone informed must be reachable');
    assert.ok(lsg.some((p) => p.name === 'Nikita Butala'));

    // CDG names people by zone instead.
    const cdg = chainFor('Anamika Lahiffe', { division: 'CDG' }).informed;
    assert.ok(cdg.some((p) => p.name === 'Mahi Lowe'));
  });

  test('nobody informed is ever an approver', () => {
    const chain = chainFor('Jairaj Ware');
    const approvers = new Set(chain.steps.map((s) => s.assignee_email));
    for (const person of chain.informed) {
      assert.ok(!approvers.has(person.email),
        `${person.name} is informed and must not gate anything`);
    }
  });

  test('the names that used to be marked red route like any other', () => {
    /*
      Eleven cells in the received sheet were written in red, which the business used to mean
      "not final". The platform carried that through as a provisional flag and chipped it on
      the chain. As of 25 Aug the matrix is followed as written, so those cells are ordinary
      cells and nothing anywhere hedges them.
    */
    const chain = chainFor('Ranjit K', { division: 'CDG' });
    assert.ok(waitsOn(chain).includes('M Stacey Kumar'));

    const row = store.findMatrixRow('IN', store.findUserByName('Ranjit K').email, 'CDG');
    assert.ok(!('provisional' in row.levels.L1_sales_manager));
    assert.ok(chain.steps.every((step) => !('provisional' in step)));
  });
});

// ---------------------------------------------------------------------------

describe('the sales admin raising a request', () => {
  test('they are allowed to raise one for somebody else', () => {
    // The capability, not the screen: without it the on-behalf field is refused server-side.
    assert.equal(can(['SALES_ADMIN'], 'request.create'), true);
    assert.equal(can(['SALES_ADMIN'], 'request.onBehalf'), true);
  });

  test('the chain follows the person it is for, not the person typing', () => {
    // Jorja: "when we select requester name (Account Manager /FAS) accordingly approval
    // workflow should go". Gogan entering it must not turn it into a CDG-South chain.
    const own = chainFor('Sheila Keary');
    const byAdmin = chainFor('Sheila Keary', { by: 'Gogan Boylan' });
    assert.deepEqual(waitsOn(byAdmin), waitsOn(own));
  });

  test('a reviewer raising it hands the review to the other one, not to nobody', () => {
    /*
      The sheet's footnote says NIB requests are raised by Gogan or Hritik, and they are the
      named reviewer on every CDG row — as two separate lanes, since the August sheet split
      them.

      So when Gogan raises one, her lane has nothing to review (nobody checks their own work)
      but Hritik's lane still does. Merging by level gives the right answer: the review
      still happens, and it is his. Dropping it entirely would lose a real check, which is
      what an ordinal reading of the lanes did.
    */
    const own = chainFor('Tiarna Subramaniam Carton', { division: 'CDG' });
    const byRani = chainFor('Tiarna Subramaniam Carton', { division: 'CDG', by: 'Gogan Boylan' });

    const offered = (chain) => {
      const step = chain.steps.find((s) => s.source === 'SALES_ADMIN');
      return step ? [step.assignee_name, ...step.alternates.map((a) => a.name)].sort() : null;
    };

    assert.deepEqual(offered(own), ['Gogan Boylan', 'Hritik Bowman']);
    assert.deepEqual(offered(byRani), ['Hritik Bowman'], 'his lane still reviews it');
    assert.deepEqual(
      offered(chainFor('Tiarna Subramaniam Carton', { division: 'CDG', by: 'Hritik Bowman' })),
      ['Gogan Boylan'],
      'and the other way round'
    );
  });

  test('a review nobody is left to do is dropped, and says so', () => {
    // The single-lane case: the one named reviewer is the one raising it, so there is no
    // second desk to fall back on and the level goes.
    const chain = chainFor('Jairaj Ware', { by: 'MSri Kirstin' });
    assert.equal(chain.steps.some((s) => s.source === 'SALES_ADMIN'), false);
    assert.equal(skipReason(chain, 'SA'), 'RAISED_BY_REVIEWER');
    assert.equal(chain.resolved, true, 'a shorter chain is not a broken one');
  });

  test('dropping the review step does not drop anything after it', () => {
    const own = chainFor('Jairaj Ware');
    const byReviewer = chainFor('Jairaj Ware', { by: 'MSri Kirstin' });
    assert.deepEqual(waitsOn(byReviewer), waitsOn(own).slice(1));
    assert.equal(byReviewer.resolved, true);
  });

  test('the other reviewer can still read it when one of them raised it', () => {
    /*
      The August sheet stopped writing "Gogan Boylan/Hritik Bowman" in one cell and gave them
      a row each. That is not cosmetic: they are two lanes, not one desk with two names.

      So when Hritik raises a request, his own lane loses its review step — nobody reviews
      their own work — but Gogan's lane keeps hers. The request is offered both ways: she can
      read it, or the sales manager can simply take it and Hritik's lane is the one that
      wins. Under the old single-desk reading, review would have been skipped outright.
    */
    const bySatinder = chainFor('Tiarna Subramaniam Carton', { division: 'CDG', by: 'Hritik Bowman' });
    assert.equal(bySatinder.lane_count, 2, 'both lanes are still live before anybody acts');

    const first = bySatinder.steps.find((s) => s.status !== 'SKIPPED');
    const offered = [first.assignee_name, ...first.alternates.map((a) => a.name)];
    assert.ok(offered.includes('Gogan Boylan'), 'her lane still starts with a review');
    assert.ok(!offered.includes('Hritik Bowman'), 'his own lane skips straight past him');
  });

  test('the path is pinned at submit and does not follow the sheet afterwards', () => {
    /*
      The engine that narrowed the path as people acted was built, measured against this
      sheet, and rolled back: every multi-row block here is identical after the first step,
      so the narrowing computed what a pinned path computes — at the cost of a request whose
      approvers could change under an approver who had already read it.

      What is left is the useful half. A step can be offered to more than one person, and any
      of them may take it; what comes after does not move.
    */
    const chain = chainFor('Tiarna Subramaniam Carton', { division: 'CDG' });
    const first = chain.steps.find((s) => s.status !== 'SKIPPED');
    assert.ok(first.branching, 'the shared desk is still offered to both');
    assert.deepEqual(
      [first.assignee_name, ...first.alternates.map((a) => a.name)].sort(),
      ['Gogan Boylan', 'Hritik Bowman']
    );

    // Everything after the offered step is one fixed list, whoever takes it.
    const after = chain.steps.filter((s) => s.seq > first.seq && s.status !== 'SKIPPED');
    assert.ok(after.every((s) => !s.branching), 'later steps are not offered to a set');
  });

  test('paths that would disagree after the first step are refused, not guessed', () => {
    /*
      The boundary of the pinned model, made visible. Merging lanes is only honest while they
      agree about what comes next; if a future sheet makes the rest depend on who acts first,
      no single pinned path can describe it. Saying so beats picking one and routing quietly.
    */
    const matrix = store.getMatrix('IN', 'CDG');
    const tiarna = store.findUserByName('Tiarna Subramaniam Carton').email;
    const rows = matrix.rows.map((row) => (
      row.requester === tiarna && (row.lane ?? 0) === 1
        ? {
          ...row,
          levels: {
            ...row.levels,
            L1_sales_manager: {
              state: 'NAMED',
              people: [store.findUserByName('Reva Sheane').email],
            },
          },
        }
        : row));
    store.setMatrix('IN', { ...store.getMatrix('IN'), rows: [
      ...store.getMatrix('IN').rows.filter((r) => r.requester !== tiarna),
      ...rows.filter((r) => r.requester === tiarna),
    ] });

    const chain = chainFor('Tiarna Subramaniam Carton', { division: 'CDG' });
    const issue = chain.issues.find((i) => i.code === 'LANES_DIVERGE');
    assert.ok(issue, 'a sheet the pinned model cannot honour must say so');
    assert.equal(issue.severity, 'blocking');
    assert.match(issue.fix, /decision for the business/);
  });

  test('an unrelated sales admin raising it does not skip the review', () => {
    // Kirsten reviews the LSG North rows; he is nobody's reviewer in CDG, so the CDG desk
    // still has to read it.
    const chain = chainFor('Tiarna Subramaniam Carton', { division: 'CDG', by: 'Kirsten Hickey' });
    assert.equal(chain.steps.find((s) => s.source === 'SALES_ADMIN')?.assignee_name, 'Gogan Boylan');
  });

  test('a skipped review is not reported as a missing one', () => {
    // Two different reasons a lane has no reviewer, and they must not read alike: the sheet
    // left the cell empty or said N/A, or the person raising it is the named reviewer.
    const naRow = chainFor('Ranjit K', { division: 'CDG' });
    assert.equal(skipReason(naRow, 'SA'), 'SKIPPED');
    // Blank and N/A route identically; the notation is kept only so the screen can quote
    // what the author wrote rather than describing an emptiness they did not write.
    assert.equal(naRow.skipped_levels.find((l) => l.code === 'SA').notation, 'N/A');
    assert.ok(!naRow.issues.some((i) => i.code === 'NO_SALES_ADMIN'));

    const raisedByReviewer = chainFor('Tiarna Subramaniam Carton', { division: 'CDG', by: 'Gogan Boylan' });
    assert.ok(!raisedByReviewer.issues.some((i) => i.code === 'NO_SALES_ADMIN'));
  });
});

// ---------------------------------------------------------------------------

describe('standard cost as the approval basis', () => {
  /*
    One setting for the region, not one per purpose.

    Jorja, 25 Aug: "we have to make it uniformity for all type of NVF requests." It has to be
    uniform for a structural reason as well as a business one — the basis decides the USD
    band and the band decides the approvers, so a per-purpose basis would be a way for the
    purpose to change who signs off, which is exactly what the matrix-only rule forbids.
  */
  function setBasis(basis) {
    store.setRegion('IN', { approval_basis: basis });
  }

  test('India ships on list price', () => {
    // Finance has not answered. Until they do the switch exists and nothing uses it — a
    // default that quietly changed routing would be the worst of both, since the difference
    // is invisible on the form.
    assert.equal(store.getRegion('IN').approval_basis, 'LIST_PRICE');
  });

  test('no purpose carries a basis of its own any more', () => {
    for (const purpose of store.listPurposes('IN')) {
      assert.ok(!('approval_basis' in purpose), purpose.purpose);
    }
  });

  test('the region on standard cost is banded on cost, not on list price', () => {
    const listPrice = chainFor('Jairaj Ware', { totalInr: 4_000_000 });
    assert.equal(listPrice.approval_basis, 'LIST_PRICE');
    const withDirector = listPrice.steps.filter((s) => s.status !== 'SKIPPED');
    assert.ok(withDirector.some((s) => s.level_code === 'L3'), 'over $25k reaches the director');

    setBasis('STANDARD_COST');
    const onCost = chainFor('Jairaj Ware', { totalInr: 4_000_000, standardCostInr: 400_000 });
    assert.equal(onCost.approval_basis, 'STANDARD_COST');
    const levels = onCost.steps
      .filter((s) => s.status !== 'SKIPPED')
      .map((s) => s.level_code);
    assert.ok(!levels.includes('L3'), 'a tenth of the value should not reach the director');
  });

  test('the chain says which number decided it', () => {
    // An approver asking "why am I on this one" has to be answerable on the screen.
    setBasis('STANDARD_COST');
    const chain = chainFor('Jairaj Ware', { totalInr: 4_000_000, standardCostInr: 400_000 });
    assert.equal(chain.approval_basis_label, 'standard cost');
    assert.equal(chain.approval_value_inr, 400_000);
    assert.equal(chain.total_inr, 4_000_000, 'the list price is still reported');
    assert.match(chain.basis_note, /standard cost/);
  });

  test('a missing cost is refused, not treated as zero', () => {
    // Zero would drop the request to the shortest chain in the sheet and look exactly like a
    // cheap order. The master not having told us is a different thing from costing nothing.
    setBasis('STANDARD_COST');
    const chain = chainFor('Jairaj Ware', {
      totalInr: 4_000_000, standardCostInr: 0, linesWithoutStandardCost: 2,
    });
    assert.equal(chain.resolved, false);
    const issue = chain.issues.find((i) => i.code === 'NO_STANDARD_COST');
    assert.ok(issue);
    assert.match(issue.message, /2 items have no standard cost/);
  });

  test('a region on list price is untouched by a missing cost', () => {
    const chain = chainFor('Jairaj Ware', { totalInr: 4_000_000, linesWithoutStandardCost: 5 });
    assert.ok(!chain.issues.some((i) => i.code === 'NO_STANDARD_COST'));
    assert.equal(chain.resolved, true);
  });

  test('the same requester gets the same chain whatever the request is for', () => {
    /*
      The rule stated as a test. Division plus requester decide the path; the purpose decides
      what the form asks for and which SAP order type it becomes, and nothing else.

      This is the one that would have caught the old behaviour: a purpose-approver layer put
      Beauden Vasquez — a CDG manager — on the end of an LSG Samples request, and left five of the
      ten purposes unsubmittable because their role table named nobody.
    */
    const shape = (chain) => chain.steps
      .filter((s) => s.status !== 'SKIPPED')
      .map((s) => `${s.level_code}:${s.assignee_email}`)
      .join(' → ');

    const baseline = shape(chainFor('Jairaj Ware', { purpose: 'Samples' }));
    assert.ok(baseline.length > 0);

    for (const purpose of store.listPurposes('IN')) {
      const chain = chainFor('Jairaj Ware', { purpose: purpose.purpose });
      assert.equal(shape(chain), baseline, purpose.purpose);
      assert.equal(chain.resolved, true, `${purpose.purpose} should be routable`);
    }
  });
});

// ---------------------------------------------------------------------------

describe('when routing is refused, the reason is usable', () => {
  test('somebody the matrix no longer lists', () => {
    // Four requesters left the sheet in the August update. "X has no row in the IN LSG
    // approval matrix" is accurate and tells the reader nothing they can do.
    const stranger = { email: 'nobody@example.com', display_name: 'Phyllis Hoffman' };
    const chain = computeChain(store, {
      region: 'IN', division: 'LSG', purpose: 'Samples', requester: stranger, totalInr: SMALL,
    });
    const issue = chain.issues.find((i) => i.code === 'NO_MATRIX_ROW');
    assert.ok(issue, 'the code stays, for support');
    assert.match(issue.message, /Phyllis Hoffman/);
    assert.match(issue.message, /not (in|listed in) the LSG approval matrix/);
    assert.match(issue.fix, /Admin/);
    assert.match(issue.fix, /someone who is listed/);
  });

  test('above the top band, it says what the ceiling is', () => {
    const chain = chainFor('Jairaj Ware', { totalInr: 400_000_000 });
    const issue = chain.issues.find((i) => i.code === 'BAND_OPEN');
    assert.ok(issue);
    assert.match(issue.message, /\$100,000/);
    assert.match(issue.fix, /not a workaround/, 'splitting the order is the obvious wrong move');
  });

  test('a division that is not set up', () => {
    store.setDivisions('IN', [...store.listDivisions('IN'), {
      region: 'IN', code: 'TBD', name: 'A division still being set up', status: 'PENDING',
    }]);
    assert.throws(
      () => createDraft(store, { email: 'jairaj_ware@example.com', display_name: 'Jairaj Ware' },
        ['REQUESTER'], { purpose: 'Samples', division: 'TBD' }),
      (err) => /have not been set up/.test(err.message) && /division that is configured/.test(err.message)
    );
  });
});

// ---------------------------------------------------------------------------

describe('the division follows the requester', () => {
  /*
    The dead end from the 25 Aug demo, in a test.

    Constance Condron is LSG. Picking him on a CDG draft left a request that could never route —
    no row in the CDG matrix — and the only way out was to abandon it and start again, which
    is what happened live on the call. The division and the requester have to agree for a
    request to mean anything, and the requester's own rows in the sheet are the authority on
    which division that is.
  */

  const JAIRAJ = { email: 'jairaj_ware@example.com', display_name: 'Jairaj Ware' };
  const RANI = { email: 'gogan_boylan@example.com', display_name: 'Gogan Boylan' };
  const REQUESTER_ROLES = ['REQUESTER'];
  const ADMIN_ROLES = ['SALES_ADMIN'];

  /** Somebody the sheet places in a division other than this one. */
  function someoneIn(division) {
    const row = store.getMatrix('IN').rows.find((r) => r.group === division);
    assert.ok(row, `the sheet should have a ${division} row`);
    return store.findUser(row.requester);
  }

  test('picking a requester from another division moves the draft', () => {
    const draft = createDraft(store, RANI, ADMIN_ROLES, {
      purpose: 'Samples',
      requester_email: someoneIn('CDG').email,
    });
    assert.equal(draft.division, 'CDG');

    const lsgPerson = someoneIn('LSG');
    const { request } = patchDraft(store, RANI, ADMIN_ROLES, draft.id, {
      header: { requester_email: lsgPerson.email },
    });

    assert.equal(request.division, 'LSG', 'the draft should follow the person it is for');
  });

  test('and the chain is recomputed for the new division', () => {
    const draft = createDraft(store, RANI, ADMIN_ROLES, {
      purpose: 'Samples',
      requester_email: someoneIn('CDG').email,
    });
    const lsgPerson = someoneIn('LSG');
    const { validation } = patchDraft(store, RANI, ADMIN_ROLES, draft.id, {
      header: { requester_email: lsgPerson.email },
    });

    assert.ok(!validation.chain.issues.some((i) => i.code === 'NO_MATRIX_ROW'),
      'the new requester has a row, so the chain must resolve against it');
    assert.equal(validation.chain.division, 'LSG');
  });

  test('somebody in one division only is left where they are', () => {
    const draft = createDraft(store, JAIRAJ, REQUESTER_ROLES, { purpose: 'Samples' });
    const before = draft.division;
    const { request } = patchDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id, {
      header: { requester_email: JAIRAJ.email, city: 'Bengaluru' },
    });
    assert.equal(request.division, before);
  });

  test('a request in flight never moves under its approvers', () => {
    /*
      The other half of the rule, and the more important one. A submitted request is pinned:
      an approver who read a chain finds the same chain when they come back to it. Following
      the requester is a drafting convenience, not a licence to re-route live work.
    */
    const draft = createDraft(store, RANI, ADMIN_ROLES, {
      purpose: 'Samples',
      requester_email: someoneIn('LSG').email,
    });
    const stored = store.getRequest(draft.id);
    stored.status = 'IN_APPROVAL';
    store.saveRequest(stored);

    const cdgPerson = someoneIn('CDG');
    assert.throws(
      () => patchDraft(store, RANI, ADMIN_ROLES, draft.id, {
        header: { requester_email: cdgPerson.email },
      }),
      (err) => err.status === 409 || err.status === 403
    );
    assert.equal(store.getRequest(draft.id).division, 'LSG');
  });

  test('a sales admin with no lane of their own is told what to do about it', () => {
    /*
      Kirsten Hickey raises for the reps and has no row himself, so a request in his own name
      cannot route. It used to fail at submit as "rules do not allow you to submit this
      request", which reads as a fault in his account rather than as "say who this is for".
    */
    const kirsten = store.findUserByName('Kirsten Hickey');
    assert.ok(kirsten, 'the sheet should name Kirsten Hickey as a sales admin');
    assert.deepEqual(store.divisionsForUser('IN', kirsten.email), [],
      'a sales admin has no lane of their own');

    const chain = computeChain(store, {
      region: 'IN',
      division: 'LSG',
      requester: kirsten,
      createdBy: kirsten.email,
      totalInr: 50_000,
    });
    const issue = chain.issues.find((i) => i.code === 'NO_MATRIX_ROW');
    assert.ok(issue);
    assert.match(issue.message, /You are not listed/);
    assert.match(issue.fix, /Choose the sales person/);
  });

  test('raising it for a rep instead routes down the rep\'s lane', () => {
    const rep = someoneIn('LSG');
    const kirsten = store.findUserByName('Kirsten Hickey');
    const chain = computeChain(store, {
      region: 'IN',
      division: 'LSG',
      requester: rep,
      createdBy: kirsten.email,
      totalInr: 50_000,
    });
    assert.equal(chain.resolved, true);
    assert.ok(chain.steps.some((s) => s.status !== 'SKIPPED'));
  });
});

// ---------------------------------------------------------------------------

describe('a sales admin can finish what they start', () => {
  /*
    "Rules do not allow you to submit this request."

    That is what the screen said during the 25 Aug review when a sales admin tried to raise
    one for a rep, and it had two causes stacked on top of each other. The first was the
    requester defaulting to the admin, who has no row in the sheet — fixed by asking who it
    is for. The second was this: `canEdit` establishes that the draft is theirs, and then the
    state machine asks a *different* question — do you hold one of the owner roles — and
    SALES_ADMIN is not one of them, because a sales admin is not a requester.

    So the draft could be created, filled in and reviewed, and refused at the final step. The
    message reads as a broken account rather than as a rule, which is why it took a live demo
    to find.
  */

  const KIRSTEN = { email: 'kirsten_hickey@example.com', display_name: 'Kirsten Hickey' };
  const ADMIN_ROLES = ['SALES_ADMIN'];

  test('the state machine still refuses somebody with no claim on the draft', () => {
    // The gate is ownership, not the role list — so it has to keep saying no to a stranger.
    assert.throws(
      () => transition('DRAFT', 'SUBMITTED', { roles: ['CSR'] }),
      (err) => err.status === 403
    );
  });

  test('raising for a rep and submitting it works end to end', async () => {
    const rep = store.findUserByName('Constance Condron');
    assert.ok(rep, 'the sheet should name Constance Condron');

    const draft = createDraft(store, KIRSTEN, ADMIN_ROLES, {
      purpose: 'Samples',
      requester_email: rep.email,
    });
    const product = store.searchProducts('', { limit: 1 })[0];
    const customer = shippableCustomer(store);

    const { validation } = patchDraft(store, KIRSTEN, ADMIN_ROLES, draft.id, {
      header: {
        sold_to_customer: customer.customer_code,
        sold_to_name: customer.name,
        case_number: 'N/A',
        ship_to_customer: customer.customer_code,
        ship_to_name: customer.name,
        address: customer.address.street || 'Street',
        city: customer.address.city || 'City',
        foc_justification: 'Evaluation units for a customer trial.',
      },
      lines: [{
        product_code: product.product_code,
        description: product.description,
        qty: 1,
        unit_price_inr: product.list_price_inr,
        line_attrs: { lot_number: '006D1750' },
      }],
    });

    assert.equal(validation.can_submit, true, JSON.stringify(validation.todo));

    const { confirmation_token: token } = reviewDraft(store, KIRSTEN, ADMIN_ROLES, draft.id);
    const { request } = await submitRequest(
      store, getProviders(), KIRSTEN, ADMIN_ROLES, draft.id, token
    );

    assert.ok(['SUBMITTED', 'IN_REVIEW', 'IN_APPROVAL'].includes(request.status), request.status);
    assert.ok(request.ref_no, 'a submitted request has a number');
    // And it routes down the rep's lane, not the admin's — the admin has none.
    assert.equal(request.requester_email, rep.email);
    assert.ok(request.steps.some((s) => s.status !== 'SKIPPED'));
  });
});
