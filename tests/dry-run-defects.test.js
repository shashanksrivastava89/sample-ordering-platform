/**
 * Three things the 23 Sep dry run put on screen, in front of the people deciding whether to
 * sign Phase 1 off.
 *
 *   - Reports read "4.000000023148148 days" for the median approval time.
 *   - The email decision page said a request was submitted at 09:50 while the app beside it
 *     said 15:20 — the same instant, one on the server's UTC clock and one on India's.
 *   - Hritik opened his copy of the review mail after Gogan had OK'd it, and was told
 *     "This approval link has expired", which reads as the app failing rather than as
 *     "Gogan has done this".
 *
 * The third is the one worth an HTTP test: what matters is the page a colleague actually
 * lands on, and that a link which has been used can never be used again.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { getProviders, resetProviders } from '../server/providers/index.js';
import { mountRoutes, parsesOwnBody } from '../server/routes/index.js';
import { createDraft, patchDraft, submitRequest, reviewDraft } from '../server/core/requests.js';
import { median } from '../server/routes/reports.js';
import { dateTime, date, setDisplayTimeZone } from '../shared/format.js';
import { shippableCustomer } from './fixtures/customers.js';

// ---------------------------------------------------------------- the median

describe('the median approval time', () => {
  test('is a tenth of a day, not a float of milliseconds', () => {
    // Four days and two seconds, which is what a request approved on the fourth afternoon
    // really took — and what the tile printed in full.
    assert.equal(median([4.000000023148148]), 4);
    assert.equal(median([1, 4.000000023148148, 9]), 4);
  });

  test('in both branches — the even one used to round and the odd one did not', () => {
    assert.equal(median([1.04, 2.26]), 1.7);
    assert.equal(median([2.26]), 2.3);
  });

  test('nothing to measure is nothing, not zero', () => {
    assert.equal(median([]), null);
  });
});

// ---------------------------------------------------------------- the clock

describe('whose clock a server-rendered time is read on', () => {
  after(() => setDisplayTimeZone(null));

  test('the region’s, once the server has been told it', () => {
    setDisplayTimeZone('Asia/Kolkata');
    assert.equal(dateTime('2026-09-23T09:50:12Z'), '23 Sep 2026, 15:20',
      'the same instant the app showed beside the email page');
  });

  test('including across midnight, where the date itself changes', () => {
    setDisplayTimeZone('Asia/Kolkata');
    assert.equal(date('2026-09-23T20:00:00Z'), '24 Sep 2026');
  });

  test('a zone that does not exist is ignored rather than thrown', () => {
    setDisplayTimeZone('Not/AZone');
    assert.doesNotThrow(() => dateTime('2026-09-23T09:50:12Z'));
  });
});

// ------------------------------------------------- the link a colleague opens

describe('a colleague’s link, after someone else has acted', () => {
  let store;
  let providers;
  let server;
  let base;
  let identity = null;

  const AMIT = { email: 'tiare_ware_keary@example.com', displayName: 'Tiare Ware Keary' };

  before(async () => {
    store = await buildTestRepo({ withDemoRequests: false });
    setRepo(store);
    resetProviders();
    providers = getProviders();
    // What server.js does at boot, so the pages render on India's clock.
    setDisplayTimeZone(store.getRegion('IN')?.timezone);

    const app = express();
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
    await new Promise((resolve) => { server = app.listen(0, 'localhost', resolve); });
    const { address, family, port } = server.address();
    base = `http://${family === 'IPv6' ? `[${address}]` : address}:${port}`;
  });

  after(() => {
    setDisplayTimeZone(null);
    return new Promise((resolve) => server.close(resolve));
  });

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

  /** A CDG request sitting at review, offered to both of the division's reviewers. */
  async function atReview() {
    const actor = { email: AMIT.email, display_name: AMIT.displayName };
    const draft = createDraft(store, actor, ['REQUESTER'], { purpose: 'Samples' });
    const product = store.searchProducts('', { limit: 1 })[0];
    const customer = shippableCustomer(store);
    patchDraft(store, actor, ['REQUESTER'], draft.id, {
      header: {
        sold_to_customer: customer.customer_code,
        ship_to_customer: customer.customer_code,
        foc_justification: 'Evaluation kits for the hospital lab.',
      },
      lines: [{
        product_code: product.product_code,
        description: product.description,
        qty: 1,
        unit_price_inr: product.list_price_inr,
      }],
    });
    const { confirmation_token: token } = reviewDraft(store, actor, ['REQUESTER'], draft.id);
    return (await submitRequest(store, providers, actor, ['REQUESTER'], draft.id, token)).request;
  }

  /** The review mails, by who they went to. */
  function reviewLinks(request) {
    const out = {};
    for (const mail of store.listMail({ requestId: request.id })) {
      if (mail.template !== 'approval-needed') continue;
      const token = mail.action_url?.match(/\/a\/([^?]+)/)?.[1];
      if (token) out[String(mail.to_address).toLowerCase()] = token;
    }
    return out;
  }

  test('is told who did it and when, instead of "expired"', async () => {
    const request = await atReview();
    const links = reviewLinks(request);
    const [first, second] = Object.keys(links);
    assert.ok(first && second, 'the CDG review is offered to two people, each with a link');

    const firstUser = store.findUser(first);
    const acted = await as({ email: firstUser.email, displayName: firstUser.display_name },
      `/a/${links[first]}`, { method: 'POST', form: { decision: 'approve' } });
    assert.equal(acted.status, 200, 'the first reviewer acts from their mail');

    const secondUser = store.findUser(second);
    const page = await as({ email: secondUser.email, displayName: secondUser.display_name },
      `/a/${links[second]}`);

    assert.equal(page.status, 409);
    assert.doesNotMatch(page.text, /expired/i, 'it is not a broken link and must not read as one');
    assert.match(page.text, /already approved/i);
    assert.ok(page.text.includes(firstUser.display_name), 'and names who did it');

    // On India's clock, which is the one the app shows beside it.
    const step = store.getRequest(request.id).steps.find((s) => s.acted_by === firstUser.email);
    assert.ok(page.text.includes(dateTime(step.acted_at)), 'with the time it was done');
  });

  test('and cannot act, however it is posted', async () => {
    const request = await atReview();
    const links = reviewLinks(request);
    const [first, second] = Object.keys(links);
    const firstUser = store.findUser(first);
    await as({ email: firstUser.email, displayName: firstUser.display_name },
      `/a/${links[first]}`, { method: 'POST', form: { decision: 'approve' } });

    const secondUser = store.findUser(second);
    const before = store.getRequest(request.id).steps.map((s) => s.status).join(',');
    const refused = await as({ email: secondUser.email, displayName: secondUser.display_name },
      `/a/${links[second]}`, { method: 'POST', form: { decision: 'reject', comment: 'Too late.' } });

    assert.equal(refused.status, 409);
    assert.equal(store.getRequest(request.id).steps.map((s) => s.status).join(','), before,
      'nothing moved');
  });

  test('the person who acted gets the same answer from their own link', async () => {
    const request = await atReview();
    const links = reviewLinks(request);
    const [first] = Object.keys(links);
    const firstUser = store.findUser(first);
    const who = { email: firstUser.email, displayName: firstUser.display_name };
    await as(who, `/a/${links[first]}`, { method: 'POST', form: { decision: 'approve' } });

    const again = await as(who, `/a/${links[first]}`);
    assert.equal(again.status, 409);
    assert.match(again.text, /already approved/i);
  });

  test('a send-back reads as sent back, not as a lower-case status code', async () => {
    const request = await atReview();
    const links = reviewLinks(request);
    const [first, second] = Object.keys(links);
    const firstUser = store.findUser(first);
    await as({ email: firstUser.email, displayName: firstUser.display_name },
      `/a/${links[first]}`, { method: 'POST', form: { decision: 'return', comment: 'Add the lot number, please.' } });

    const secondUser = store.findUser(second);
    const page = await as({ email: secondUser.email, displayName: secondUser.display_name },
      `/a/${links[second]}`);
    assert.match(page.text, /already sent back/i);
  });
});
