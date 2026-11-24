/**
 * Admin › Audit trail — the record, for the person who answers for it.
 *
 * Euan on 23 Sep: when an auditor asks how a request was approved, the evidence should be in
 * the system rather than somebody's inbox. These pin who may read it (the platform admin, and
 * not a region admin, although both configure the app), that the filters an auditor uses do
 * what they say, and that one request's CSV carries its notifications as well as its steps.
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
import { shippableCustomer } from './fixtures/customers.js';

let store;
let providers;
let server;
let base;
let identity = null;

const ADMIN = { email: 'shashank_srivastava@example.com', displayName: 'Shashank Srivastava' };
const REGION_ADMIN = { email: 'region_admin@example.com', displayName: 'Region Admin' };
const JAIRAJ = { email: 'jairaj_ware@example.com', display_name: 'Jairaj Ware' };

before(async () => {
  store = await buildTestRepo({ withDemoRequests: false });
  setRepo(store);
  resetProviders();
  providers = getProviders();
  // Somebody who configures the region but is not the platform admin.
  store.upsertUser({
    email: REGION_ADMIN.email,
    display_name: REGION_ADMIN.displayName,
    roles: [{ region: 'IN', role: 'REGION_ADMIN' }],
  });

  const app = express();
  const json = express.json({ limit: '12mb' });
  app.use((req, res, next) => (parsesOwnBody(req.path) ? next() : json(req, res, next)));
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
  await new Promise((resolve) => { server = app.listen(0, 'localhost', resolve); });
  const { address, family, port } = server.address();
  base = `http://${family === 'IPv6' ? `[${address}]` : address}:${port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

async function get(who, path) {
  identity = who;
  const response = await fetch(base + path);
  const text = await response.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* CSV */ }
  return { status: response.status, body, text, headers: response.headers };
}

/** A submitted request its reviewer has passed on, so the trail has something to say. */
async function aRequestWithHistory() {
  const draft = createDraft(store, JAIRAJ, ['REQUESTER'], { purpose: 'Samples' });
  const product = store.searchProducts('', { limit: 1 })[0];
  const customer = shippableCustomer(store);
  patchDraft(store, JAIRAJ, ['REQUESTER'], draft.id, {
    header: {
      sold_to_customer: customer.customer_code,
      ship_to_customer: customer.customer_code,
      foc_justification: 'Evaluation units for the customer trial.',
    },
    lines: [{
      product_code: product.product_code, description: product.description,
      qty: 1, unit_price_inr: product.list_price_inr,
    }],
  });
  const { confirmation_token: token } = reviewDraft(store, JAIRAJ, ['REQUESTER'], draft.id);
  let { request } = await submitRequest(store, providers, JAIRAJ, ['REQUESTER'], draft.id, token);
  const step = request.steps.find((s) => s.status === 'CURRENT');
  const holder = store.findUser(step.assignee_email);
  ({ request } = await decideStep(store, providers,
    { email: holder.email, display_name: holder.display_name },
    ['SALES_ADMIN', 'APPROVER'], request.id, step.seq, 'approve', ''));
  return request;
}

// ---------------------------------------------------------------------------

describe('who may read it', () => {
  test('the platform admin', async () => {
    const { status, body } = await get(ADMIN, '/api/admin/audit');
    assert.equal(status, 200);
    assert.ok(Array.isArray(body.events));
    assert.ok(Array.isArray(body.actions) && body.actions.length > 5, 'with the action list for the picker');
  });

  test('not a region admin, who configures the app but should not read everyone’s record', async () => {
    const admin = await get(REGION_ADMIN, '/api/admin');
    assert.equal(admin.status, 200, 'they still reach the rest of Admin');
    assert.equal((await get(REGION_ADMIN, '/api/admin/audit')).status, 403);
    assert.equal((await get(REGION_ADMIN, '/api/admin/audit.csv')).status, 403);
  });

  test('and not a requester', async () => {
    const rep = { email: JAIRAJ.email, displayName: JAIRAJ.display_name };
    assert.equal((await get(rep, '/api/admin/audit')).status, 403);
  });
});

describe('the filters an auditor uses', () => {
  let request;
  before(async () => { request = await aRequestWithHistory(); });

  test('one NVF number gives that request’s trail and nothing else', async () => {
    const { body } = await get(ADMIN, `/api/admin/audit?ref=${request.ref_no}`);
    assert.ok(body.events.length >= 2, 'at least the submit and the approval');
    for (const event of body.events) {
      assert.equal(event.ref_no, request.ref_no);
      assert.equal(event.request_id, request.id);
    }
    assert.ok(body.events.some((e) => e.action === 'SUBMITTED'));
    // The first step is the sales admin's review, which is recorded as passing it on.
    assert.ok(body.events.some((e) => e.action === 'REVIEW_PASSED'));
    // Said in words, not codes.
    assert.ok(body.events.every((e) => e.label && !/_/.test(e.label)));
  });

  test('an NVF number that matches nothing selects nothing, not everything', async () => {
    const { body } = await get(ADMIN, '/api/admin/audit?ref=IN-NVF-2099-9999');
    assert.equal(body.total, 0);
  });

  test('by person, on the address or the name', async () => {
    const byName = await get(ADMIN, '/api/admin/audit?actor=jairaj');
    assert.ok(byName.body.events.length > 0);
    assert.ok(byName.body.events.every((e) => /jairaj/i.test(`${e.actor} ${e.actor_name}`)));
  });

  test('by what happened', async () => {
    const { body } = await get(ADMIN, '/api/admin/audit?action=REVIEW_PASSED');
    assert.ok(body.events.length > 0);
    assert.ok(body.events.every((e) => e.action === 'REVIEW_PASSED'));
  });

  test('by day, on the region’s calendar', async () => {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const inRange = await get(ADMIN, `/api/admin/audit?ref=${request.ref_no}&from=${today}&to=${today}`);
    assert.ok(inRange.body.total > 0, 'today, in India, includes what just happened');
    const before = await get(ADMIN, `/api/admin/audit?ref=${request.ref_no}&to=2020-01-01`);
    assert.equal(before.body.total, 0);
  });

  test('pages, newest first, and says how many there are', async () => {
    const first = await get(ADMIN, '/api/admin/audit?limit=2');
    assert.equal(first.body.events.length, 2);
    assert.ok(first.body.total >= 2);
    const [a, b] = first.body.events;
    assert.ok(a.at >= b.at, 'newest first');
    const second = await get(ADMIN, '/api/admin/audit?limit=2&offset=2');
    assert.notEqual(second.body.events[0]?.id, a.id);
  });
});

describe('the CSV', () => {
  test('one request’s file is its evidence: the steps and who was told', async () => {
    const request = await aRequestWithHistory();
    const { status, text, headers } = await get(ADMIN, `/api/admin/audit.csv?ref=${request.ref_no}`);
    assert.equal(status, 200);
    assert.match(headers.get('content-type'), /text\/csv/);
    assert.match(headers.get('content-disposition'), new RegExp(`nvf-audit-${request.ref_no}\\.csv`));

    const lines = text.replace(/^﻿/, '').trim().split(/\r?\n/);
    assert.equal(lines[0], 'When (IST),Timestamp (UTC),What,NVF number,Purpose,Who,Who (address),Detail,Sent to,Subject');
    assert.ok(lines.some((l) => l.includes('Submitted')));
    assert.ok(lines.some((l) => l.includes('Review passed on to approvers')));
    assert.ok(lines.some((l) => l.includes('Notification') && l.includes(request.ref_no)),
      'and the notifications it sent, which is what "who was told" means');
  });

  test('the whole trail downloads too', async () => {
    const { status, text } = await get(ADMIN, '/api/admin/audit.csv');
    assert.equal(status, 200);
    assert.ok(text.split(/\r?\n/).length > 2);
  });
});
