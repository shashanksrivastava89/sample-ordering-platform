/**
 * Sales admin review — the round trip.
 *
 * A request can be raised by anyone in the requester group, so the first pass is a detailed
 * one by someone who does this all day. What makes that pass useful rather than just
 * another approval is what the reviewer can do: correct the request themselves, or send it
 * back with a note. These tests cover both, plus the two things that are easy to get wrong
 * about them — that a send-back is not a rejection, and that a correction which moves the
 * order into a different value band pulls in the approvers that band requires.
 *
 * Also here: draft saving. The form no longer writes as you type, so the tests assert that
 * validating writes nothing and that a run of real saves collapses into one audit event.
 */

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { getProviders, resetProviders } from '../server/providers/index.js';
import {
  createDraft, patchDraft, previewDraft, reviewDraft, submitRequest, decideStep,
  returnToRequester, getRequestDetail, canEdit,
} from '../server/core/requests.js';
import { shippableCustomer } from './fixtures/customers.js';

let store;
let providers;

const JAIRAJ = { email: 'jairaj_ware@example.com', display_name: 'Jairaj Ware' };
const RANBIR = { email: 'ranbir_barrqushi@example.com', display_name: 'Ranbir Barrqushi' };
/** The reviewer the sheet names for Jairaj; resolved per store, see reviewerFor below. */
let REVIEWER;
/** Somebody who is definitely not the reviewer, for the "only they may act" cases. */
const NOT_THE_REVIEWER = { email: 'kirsten_hickey@example.com', display_name: 'Kirsten Hickey' };

const REQUESTER_ROLES = ['REQUESTER'];
const APPROVER_ROLES = ['APPROVER'];
const SALES_ADMIN_ROLES = ['SALES_ADMIN'];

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


/** A complete, submittable Samples draft for Jairaj. */
function completeDraft({ qty = 1 } = {}) {
  const draft = createDraft(store, JAIRAJ, REQUESTER_ROLES, { purpose: 'Samples' });
  const product = store.searchProducts('', { limit: 1 })[0];
  const customer = shippableCustomer(store);

  return patchDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id, {
    header: {
      sold_to_customer: customer.customer_code,
      sold_to_name: customer.name,
      case_number: 'N/A',
      ship_to_customer: customer.customer_code,
      ship_to_name: customer.name,
      address: customer.address.street || 'Street',
      city: customer.address.city || 'City',
      state: customer.address.state || 'State',
      postal_code: customer.address.postal_code || '000000',
      // Samples asks for these; without them the draft is not submittable.
      foc_justification: 'Evaluation units for a customer trial.',
      nib_testing_code: 'NIB-TEST-1',
      rr_contract_number: 'RR-1',
    },
    lines: [{
      product_code: product.product_code,
      description: product.description,
      qty,
      unit_price_inr: product.list_price_inr,
      // Free text on every product now, so any string is a valid lot.
      line_attrs: {
        lot_number: '006D1750',
        mfg_date: '2026-01-01',
        expiry: '2027-01-01',
      },
    }],
  });
}

async function inReview({ qty = 1 } = {}) {
  const { request: draft } = completeDraft({ qty });
  const { confirmation_token: token } = reviewDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id);
  const { request } = await submitRequest(store, providers, JAIRAJ, REQUESTER_ROLES, draft.id, token);
  return request;
}

const holding = (id) => store.getRequest(id).steps.find((s) => s.status === 'CURRENT');

before(async () => { store = await freshStore(); providers = getProviders(); REVIEWER = reviewerFor(JAIRAJ); });
beforeEach(async () => { store = await freshStore(); providers = getProviders(); REVIEWER = reviewerFor(JAIRAJ); });

// ---------------------------------------------------------------------------

describe('who may review', () => {
  /*
    Nobody edits a request that is out for review. Not the requester, and not the reviewer
    holding it.

    The reviewer could until 8 Sep, so that a wrong pack size need not cost a day. Kirstin
    made the objection that ended it — the requester never learns what was changed on their
    behalf, and they are the one who answers for the request — and Gogan agreed in the room.
    The reviewer sends it back instead, which is slower and leaves a record.
  */
  test('the reviewer holding it cannot edit it either', async () => {
    const request = await inReview();

    assert.throws(
      () => patchDraft(store, REVIEWER, SALES_ADMIN_ROLES, request.id, {
        header: { ...request.header, city: 'Bengaluru' },
      }),
      (err) => err.status === 403,
      'the reviewer holding the request must be refused like everybody else'
    );
    assert.equal(store.getRequest(request.id).header.city, request.header.city, 'and nothing moved');
  });

  test('nor may the requester, the next approver, or another sales admin', async () => {
    const request = await inReview();

    assert.equal(canEdit(request, JAIRAJ, REQUESTER_ROLES), false);
    assert.equal(canEdit(request, REVIEWER, SALES_ADMIN_ROLES), false);
    assert.equal(canEdit(request, NOT_THE_REVIEWER, APPROVER_ROLES), false);
  });

  test('the requester is told who is holding it, because their next move is to ask them', async () => {
    const request = await inReview();
    assert.throws(
      () => patchDraft(store, JAIRAJ, REQUESTER_ROLES, request.id, { header: { city: 'Nope' } }),
      (err) => err.status === 403 && err.message.includes(REVIEWER.display_name)
    );
  });
});

// ---------------------------------------------------------------------------

describe('sending a request back for edits', () => {
  test('a send-back needs a reason', async () => {
    const request = await inReview();
    await assert.rejects(
      () => returnToRequester(store, providers, REVIEWER, SALES_ADMIN_ROLES, request.id, '  '),
      (err) => err.status === 400
    );
  });

  test('sending back keeps the request alive, its number, and its history', async () => {
    const request = await inReview();
    const result = await returnToRequester(
      store, providers, REVIEWER, SALES_ADMIN_ROLES, request.id, 'Ship-to is the billing address.'
    );

    assert.equal(result.request.status, 'RETURNED');
    assert.equal(result.request.ref_no, request.ref_no, 'the reference must survive a send-back');
    assert.equal(result.request.return_reason, 'Ship-to is the billing address.');
    assert.equal(result.request.return_count, 1);
    // Not a rejection: no step was killed off and the chain is intact. Steps the chain
    // itself skipped - one person named at two levels, a level below the value band - are a
    // different thing, and they are meant to still be there with their reason.
    assert.equal(result.request.reject_reason ?? null, null);
    assert.ok(result.request.steps.every((s) => s.status !== 'REJECTED'));
    assert.ok(
      result.request.steps.filter((s) => s.status === 'SKIPPED')
        .every((s) => s.skipped_reason),
      'a skipped step must say why'
    );

    const mail = store.listMail({ requestId: request.id }).find((m) => m.template === 'returned');
    assert.ok(mail, 'the requester was not told');
    assert.equal(mail.to_address, JAIRAJ.email);
    assert.match(mail.text, /Ship-to is the billing address\./);
  });

  test('a returned request becomes editable by the requester again', async () => {
    const request = await inReview();
    await returnToRequester(store, providers, REVIEWER, SALES_ADMIN_ROLES, request.id, 'Wrong city');

    const returned = store.getRequest(request.id);
    assert.equal(canEdit(returned, JAIRAJ, REQUESTER_ROLES), true);

    const { request: patched } = patchDraft(store, JAIRAJ, REQUESTER_ROLES, request.id, {
      header: { ...returned.header, city: 'Chennai' },
    });
    assert.equal(patched.header.city, 'Chennai');
  });

  test('resubmitting starts a fresh round through the whole chain', async () => {
    /*
      In August a resubmission resumed where it stopped — back to the reviewer, with the
      approvals below them still standing. That was cheaper and wrong: an approver who signed
      a request for four units did not sign one for forty, and the requester can change
      anything between the send-back and the resubmit.

      So it is a new round: a chain recomputed from the matrix and the new total, everybody
      asked again, and the previous round kept as history.
    */
    const request = await inReview();
    await returnToRequester(store, providers, REVIEWER, SALES_ADMIN_ROLES, request.id, 'Wrong city');

    const returned = store.getRequest(request.id);
    assert.equal(returned.rounds.length, 1, 'the returned round is filed');
    assert.equal(returned.rounds[0].returned_by.role, 'REVIEWER');

    patchDraft(store, JAIRAJ, REQUESTER_ROLES, request.id, {
      header: { ...returned.header, city: 'Chennai' },
      change_note: 'Corrected the ship-to city to Chennai.',
    });

    const { confirmation_token: token } = reviewDraft(store, JAIRAJ, REQUESTER_ROLES, request.id);
    const { request: again } = await submitRequest(
      store, providers, JAIRAJ, REQUESTER_ROLES, request.id, token
    );

    assert.equal(again.status, 'IN_REVIEW');
    assert.equal(again.ref_no, request.ref_no, 'the number survives — that is the point');
    assert.equal(again.round, 2);
    assert.equal(again.return_reason, null, 'the old note is cleared once it is fixed');
    assert.equal(again.returned_by, null);
    assert.equal(again.change_note, 'Corrected the ship-to city to Chennai.');
    assert.equal(holding(request.id).assignee_email, REVIEWER.email, 'the reviewer reads it again');
    assert.ok(again.resubmitted_at);
    assert.equal(again.submitted_at, request.submitted_at,
      'the clock runs from the first submission, so reports measure the whole journey');

    // Every step is fresh — nothing carries an approval from the round that was sent back.
    assert.ok(again.steps.every((step) => step.status !== 'APPROVED'));

    const actions = store.listAudit({ entityId: request.id }).map((e) => e.action);
    assert.ok(actions.includes('RETURNED'));
    assert.ok(actions.includes('RESUBMITTED'));
  });

  test('the note is required on a resubmission, and only then', async () => {
    // Round 1 has nothing to have changed. Round 2 does, and every approver reads the note
    // before the form — a blank one costs each of them a diff they have to do by eye.
    const request = await inReview();
    await returnToRequester(store, providers, REVIEWER, SALES_ADMIN_ROLES, request.id, 'Wrong city');

    const returned = store.getRequest(request.id);
    const { validation } = patchDraft(store, JAIRAJ, REQUESTER_ROLES, request.id, {
      header: { ...returned.header, city: 'Chennai' },
    });
    assert.equal(validation.fields.change_note.state, 'error');
    assert.equal(validation.can_submit, false);

    const after = patchDraft(store, JAIRAJ, REQUESTER_ROLES, request.id, {
      change_note: 'Corrected the ship-to city.',
    });
    assert.equal(after.validation.can_submit, true);
  });

  test('an approver can send it back too, and it comes back to them', async () => {
    // New on 3 Sep. In August an approver had two answers, and "this is nearly right" had to
    // be a rejection or a phone call.
    const request = await inReview();
    await decideStep(
      store, providers, REVIEWER, SALES_ADMIN_ROLES, request.id, holding(request.id).seq, 'approve', 'ok'
    );
    const approver = store.findUser(holding(request.id).assignee_email);

    const { request: returned } = await returnToRequester(
      store, providers,
      { email: approver.email, display_name: approver.display_name },
      APPROVER_ROLES, request.id, 'The quantity is twice what the trial needs.'
    );

    assert.equal(returned.status, 'RETURNED');
    assert.equal(returned.returned_by.role, 'APPROVER');
    assert.equal(returned.returned_by.email, approver.email);
    assert.equal(returned.rounds[0].steps.filter((s) => s.status === 'APPROVED').length, 1,
      'the reviewer had already passed it, and the history says so');
  });

  test('the reviewer may send back but may not reject', async () => {
    // Rejecting is a decision about whether the company should give this away. The reviewer's
    // pass is about whether the form is right, and those are different questions.
    const request = await inReview();
    await assert.rejects(
      () => decideStep(
        store, providers, REVIEWER, SALES_ADMIN_ROLES, request.id,
        holding(request.id).seq, 'reject', 'No'
      ),
      (err) => err.status === 403
    );
  });
});

// ---------------------------------------------------------------------------

describe('what a reviewer does instead of editing', () => {
  test('the trail records a send-back, and no edit', async () => {
    /*
      The behaviour that replaced editing in place. It is slower by a round trip and that is
      the point: the reason is written down, the requester makes the change themselves, and
      the diff on the next round says what moved.

      A value band crossed by that change still pulls in the approvers it needs — that used
      to be the job of a downstream recompute on the reviewer's edit, and it is now the whole
      chain being rebuilt at resubmit. See rounds.test.js, 'a bigger order pulls in the
      approvers the new band needs'.
    */
    const request = await inReview();
    const reason = 'The ship-to city is Mumbai but the lab is in Pune.';

    const { request: returned } = await returnToRequester(
      store, providers, REVIEWER, SALES_ADMIN_ROLES, request.id, reason
    );

    assert.equal(returned.status, 'RETURNED');
    assert.equal(returned.return_reason, reason);

    const actions = store.listAudit({ entityId: request.id }).map((e) => e.action);
    assert.ok(!actions.includes('REVIEW_EDITED'), 'nothing writes a review edit any more');
  });

  test('and the requester can then change it, which the reviewer could not', async () => {
    const request = await inReview();
    await returnToRequester(
      store, providers, REVIEWER, SALES_ADMIN_ROLES, request.id,
      'Wrong contact — the samples are for Dr Pike in the lab.'
    );

    const before = store.getRequest(request.id);
    const { request: edited } = patchDraft(store, JAIRAJ, REQUESTER_ROLES, request.id, {
      header: { ...before.header, contact_person: 'Dr Pike' },
      change_note: 'Changed the delivery contact to Dr Pike, who runs the lab.',
    });

    assert.equal(edited.header.contact_person, 'Dr Pike');
    const actions = store.listAudit({ entityId: request.id }).map((e) => e.action);
    assert.ok(actions.includes('DRAFT_UPDATED'), 'their own edit, in their own name');
  });
});

// ---------------------------------------------------------------------------

describe('draft saving', () => {
  test('validating a change writes nothing and audits nothing', () => {
    const { request: draft } = completeDraft();
    const auditBefore = store.listAudit({ entityId: draft.id }).length;
    const cityBefore = store.getRequest(draft.id).header.city;

    const result = previewDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id, {
      header: { ...draft.header, city: 'Somewhere Else' },
    });

    assert.equal(result.saved, false);
    assert.ok(result.validation, 'the point of a dry run is still to get the answer');
    assert.equal(store.getRequest(draft.id).header.city, cityBefore, 'a dry run must not write');
    assert.equal(store.listAudit({ entityId: draft.id }).length, auditBefore);
  });

  test('a dry run still returns the totals and the chain the form renders', () => {
    const { request: draft } = completeDraft();
    const line = store.getRequest(draft.id).lines[0];

    const result = previewDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id, {
      lines: [{ ...line, qty: 7 }],
    });

    assert.equal(result.totals.inr, (line.unit_price_inr || 0) * 7);
    assert.ok(result.validation.chain.steps.length > 0);
    assert.equal(result.lines[0].qty, 7);
  });

  test('a run of saves by one person collapses into a single audit event', () => {
    const { request: draft } = completeDraft();
    const editsBefore = store.listAudit({ entityId: draft.id })
      .filter((e) => e.action === 'DRAFT_UPDATED').length;

    for (const contact of ['A', 'B', 'C', 'D']) {
      patchDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id, {
        header: { ...store.getRequest(draft.id).header, contact_person: contact },
      });
    }

    const edits = store.listAudit({ entityId: draft.id }).filter((e) => e.action === 'DRAFT_UPDATED');
    assert.equal(edits.length, editsBefore, 'four more saves should not be four more audit rows');
    // The one row carries the count, so nothing about the activity is hidden.
    assert.ok(edits[0].after.saves >= 5, `expected a save count, got ${edits[0].after.saves}`);
    assert.equal(store.getRequest(draft.id).header.contact_person, 'D');
  });

  test('a different actor starts a new audit event rather than joining the last one', () => {
    // Two people writing to one request is now only an admin stepping in on a draft, which
    // is exactly when the trail must not fold their work into the requester's.
    const { request: draft } = completeDraft();
    const ADMIN = { email: 'shashank_srivastava@example.com', display_name: 'Shashank Srivastava' };

    patchDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id, {
      header: { ...store.getRequest(draft.id).header, contact_person: 'One' },
    });
    patchDraft(store, ADMIN, ['PLATFORM_ADMIN'], draft.id, {
      header: { ...store.getRequest(draft.id).header, contact_person: 'Two' },
    });

    const edits = store.listAudit({ entityId: draft.id })
      .filter((e) => e.action === 'DRAFT_UPDATED');
    assert.equal(edits.length, 2, 'one run each, not one run between them');
    assert.deepEqual([...new Set(edits.map((e) => e.actor))].sort(),
      [ADMIN.email, JAIRAJ.email].sort());
    assert.equal(store.getRequest(draft.id).header.contact_person, 'Two');
  });

  test('decisions are never coalesced away', async () => {
    const request = await inReview();
    await decideStep(
      store, providers, REVIEWER, SALES_ADMIN_ROLES, request.id, holding(request.id).seq, 'approve', 'ok'
    );
    const next = store.findUser(holding(request.id).assignee_email);
    await decideStep(
      store, providers, { email: next.email, display_name: next.display_name },
      APPROVER_ROLES, request.id, holding(request.id).seq, 'approve', 'ok'
    );

    const actions = store.listAudit({ entityId: request.id }).map((e) => e.action);
    assert.equal(actions.filter((a) => a === 'REVIEW_PASSED').length, 1);
    assert.equal(actions.filter((a) => a === 'APPROVED').length, 1);
  });
});

// ---------------------------------------------------------------------------

describe('attachments reach the approvers', () => {
  test('an attached file is named in the approval mail and carried to the provider', async () => {
    const { request: draft } = completeDraft();
    const { addAttachment } = await import('../server/core/requests.js');
    addAttachment(store, JAIRAJ, REQUESTER_ROLES, draft.id, {
      filename: 'customer-request.pdf',
      content_type: 'application/pdf',
      content_base64: Buffer.from('a pdf would go here').toString('base64'),
    });

    const { confirmation_token: token } = reviewDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id);
    const { request } = await submitRequest(store, providers, JAIRAJ, REQUESTER_ROLES, draft.id, token);

    const mail = store.listMail({ requestId: request.id })
      .find((m) => m.template === 'approval-needed');
    assert.match(mail.text, /customer-request\.pdf/);
    // Metadata on the mail record, bytes left on the request — one copy, not one per approver.
    assert.equal(mail.attachments.length, 1);
    assert.equal(mail.attachments[0].filename, 'customer-request.pdf');
    assert.equal(mail.attachments[0].content_base64, undefined);
  });

  test('customer service get them too, which is the desk that needs them', async () => {
    /*
      Nikita asked directly on 25 Aug — "this email, including all the attachments" — and the
      handoff was the one approval mail that did not carry them. His team is the only one that
      has to act on the paperwork rather than agree with a decision about it, so it was
      exactly the wrong mail to leave them off.
    */
    const { request: draft } = completeDraft();
    const { addAttachment } = await import('../server/core/requests.js');
    addAttachment(store, JAIRAJ, REQUESTER_ROLES, draft.id, {
      filename: 'invoice-INV-9001.pdf',
      content_type: 'application/pdf',
      content_base64: Buffer.from('the invoice being referenced').toString('base64'),
    });

    const { confirmation_token: token } = reviewDraft(store, JAIRAJ, REQUESTER_ROLES, draft.id);
    let { request } = await submitRequest(store, providers, JAIRAJ, REQUESTER_ROLES, draft.id, token);

    for (let guard = 0; guard < 10; guard += 1) {
      const step = store.getRequest(request.id).steps.find((s) => s.status === 'CURRENT');
      if (!step) break;
      const actor = store.findUser(step.assignee_email);
      const result = await decideStep(
        store, providers, { email: actor.email, display_name: actor.display_name },
        ['APPROVER', 'SALES_ADMIN'], request.id, step.seq, 'approve', ''
      );
      request = result.request;
      if (request.status === 'APPROVED') break;
    }
    assert.equal(request.status, 'APPROVED');

    const handoffs = store.listMail({ requestId: request.id })
      .filter((m) => m.template === 'handoff');
    assert.ok(handoffs.length > 0, 'customer service should have been told');
    for (const mail of handoffs) {
      assert.equal(mail.attachments.length, 1, `${mail.to_address} should get the file`);
      assert.equal(mail.attachments[0].filename, 'invoice-INV-9001.pdf');
    }
  });

  test('the detail payload never carries attachment bytes', async () => {
    const { request: draft } = completeDraft();
    const { addAttachment } = await import('../server/core/requests.js');
    addAttachment(store, JAIRAJ, REQUESTER_ROLES, draft.id, {
      filename: 'quote.pdf',
      content_type: 'application/pdf',
      content_base64: Buffer.from('bytes').toString('base64'),
    });

    const detail = getRequestDetail(store, JAIRAJ, REQUESTER_ROLES, draft.id);
    assert.equal(detail.request.attachments.length, 1);
    assert.equal(detail.request.attachments[0].content_base64, undefined);
    assert.ok(detail.request.attachments[0].size > 0);
  });
});
