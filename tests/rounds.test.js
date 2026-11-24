/**
 * A request that came back.
 *
 * The 3 Sep check-in turned the NVF from a thing with one outcome into a case. Its number
 * survives a send-back by anyone in the chain, the requester fixes it, and it goes round
 * again — the whole chain, recomputed, everybody asked afresh.
 *
 * The expensive part is deliberate. An approver who signed a request for four units did not
 * sign one for forty, and between a send-back and a resubmit the requester can change
 * anything. Resuming where it stopped was cheaper and made an approval mean less than it
 * looked like it meant. What makes the cost bearable is the note and the diff: an approver
 * asked a second time can see what moved rather than reading the whole form again.
 */

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { getProviders, resetProviders } from '../server/providers/index.js';
import {
  createDraft, patchDraft, reviewDraft, submitRequest, decideStep, returnToRequester,
  recallRequest, copyRequest, canView, listForScope, getRequestDetail,
} from '../server/core/requests.js';
import { buildReviewModel } from '../server/core/review.js';
import { diffContent, headerLabelsFrom } from '../shared/diff.js';
import { shippableCustomer } from './fixtures/customers.js';

let store;
let providers;

const JAIRAJ = { email: 'jairaj_ware@example.com', display_name: 'Jairaj Ware' };
const REQUESTER_ROLES = ['REQUESTER'];
const SALES_ADMIN_ROLES = ['SALES_ADMIN'];
const APPROVER_ROLES = ['APPROVER'];
const ADMIN_ROLES = ['PLATFORM_ADMIN'];

async function freshStore() {
  const next = await buildTestRepo({ withDemoRequests: false });
  setRepo(next);
  resetProviders();
  providers = getProviders();
  return next;
}

before(async () => { store = await freshStore(); });
beforeEach(async () => { store = await freshStore(); });

const holding = (id) => store.getRequest(id).steps.find((s) => s.status === 'CURRENT');
const actorFor = (email) => {
  const user = store.findUser(email);
  return { email: user.email, display_name: user.display_name };
};

/** A submitted request sitting with its reviewer. */
async function inReview({ qty = 1 } = {}) {
  const draft = createDraft(store, JAIRAJ, REQUESTER_ROLES, { purpose: 'Samples' });
  const product = store.searchProducts('', { limit: 1 })[0];
  const customer = shippableCustomer(store);

  patchDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id, {
    header: {
      sold_to_customer: customer.customer_code,
      sold_to_name: customer.name,
      ship_to_customer: customer.customer_code,
      ship_to_name: customer.name,
      contact_person: 'Mr Shah',
      foc_justification: 'Evaluation units for the customer trial agreed on 12 Jul.',
    },
    lines: [{
      product_code: product.product_code,
      description: product.description,
      qty,
      unit_price_inr: product.list_price_inr,
    }],
  });

  const { confirmation_token: token } = reviewDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id);
  const { request } = await submitRequest(store, providers, JAIRAJ, REQUESTER_ROLES, draft.id, token);
  return request;
}

/** Fix it and send it round again. */
async function resubmit(id, { note = 'Corrected the delivery contact.', header = {}, lines } = {}) {
  const current = store.getRequest(id);
  patchDraft(store, JAIRAJ, REQUESTER_ROLES, id, {
    change_note: note,
    header: { ...current.header, ...header },
    ...(lines ? { lines } : {}),
  });
  const { confirmation_token: token } = reviewDraft(store, JAIRAJ, REQUESTER_ROLES, id);
  const { request } = await submitRequest(store, providers, JAIRAJ, REQUESTER_ROLES, id, token);
  return request;
}

// ---------------------------------------------------------------------------

describe('who can send a request back', () => {
  test('the reviewer can, and is recorded as the reviewer', async () => {
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);

    const { request: returned } = await returnToRequester(
      store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'The delivery contact is wrong.'
    );

    assert.equal(returned.status, 'RETURNED');
    assert.equal(returned.returned_by.role, 'REVIEWER');
    assert.equal(returned.returned_by.email, reviewer.email);
    assert.equal(returned.return_count, 1);
  });

  test('an approver can, and is recorded as an approver', async () => {
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await decideStep(store, providers, reviewer, SALES_ADMIN_ROLES, request.id,
      holding(request.id).seq, 'approve', '');

    const approver = actorFor(holding(request.id).assignee_email);
    const { request: returned } = await returnToRequester(
      store, providers, approver, APPROVER_ROLES, request.id, 'Twice what the trial needs.'
    );

    assert.equal(returned.returned_by.role, 'APPROVER');
    assert.equal(returned.returned_by.email, approver.email);
  });

  test('somebody the step was never offered to cannot', async () => {
    const request = await inReview();
    await assert.rejects(
      () => returnToRequester(store, providers, JAIRAJ, REQUESTER_ROLES, request.id, 'let me at it'),
      (err) => err.status === 403
    );
  });

  test('an alternate on the step can, and takes the step over', async () => {
    // A step offered to a shared desk belongs to whoever picks it up. The decision path
    // already worked this way and the send-back path did not, so an alternate could approve
    // a request but not send it back.
    const request = await inReview();
    const step = holding(request.id);
    const alternates = (step.candidates?.length ? step.candidates : [])
      .filter((c) => String(c.email).toLowerCase() !== String(step.assignee_email).toLowerCase());
    if (!alternates.length) return; // this requester's row names one person; nothing to assert

    const alternate = actorFor(alternates[0].email);
    const { request: returned } = await returnToRequester(
      store, providers, alternate, SALES_ADMIN_ROLES, request.id, 'Wrong account on the ship-to.'
    );
    const archived = returned.rounds.at(-1).steps.find((s) => s.seq === step.seq);
    assert.equal(archived.acted_by, alternate.email, 'the trail says who actually acted');
  });

  test('an admin override can, and needs no step of their own', async () => {
    const request = await inReview();
    const admin = { email: 'admin@example.com', display_name: 'Platform admin' };
    const { request: returned } = await returnToRequester(
      store, providers, admin, ADMIN_ROLES, request.id, 'Raised against the wrong division.'
    );
    assert.equal(returned.status, 'RETURNED');
  });

  test('a reason is required, always', async () => {
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await assert.rejects(
      () => returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, '   '),
      (err) => err.status === 400
    );
  });
});

// ---------------------------------------------------------------------------

describe('the round that was sent back', () => {
  test('it is filed with what its approvers actually read', async () => {
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'Wrong contact');

    const [round1] = store.getRequest(request.id).rounds;
    assert.equal(round1.round, 1);
    assert.equal(round1.outcome, 'RETURNED');
    assert.equal(round1.content.header.contact_person, 'Mr Shah', 'the content is what they saw, before the fix');
    assert.ok(round1.steps.length);
    assert.equal(round1.change_note, null, 'nothing opened round 1');
    assert.deepEqual(round1.changes, []);
  });

  test('archived steps carry no live action tokens', async () => {
    // A token is a capability, not a record. Leaving one in an archived round would let a
    // mail from round 1 act on a request that is now in round 3.
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'Wrong contact');

    const [round1] = store.getRequest(request.id).rounds;
    assert.ok(round1.steps.every((s) => s.action_tokens === undefined));
  });

  test('it is archived before the requester edits, not after', async () => {
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'Wrong contact');

    patchDraft(store, JAIRAJ, REQUESTER_ROLES, request.id, {
      header: { ...store.getRequest(request.id).header, contact_person: 'Ms Rao' },
    });
    assert.equal(store.getRequest(request.id).rounds[0].content.header.contact_person, 'Mr Shah');
  });
});

// ---------------------------------------------------------------------------

describe('going round again', () => {
  test('the whole chain is rebuilt, and nobody keeps their approval', async () => {
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await decideStep(store, providers, reviewer, SALES_ADMIN_ROLES, request.id,
      holding(request.id).seq, 'approve', '');
    const approver = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, approver, APPROVER_ROLES, request.id, 'Wrong contact');

    const again = await resubmit(request.id, { header: { contact_person: 'Ms Rao' } });

    assert.equal(again.round, 2);
    assert.equal(again.rounds.length, 1);
    assert.ok(again.steps.every((s) => s.status !== 'APPROVED'),
      'the reviewer signed round 1; round 2 is a different request to them');
    assert.equal(holding(request.id).assignee_email, reviewer.email,
      'and it starts again at the top of the chain');
  });

  test('a bigger order pulls in the approvers the new band needs', async () => {
    // The reason resuming was wrong. The requester can change the value between the send-back
    // and the resubmit, and the people the old chain named are not the people the new one does.
    const request = await inReview({ qty: 1 });
    const before = store.getRequest(request.id).steps.filter((s) => s.status !== 'SKIPPED').length;

    const reviewer = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'Too few units');

    // Enough to land in the $25k–$100k band, worked out from the real price and rate rather
    // than guessed: above $100k the sheet has no agreed path at all, and the test would then
    // be asserting that an unroutable request is unroutable.
    const product = store.searchProducts('', { limit: 1 })[0];
    const rate = store.getFxRate('IN', 'INR', 'USD').rate;
    const qty = Math.ceil(40000 / (product.list_price_inr * rate));

    const again = await resubmit(request.id, {
      note: 'Increased the quantity to cover the whole trial.',
      lines: [{
        product_code: product.product_code,
        description: product.description,
        qty,
        unit_price_inr: product.list_price_inr,
      }],
    });

    const after = again.steps.filter((s) => s.status !== 'SKIPPED').length;
    assert.ok(after > before, 'a bigger band needs more approvers than a small one');
    assert.notEqual(again.band?.band, request.band?.band, 'and it is a different band');
  });

  test('the number, the history and the first submission date all survive', async () => {
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'Wrong contact');
    const again = await resubmit(request.id, { header: { contact_person: 'Ms Rao' } });

    assert.equal(again.ref_no, request.ref_no);
    assert.equal(again.submitted_at, request.submitted_at,
      'reports measure the whole journey, not the last leg of it');
    assert.ok(again.resubmitted_at);
    assert.equal(again.return_count, 1, 'how many times it went back is kept');
  });

  test('the send-back is cleared only when it is actually sent', async () => {
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'Wrong contact');
    const again = await resubmit(request.id, { header: { contact_person: 'Ms Rao' } });

    assert.equal(again.return_reason, null);
    assert.equal(again.returned_by, null);
    assert.equal(again.returned_at, null);
  });

  test('three rounds stack up in order', async () => {
    const request = await inReview();
    for (const contact of ['Ms Rao', 'Dr Pike']) {
      const holder = actorFor(holding(request.id).assignee_email);
      await returnToRequester(store, providers, holder, SALES_ADMIN_ROLES, request.id, `Not ${contact}`);
      await resubmit(request.id, { note: `Changed the contact to ${contact}.`, header: { contact_person: contact } });
    }
    const live = store.getRequest(request.id);
    assert.equal(live.round, 3);
    assert.deepEqual(live.rounds.map((r) => r.round), [1, 2]);
  });

  test('and read as one conversation, in the order it happened', async () => {
    // Who said what, in what capacity, oldest first — a send-back, the note that answered it,
    // the next send-back, the next note. The diff is separate; this is the people talking.
    const request = await inReview();
    for (const contact of ['Ms Rao', 'Dr Pike']) {
      const holder = actorFor(holding(request.id).assignee_email);
      await returnToRequester(store, providers, holder, SALES_ADMIN_ROLES, request.id, `Not ${contact}`);
      await resubmit(request.id, { note: `Changed the contact to ${contact}.`, header: { contact_person: contact } });
    }
    const { thread } = buildReviewModel(store, store.getRequest(request.id));

    assert.deepEqual(thread.map((m) => [m.kind, m.round, m.role, m.text]), [
      ['sent_back', 1, 'REVIEWER', 'Not Ms Rao'],
      ['note', 2, 'REQUESTER', 'Changed the contact to Ms Rao.'],
      ['sent_back', 2, 'REVIEWER', 'Not Dr Pike'],
      ['note', 3, 'REQUESTER', 'Changed the contact to Dr Pike.'],
    ]);
    assert.ok(thread.every((m) => m.by && m.at), 'every message names its author and its time');
  });

  test('recall still works from a request that was sent back', async () => {
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'Wrong contact');
    const { request: recalled } = await recallRequest(
      store, providers, JAIRAJ, REQUESTER_ROLES, request.id, 'No longer needed'
    );
    assert.equal(recalled.status, 'RECALLED');
  });

  test('a copy is a new request, not the next round of an old one', async () => {
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'Wrong contact');

    const { request: copy } = copyRequest(store, JAIRAJ, REQUESTER_ROLES, request.id);
    assert.equal(copy.round, 0);
    assert.deepEqual(copy.rounds, []);
    assert.equal(copy.change_note, null);
    assert.deepEqual(copy.changes, []);
  });
});

// ---------------------------------------------------------------------------

describe('the note and the diff', () => {
  test('the note is required on a resubmission and reaches the approver', async () => {
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'Wrong contact');

    const note = 'Changed the delivery contact to Ms Rao, who actually runs the lab.';
    const again = await resubmit(request.id, { note, header: { contact_person: 'Ms Rao' } });

    assert.equal(again.change_note, note);
    const model = buildReviewModel(store, store.getRequest(request.id));
    assert.equal(model.round.number, 2);
    assert.equal(model.round.change_note, note);
    assert.equal(model.round.previous.reason, 'Wrong contact');
    assert.equal(model.round.previous.returned_by.role, 'REVIEWER');
  });

  test('the diff lists what moved, and nothing else', async () => {
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'Wrong contact');
    const again = await resubmit(request.id, { header: { contact_person: 'Ms Rao' } });

    const keys = again.changes.map((c) => c.key);
    assert.deepEqual(keys, ['contact_person']);
    assert.equal(again.changes[0].before, 'Mr Shah');
    assert.equal(again.changes[0].after, 'Ms Rao');
    assert.equal(again.changes[0].change, 'CHANGED');
  });

  test('a changed quantity is reported with the new total beside it', async () => {
    const request = await inReview({ qty: 1 });
    const reviewer = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'Too few');

    const product = store.searchProducts('', { limit: 1 })[0];
    const again = await resubmit(request.id, {
      note: 'Increased the quantity.',
      lines: [{
        product_code: product.product_code,
        description: product.description,
        qty: 3,
        unit_price_inr: product.list_price_inr,
      }],
    });

    const kinds = again.changes.map((c) => c.kind);
    assert.ok(kinds.includes('line'));
    assert.ok(kinds.includes('total'), 'the consequence of the change is reported too');
    assert.equal(again.changes.at(-1).kind, 'total', 'and it comes last');
  });

  test('the requester sees the diff before they send it, not after', async () => {
    /*
      The review screen showed the *stored* diff, which on a request just sent back is the
      empty list from the round before — so it printed "nothing on the form changed" over a
      form the requester had spent ten minutes editing.

      While it is theirs it is recomputed; once it has gone it is pinned, because the pinned
      one is what the approvers were shown.
    */
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'Wrong contact');

    patchDraft(store, JAIRAJ, REQUESTER_ROLES, request.id, {
      header: { ...store.getRequest(request.id).header, contact_person: 'Ms Rao' },
      change_note: 'Fixed the contact.',
    });

    const preview = buildReviewModel(store, store.getRequest(request.id));
    assert.deepEqual(preview.round.changes.map((c) => c.key), ['contact_person']);
    assert.equal(preview.round.changes[0].after, 'Ms Rao');

    // And once it is with the approvers, it is the stored one.
    const again = await resubmit(request.id, { note: 'Fixed the contact.', header: { contact_person: 'Ms Rao' } });
    const sent = buildReviewModel(store, store.getRequest(again.id));
    assert.deepEqual(sent.round.changes, again.changes);
  });

  test('round 1 has no diff, because there is nothing to compare against', async () => {
    const request = await inReview();
    assert.deepEqual(request.changes, []);
    assert.equal(request.round, 1);
  });

  test('the note is covered by the confirmation token', async () => {
    // It is the first thing the reviewer and every approver read. Editing it after they were
    // mailed would change what they were told without invalidating the link that told them.
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'Wrong contact');

    patchDraft(store, JAIRAJ, REQUESTER_ROLES, request.id, { change_note: 'Fixed the contact.' });
    const { confirmation_token: token } = reviewDraft(store, JAIRAJ, REQUESTER_ROLES, request.id);
    patchDraft(store, JAIRAJ, REQUESTER_ROLES, request.id, { change_note: 'Actually, something else.' });

    await assert.rejects(
      () => submitRequest(store, providers, JAIRAJ, REQUESTER_ROLES, request.id, token),
      (err) => err.status === 409
    );
  });

  test('empty and unset are the same answer', () => {
    const labels = headerLabelsFrom(store.getPublishedTemplate('IN', 'NVF'));
    const base = { purpose: 'Samples', header: {}, lines: [], attachments: [], totals: { inr: 0 } };
    const changes = diffContent(
      { ...base, header: { state: null } },
      { ...base, header: { state: '' } },
      { headerLabels: labels }
    );
    assert.deepEqual(changes, []);
  });
});

// ---------------------------------------------------------------------------

describe(`what an earlier round's approver can still see`, () => {
  test('they keep access, and the request stays under "decided by you"', async () => {
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await decideStep(store, providers, reviewer, SALES_ADMIN_ROLES, request.id,
      holding(request.id).seq, 'approve', '');
    const approver = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, approver, APPROVER_ROLES, request.id, 'Wrong contact');
    await resubmit(request.id, { header: { contact_person: 'Ms Rao' } });

    const live = store.getRequest(request.id);
    assert.equal(canView(live, reviewer, []), true,
      'they signed round 1 and are about to be asked again');

    const decided = listForScope(store, reviewer, [], { scope: 'decided' });
    assert.ok(decided.rows.some((r) => r.id === request.id),
      'their own record of what they approved must not quietly lose round 1');
  });

  test('the timeline carries the earlier rounds, newest first', async () => {
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'Wrong contact');
    await resubmit(request.id, { header: { contact_person: 'Ms Rao' } });

    const detail = getRequestDetail(store, JAIRAJ, REQUESTER_ROLES, request.id);
    assert.equal(detail.timeline.rounds.length, 1);
    assert.equal(detail.timeline.rounds[0].round, 1);
    assert.equal(detail.timeline.rounds[0].return_reason, 'Wrong contact');
  });
});

// ---------------------------------------------------------------------------

describe('approval, after a round', () => {
  test('approving again completes it, and the approval date is fresh', async () => {
    const request = await inReview();
    const reviewer = actorFor(holding(request.id).assignee_email);
    await returnToRequester(store, providers, reviewer, SALES_ADMIN_ROLES, request.id, 'Wrong contact');
    await resubmit(request.id, { header: { contact_person: 'Ms Rao' } });

    for (let guard = 0; guard < 10; guard += 1) {
      const step = holding(request.id);
      if (!step) break;
      await decideStep(store, providers, actorFor(step.assignee_email),
        ['APPROVER', 'SALES_ADMIN'], request.id, step.seq, 'approve', '');
    }

    const live = store.getRequest(request.id);
    assert.equal(live.status, 'APPROVED');
    assert.ok(live.approved_at);
    assert.equal(live.round, 2);
  });
});
