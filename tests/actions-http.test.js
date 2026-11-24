/**
 * The email action pages, over HTTP.
 *
 * Everything else in the suite calls the service layer directly. These pages are the one
 * surface a person reaches without the app's own frontend — a link in Outlook, on a phone —
 * so they are exercised the way they are used: a real Express app, a real request, the page
 * that comes back. Identity is stubbed at the same seam server.js uses (`currentUser`), so
 * the routes under test are the routes that ship.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { getProviders, resetProviders } from '../server/providers/index.js';
import { mountRoutes, parsesOwnBody } from '../server/routes/index.js';
import {
  createDraft, patchDraft, submitRequest, reviewDraft, decideStep,
} from '../server/core/requests.js';
import { t } from '../shared/copy.js';
import { shippableCustomer } from './fixtures/customers.js';

let store;
let providers;
let server;
let base;

// Whoever the next request arrives as. Set per call, the way Easy Auth would.
let identity = null;

const JAIRAJ = { email: 'jairaj_ware@example.com', displayName: 'Jairaj Ware' };
const NIKITA = { email: 'nikita_butala@example.com', displayName: 'Nikita Butala' };
const REQUESTER_ROLES = ['REQUESTER'];
const APPROVER_ROLES = ['APPROVER', 'SALES_ADMIN'];

before(async () => {
  store = await buildTestRepo({ withDemoRequests: false });
  setRepo(store);
  resetProviders();
  providers = getProviders();

  const app = express();
  // The same parser arrangement server.js uses, so these routes behave as they ship.
  const json = express.json({ limit: '12mb' });
  app.use((req, res, next) => (parsesOwnBody(req.path) ? next() : json(req, res, next)));
  app.use(express.urlencoded({ extended: false }));
  const currentUser = () => identity;
  const requireUser = (req, res, next) => {
    if (!identity) return res.status(401).json({ error: 'Sign-in required.' });
    req.user = identity;
    next();
  };
  mountRoutes(app, { currentUser, requireUser });
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    res.status(err.status || 500).json({ error: err.message });
  });

  // An ephemeral port on the loopback interface, whichever family the OS resolves it to.
  await new Promise((resolve) => { server = app.listen(0, 'localhost', resolve); });
  const { address, family, port } = server.address();
  base = `http://${family === 'IPv6' ? `[${address}]` : address}:${port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

/** GET/POST as somebody, returning status and body text. */
async function as(who, path, { method = 'GET', form } = {}) {
  identity = who;
  const response = await fetch(base + path, {
    method,
    headers: form ? { 'content-type': 'application/x-www-form-urlencoded' } : {},
    body: form ? new URLSearchParams(form).toString() : undefined,
    redirect: 'manual',
  });
  return { status: response.status, text: await response.text() };
}

/** A request walked to APPROVED, so that customer service have been mailed. */
async function approved() {
  const actor = { email: JAIRAJ.email, display_name: JAIRAJ.displayName };
  const draft = createDraft(store, actor, REQUESTER_ROLES, {
    purpose: 'Local Warranty',
    requester_email: JAIRAJ.email,
  });
  const product = store.searchProducts('', { limit: 1 })[0];
  const customer = shippableCustomer(store);
  patchDraft(store, actor, REQUESTER_ROLES, draft.id, {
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
  const { confirmation_token: token } = reviewDraft(store, actor, REQUESTER_ROLES, draft.id);
  let request = (await submitRequest(store, providers, actor, REQUESTER_ROLES, draft.id, token)).request;

  for (let guard = 0; guard < 10; guard += 1) {
    const step = store.getRequest(request.id).steps.find((s) => s.status === 'CURRENT');
    if (!step) break;
    const holder = store.findUser(step.assignee_email);
    request = (await decideStep(
      store, providers, { email: holder.email, display_name: holder.display_name },
      APPROVER_ROLES, request.id, step.seq, 'approve', ''
    )).request;
    if (request.status === 'APPROVED') break;
  }
  assert.equal(request.status, 'APPROVED');
  return request;
}

const tokenIn = (mail) => mail?.action_url?.match(/\/a\/([^?]+)/)?.[1] || null;

function handoffToken(request) {
  const mail = store.listMail({ requestId: request.id }).find((m) => m.template === 'handoff');
  const token = tokenIn(mail);
  assert.ok(token, 'the hand-off mail carries an action link');
  return token;
}

// ---------------------------------------------------------------------------

describe('the customer-service page a hand-off link opens', () => {
  test('offers the two answers, and says what each one does', async () => {
    const request = await approved();
    const { status, text } = await as(NIKITA, `/a/${handoffToken(request)}`);
    assert.equal(status, 200);
    assert.ok(text.includes(t('cs.accept')), 'OK to process is a button');
    assert.ok(text.includes(t('cs.sendBack')), 'and so is Send back');
    assert.ok(text.includes(request.ref_no), 'it names the request');
    assert.ok(text.includes('Jairaj Ware'), 'and says who a send-back would go to');
  });

  test('is not for the requester, whatever link they hold', async () => {
    const request = await approved();
    const { status, text } = await as(JAIRAJ, `/a/${handoffToken(request)}`);
    assert.equal(status, 403);
    assert.ok(text.includes(t('cs.notYours')));
  });

  test('a send-back without a reason is refused, and the page says why', async () => {
    const request = await approved();
    const { status, text } = await as(NIKITA, `/a/${handoffToken(request)}`, {
      method: 'POST', form: { decision: 'return', comment: 'wrong' },
    });
    assert.equal(status, 400);
    assert.ok(text.includes(t('cs.sendBackTooShort')));
    assert.equal(store.getRequest(request.id).status, 'APPROVED', 'nothing moved');
  });

  test('OK to process ends the request, and the link then says so', async () => {
    const request = await approved();
    const token = handoffToken(request);

    const done = await as(NIKITA, `/a/${token}`, { method: 'POST', form: { decision: 'accept' } });
    assert.equal(done.status, 200);
    const after = store.getRequest(request.id);
    assert.equal(after.status, 'CS_ACCEPTED');
    assert.equal(after.accepted_by, NIKITA.email);

    const again = await as(NIKITA, `/a/${token}`);
    assert.equal(again.status, 409);
    assert.ok(again.text.includes(t('cs.alreadyHandled')));
  });

  test('a send-back with a reason returns it to the requester as a new round', async () => {
    const request = await approved();
    const { status } = await as(NIKITA, `/a/${handoffToken(request)}`, {
      method: 'POST',
      form: { decision: 'return', comment: 'The invoice number on this request does not exist in SAP.' },
    });
    assert.equal(status, 200);
    const after = store.getRequest(request.id);
    assert.equal(after.status, 'RETURNED');
    assert.equal(after.returned_by.role, 'CS');
    assert.equal(after.rounds.length, 1, 'the approved round is archived');
  });
});
