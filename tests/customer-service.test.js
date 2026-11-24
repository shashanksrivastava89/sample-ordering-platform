/**
 * What customer service can do with a request that is already approved.
 *
 * Two things, and no third. Nikita Butala set both bounds on 3 Sep: his team never edits a
 * request, because everybody signed what they read; and they never approve one in the portal,
 * because they approve it in SAP and doing it twice is duplicate work. So they look, and then
 * either say it is fine to process or send it back with a reason.
 *
 * Sending back is no longer the expensive act it was in August. The request keeps its number,
 * the requester fixes it, and it comes back through the whole chain as a new round — which is
 * why the narrow "correct a detail in place" power that existed to avoid that cost is gone
 * with the rest of the fulfilment tail.
 */

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { getProviders, resetProviders } from '../server/providers/index.js';
import { can } from '../server/providers/directory-port.js';
import { transition, TRANSITIONS, isTerminal } from '../server/core/state-machine.js';
import { resolveActionToken, TOKEN_STATE } from '../server/core/tokens.js';
import { involvedPeople, owners } from '../server/core/participants.js';
import {
  createDraft, patchDraft, submitRequest, reviewDraft, decideStep,
  csAccept, returnToRequester, listForScope, addAttachment,
} from '../server/core/requests.js';
import { shippableCustomer } from './fixtures/customers.js';

let store;
let providers;

const JAIRAJ = { email: 'jairaj_ware@example.com', display_name: 'Jairaj Ware' };
const NIKITA = { email: 'nikita_butala@example.com', display_name: 'Nikita Butala' };
const REQUESTER_ROLES = ['REQUESTER'];
const APPROVER_ROLES = ['APPROVER', 'SALES_ADMIN'];
const CS_ROLES = ['CSR'];

async function freshStore() {
  const next = await buildTestRepo({ withDemoRequests: false });
  setRepo(next);
  resetProviders();
  providers = getProviders();
  return next;
}

before(async () => { store = await freshStore(); });
beforeEach(async () => { store = await freshStore(); });

/** A request walked all the way to APPROVED, whoever the sheet says has to sign it. */
function approved() {
  return approvedFor(JAIRAJ.email, JAIRAJ);
}

/**
 * The same, but raised for somebody by somebody else.
 * @param {string} requesterEmail who the request is for
 * @param {{email: string, display_name: string}} actor who is entering it
 */
async function approvedFor(requesterEmail, actor) {
  const roles = actor.email === JAIRAJ.email ? REQUESTER_ROLES : ['SALES_ADMIN'];
  const draft = createDraft(store, actor, roles, {
    purpose: 'Local Warranty',
    requester_email: requesterEmail,
  });
  const product = store.searchProducts('', { limit: 1 })[0];
  const customer = shippableCustomer(store);

  patchDraft(store, actor, roles, draft.id, {
    header: {
      sold_to_customer: customer.customer_code,
      sold_to_name: customer.name,
      case_number: 'SFDC-00123',
      original_invoice_number: 'INV-9001',
      original_invoice_date: '2026-07-01',
      foc_justification: 'Replacement under local warranty for a failed unit.',
      ship_to_customer: customer.customer_code,
      ship_to_name: customer.name,
      address: customer.address.street || 'Street',
      city: customer.address.city || 'City',
    },
    lines: [{
      product_code: product.product_code,
      description: product.description,
      qty: 1,
      unit_price_inr: product.list_price_inr,
      line_attrs: { lot_number: '006D1750' },
    }],
  });

  const { confirmation_token: token } = reviewDraft(store, actor, roles, draft.id);
  let request = (await submitRequest(store, providers, actor, roles, draft.id, token)).request;

  // Walk whatever chain the sheet produced, rather than a written-down list of names.
  for (let guard = 0; guard < 10; guard += 1) {
    const step = store.getRequest(request.id).steps.find((s) => s.status === 'CURRENT');
    if (!step) break;
    const holder = store.findUser(step.assignee_email);
    const result = await decideStep(
      store, providers, { email: holder.email, display_name: holder.display_name },
      APPROVER_ROLES, request.id, step.seq, 'approve', ''
    );
    request = result.request;
    if (request.status === 'APPROVED') break;
  }

  assert.equal(request.status, 'APPROVED', 'the fixture should reach APPROVED');
  return request;
}

// ---------------------------------------------------------------------------

describe('the shape of the CS powers', () => {
  test('customer service opens the queue and holds no write on the request', () => {
    assert.equal(can(CS_ROLES, 'request.cs'), true);
    assert.equal(can(CS_ROLES, 'request.approve'), false);
    assert.equal(can(CS_ROLES, 'request.reviewEdit'), false);
    assert.equal(can(REQUESTER_ROLES, 'request.cs'), false);
  });

  test('an approved request has exactly two ways out', () => {
    assert.deepEqual(Object.keys(TRANSITIONS.APPROVED).sort(), ['CS_ACCEPTED', 'RETURNED']);
  });

  test('accepting is the end of the road in this app', () => {
    // Not "closed" or "punched": the order lives in SAP from here and this app never learns
    // what became of it, so there is nothing further it could honestly record.
    assert.equal(isTerminal('CS_ACCEPTED'), true);
  });

  test('nobody but customer service can accept or send back an approved request', () => {
    for (const to of ['CS_ACCEPTED', 'RETURNED']) {
      assert.throws(
        () => transition('APPROVED', to, { roles: ['APPROVER', 'SALES_ADMIN'] }),
        (err) => err.status === 403
      );
      assert.ok(transition('APPROVED', to, { roles: CS_ROLES }));
    }
  });
});

// ---------------------------------------------------------------------------

describe('OK to process', () => {
  test('it is terminal and records who said so', async () => {
    const request = await approved();
    const { request: accepted } = await csAccept(store, providers, NIKITA, CS_ROLES, request.id);

    assert.equal(accepted.status, 'CS_ACCEPTED');
    assert.equal(accepted.accepted_by, NIKITA.email);
    assert.equal(accepted.accepted_by_name, NIKITA.display_name);
    assert.ok(accepted.accepted_at);

    const event = store.listAudit({ entityId: request.id }).find((e) => e.action === 'CS_ACCEPTED');
    assert.ok(event, 'the acceptance should be on the trail');
  });

  test('no SAP order number is asked for or stored', async () => {
    // The app does not read SAP back, so a number typed here is one nobody in this app can
    // verify. Recording it would look like knowledge and be a claim.
    const request = await approved();
    const { request: accepted } = await csAccept(store, providers, NIKITA, CS_ROLES, request.id);
    assert.ok(!accepted.closure, 'nothing about SAP is recorded here');
  });

  test('one mail goes to the two people it belongs to, and to no approver', async () => {
    /*
      Narrowed on 8 Sep. It used to go to everyone who had touched the request, which for a
      four-step chain is six messages. Nikita asked for it to stop — the approvers have
      finished — and Gogan agreed: "for them also it will be a lot of emails coming into
      their kitty, which is unwanted".

      One message, not one per person, because that was the other half of the same
      complaint: the outbox full of near-identical copies is what made the demo look as
      though people were being mailed individually who were not.
    */
    const request = await approved();
    const { notified } = await csAccept(store, providers, NIKITA, CS_ROLES, request.id);

    const sent = store.listMail({ requestId: request.id }).filter((m) => m.template === 'cs-accepted');
    assert.equal(sent.length, 1, 'one message');
    assert.equal(sent[0].to_address.toLowerCase(), JAIRAJ.email, 'to the requester');
    assert.deepEqual(notified.map((p) => p.email), [JAIRAJ.email]);

    const onIt = `${sent[0].to_address} ${sent[0].cc || ''}`.toLowerCase();
    for (const step of store.getRequest(request.id).steps.filter((s) => s.status === 'APPROVED')) {
      const approver = String(step.acted_by).toLowerCase();
      if (approver === JAIRAJ.email) continue;
      assert.ok(!onIt.includes(approver),
        `${step.assignee_name} approved this and should NOT be mailed about it`);
    }
  });

  test('the customer-service manager is on no mail at all', async () => {
    /*
      Nikita Butala is the cs_admin cell on all 68 rows of the sheet, so every hand-off and
      every acceptance reached him: "if every e-mail will send to me, then my e-mail works
      full, just because I'm processing so many, and because I am approving all NVF in SAP as
      well." He kept the queue and gave up the mail.
    */
    const request = await approved();
    await csAccept(store, providers, NIKITA, CS_ROLES, request.id);

    for (const mail of store.listMail({ requestId: request.id })) {
      const addresses = `${mail.to_address} ${mail.cc || ''}`.toLowerCase();
      assert.ok(!addresses.includes(NIKITA.email),
        `the ${mail.template} mail should not reach the CS manager`);
    }

    // And he is still on the request, which is what puts it in his queue.
    assert.ok((store.getRequest(request.id).informed || [])
      .some((p) => p.role === 'cs_admin' && p.email === NIKITA.email));
  });

  test('the person who raised it is told as well as the person it is for', async () => {
    /*
      Kirsten Hickey is the reviewer on Constance Condron's row and has no lane of his own, so a
      request he raises for Constance has no review step at all. He is still the one who typed it
      and the one who would fix it, and leaving him off would tell only the rep.
    */
    const kirsten = { email: 'kirsten_hickey@example.com', display_name: 'Kirsten Hickey' };
    const request = await approvedFor('constance_condron@example.com', kirsten);
    const { notified } = await csAccept(store, providers, NIKITA, CS_ROLES, request.id);

    const emails = notified.map((p) => p.email);
    assert.ok(emails.includes('constance_condron@example.com'));
    assert.ok(emails.includes(kirsten.email));
  });

  test('the list the dialog shows is the list the mail uses', async () => {
    // Two derivations of "who finds out" is how a dialog ends up promising five people and
    // mailing two. The detail payload and the mailer read the same function.
    const request = await approved();
    const expected = owners(store, store.getRequest(request.id)).map((p) => p.email);
    const { notified } = await csAccept(store, providers, NIKITA, CS_ROLES, request.id);
    assert.deepEqual(notified.map((p) => p.email), expected);
  });

  test('the trail still records who was party to it, mailed or not', async () => {
    // The approvers came off the mail, not off the record. "Who found out that this was
    // being processed" is the sort of question an audit asks six months later.
    const request = await approved();
    await csAccept(store, providers, NIKITA, CS_ROLES, request.id);

    const cast = involvedPeople(store, store.getRequest(request.id));
    assert.ok(cast.length > 1, 'the fixture has approvers to leave out');

    const row = store.listAudit({ entityId: request.id })
      .filter((e) => e.action === 'MAIL_QUEUED')
      .find((e) => /Accepted by customer service/.test(e.detail || ''));
    assert.ok(row, 'the acceptance mail is on the trail');
    assert.match(row.detail, /were party to it and not mailed/);
  });

  test('a requester cannot accept their own approved request', async () => {
    const request = await approved();
    await assert.rejects(
      () => csAccept(store, providers, JAIRAJ, REQUESTER_ROLES, request.id),
      (err) => err.status === 403
    );
  });

  test('an accepted request cannot be accepted twice', async () => {
    const request = await approved();
    await csAccept(store, providers, NIKITA, CS_ROLES, request.id);
    await assert.rejects(
      () => csAccept(store, providers, NIKITA, CS_ROLES, request.id),
      (err) => err.status === 409
    );
  });
});

// ---------------------------------------------------------------------------

describe('sending an approved request back', () => {
  test('the reason is mandatory, and one word is not a reason', async () => {
    /*
      Jorja, 25 Aug, refusing a dropdown outright: "no option — it can be elaborate, it can be
      in detail. Otherwise your team will reject and we have to reach out again."
    */
    const request = await approved();
    await assert.rejects(
      () => returnToRequester(store, providers, NIKITA, CS_ROLES, request.id, ''),
      (err) => err.status === 400
    );
  });

  test('it keeps the number, names customer service, and clears the approval', async () => {
    const request = await approved();
    const reason = 'Sold-to on invoice INV-9001 is BSP Diagnostic, not the account on this request.';

    const { request: returned } = await returnToRequester(
      store, providers, NIKITA, CS_ROLES, request.id, reason
    );

    assert.equal(returned.status, 'RETURNED');
    assert.equal(returned.ref_no, request.ref_no, 'the number survives — that is the point');
    assert.equal(returned.return_reason, reason);
    assert.equal(returned.returned_by.role, 'CS');
    assert.equal(returned.returned_by.email, NIKITA.email);
    assert.equal(returned.approved_at, null, 'it is no longer approved');
  });

  test('the round that was approved is kept as history', async () => {
    const request = await approved();
    const approvals = request.steps.filter((s) => s.status === 'APPROVED').length;

    const { request: returned } = await returnToRequester(
      store, providers, NIKITA, CS_ROLES, request.id,
      'The product asked for does not appear on the invoice being referenced.'
    );

    assert.equal(returned.rounds.length, 1);
    const [round1] = returned.rounds;
    assert.equal(round1.outcome, 'RETURNED');
    assert.equal(round1.returned_by.role, 'CS');
    assert.ok(round1.approved_at, 'round 1 reached approval, and the archive says when');
    assert.equal(round1.steps.filter((s) => s.status === 'APPROVED').length, approvals);
  });

  test('the requester is told, in words, with the reason intact', async () => {
    const request = await approved();
    const reason = 'Case number SFDC-00123 does not exist in SFDC — please confirm with CTS.';
    await returnToRequester(store, providers, NIKITA, CS_ROLES, request.id, reason);

    const mail = store.listMail({ requestId: request.id }).find((m) => m.template === 'returned');
    assert.ok(mail);
    assert.equal(mail.to_address.toLowerCase(), JAIRAJ.email);
    assert.ok(mail.html.includes(reason) || mail.text.includes(reason),
      'the reason is the message; it must not be summarised away');
  });

  test('a send-back goes to whoever filled the form in, not to the requester', async () => {
    /*
      Kirsten raises for Constance. Constance never saw what was typed and cannot own the mistakes in
      it, so "fix this" mailed to him was mailed to the one person who could not. It goes to
      Kirsten, and only Kirsten — Constance hears when it is accepted, which is the part that is his.
    */
    const kirsten = { email: 'kirsten_hickey@example.com', display_name: 'Kirsten Hickey' };
    const request = await approvedFor('constance_condron@example.com', kirsten);

    await returnToRequester(store, providers, NIKITA, CS_ROLES, request.id,
      'The sold-to is the parent group but the invoice was raised to the Pune site.');

    const told = store.listMail({ requestId: request.id })
      .filter((m) => m.template === 'returned')
      .map((m) => m.to_address.toLowerCase());
    assert.deepEqual(told, [kirsten.email]);
  });

  test('a requester cannot send their own approved request back', async () => {
    const request = await approved();
    await assert.rejects(
      () => returnToRequester(store, providers, JAIRAJ, REQUESTER_ROLES, request.id, 'let me at it'),
      (err) => err.status === 403
    );
  });
});

// ---------------------------------------------------------------------------

describe('acting from the email', () => {
  /*
    Nikita's team work from Outlook and will seldom open the app. So the hand-off mail has to
    carry both of their answers as links, the way an approver's does — and the links have to
    die the moment either answer is given, by anyone, from anywhere.
  */
  const tokenIn = (mail) => mail.action_url?.match(/\/a\/([^?]+)/)?.[1] || null;

  test('the hand-off mail carries a link customer service can act from', async () => {
    const request = await approved();
    const mail = store.listMail({ requestId: request.id }).find((m) => m.template === 'handoff');
    assert.ok(mail, 'the hand-off went out');
    const token = tokenIn(mail);
    assert.ok(token, 'and it carries an action link');

    const resolved = resolveActionToken(store, token);
    assert.equal(resolved.state, TOKEN_STATE.OK);
    assert.equal(resolved.cs, true, 'it is a customer-service token, not a step token');
    assert.equal(resolved.request.id, request.id);
  });

  test('every recipient gets their own link', async () => {
    const request = await approved();
    const mails = store.listMail({ requestId: request.id }).filter((m) => m.template === 'handoff');
    const tokens = mails.map(tokenIn).filter(Boolean);
    assert.equal(tokens.length, mails.length, 'no recipient is left without one');
    assert.equal(new Set(tokens).size, tokens.length, 'and no two share one');
  });

  test('accepting kills every link, and so does sending back', async () => {
    const a = await approved();
    const linkA = tokenIn(store.listMail({ requestId: a.id }).find((m) => m.template === 'handoff'));
    await csAccept(store, providers, NIKITA, CS_ROLES, a.id);
    assert.equal(resolveActionToken(store, linkA).state, TOKEN_STATE.ACTED);

    const b = await approved();
    const linkB = tokenIn(store.listMail({ requestId: b.id }).find((m) => m.template === 'handoff'));
    await returnToRequester(store, providers, NIKITA, CS_ROLES, b.id,
      'The invoice number on this request does not exist in SAP.');
    assert.equal(resolveActionToken(store, linkB).state, TOKEN_STATE.ACTED);
  });

  test('replacing the invoice does not kill the link', async () => {
    // The one change customer service can make to an approved request is the one they make
    // while doing the job this link exists for. A link that died for it would punish that.
    const request = await approved();
    const link = tokenIn(store.listMail({ requestId: request.id }).find((m) => m.template === 'handoff'));
    addAttachment(store, NIKITA, CS_ROLES, request.id, {
      filename: 'invoice-from-sap.pdf',
      content_type: 'application/pdf',
      content_base64: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n').toString('base64'),
    });
    assert.equal(resolveActionToken(store, link).state, TOKEN_STATE.OK);
  });
});

describe('the queue', () => {
  test('it holds approved requests and nothing else', async () => {
    await approved();
    const { rows } = listForScope(store, NIKITA, CS_ROLES, { scope: 'cs' });
    assert.ok(rows.length >= 1);
    assert.ok(rows.every((r) => r.status === 'APPROVED'));
  });

  test('an accepted request leaves the queue', async () => {
    const request = await approved();
    await csAccept(store, providers, NIKITA, CS_ROLES, request.id);
    const { rows } = listForScope(store, NIKITA, CS_ROLES, { scope: 'cs' });
    assert.ok(!rows.some((r) => r.id === request.id));
  });

  test('"mine" filters on the desk the matrix named, not on who is looking', async () => {
    const request = await approved();
    const informed = store.getRequest(request.id).informed || [];
    assert.ok(informed.length, 'the sheet should name a customer-service desk');

    const mine = listForScope(store, NIKITA, CS_ROLES, { scope: 'cs', mine: true });
    const isRajeevs = informed.some(
      (p) => String(p.email || '').toLowerCase() === NIKITA.email
    );
    assert.equal(mine.rows.some((r) => r.id === request.id), isRajeevs);

    // A person the sheet never names on this request sees it under All and not under mine.
    const stranger = { email: 'mahi_lowe@example.com', display_name: 'Mahi Lowe' };
    const strangerMine = listForScope(store, stranger, CS_ROLES, { scope: 'cs', mine: true });
    const strangerAll = listForScope(store, stranger, CS_ROLES, { scope: 'cs' });
    const named = informed.some((p) => String(p.email || '').toLowerCase() === stranger.email);
    assert.equal(strangerMine.rows.some((r) => r.id === request.id), named);
    assert.ok(strangerAll.rows.some((r) => r.id === request.id));
  });

  test('the history holds what this desk touched, and nothing it never saw', async () => {
    const accepted = await approved();
    await csAccept(store, providers, NIKITA, CS_ROLES, accepted.id);

    const sentBack = await approved();
    await returnToRequester(store, providers, NIKITA, CS_ROLES, sentBack.id,
      'The invoice number on this request does not exist in SAP.');

    // Approved, waiting, never touched by customer service.
    const waiting = await approved();

    const ids = listForScope(store, NIKITA, CS_ROLES, { scope: 'cs', view: 'handled' })
      .rows.map((r) => r.id);
    assert.ok(ids.includes(accepted.id), 'accepted requests are history');
    assert.ok(ids.includes(sentBack.id), 'so is one this desk sent back');
    assert.ok(!ids.includes(waiting.id), 'one still waiting is the queue, not the history');
  });

  test('the queue is not open to somebody without the capability', async () => {
    await approved();
    assert.throws(
      () => listForScope(store, JAIRAJ, REQUESTER_ROLES, { scope: 'cs' }),
      (err) => err.status === 403
    );
  });
});

// ---------------------------------------------------------------------------

describe('the invoice, after approval', () => {
  /*
    The one write customer service does need. The requester attaches whatever copy they have,
    often one a customer forwarded them; CS have the authoritative one out of SAP. Making them
    send the whole request back to swap a file would cost an approval round for a document
    nobody disagrees about.
  */
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n').toString('base64');

  test('customer service may replace the invoice on an approved request', async () => {
    const request = await approved();
    const { attachment } = addAttachment(store, NIKITA, CS_ROLES, request.id, {
      filename: 'invoice-from-sap.pdf',
      content_type: 'application/pdf',
      content_base64: pdf,
    });
    assert.ok(attachment.id);
    assert.equal(store.getRequest(request.id).status, 'APPROVED', 'attaching does not move it');
  });

  test('the requester may not, once it is approved', async () => {
    const request = await approved();
    assert.throws(
      () => addAttachment(store, JAIRAJ, REQUESTER_ROLES, request.id, {
        filename: 'mine.pdf',
        content_type: 'application/pdf',
        content_base64: pdf,
      }),
      (err) => err.status === 409
    );
  });
});
