/**
 * Who the app offers you, and where that list comes from.
 *
 * Two questions the 9 Sep review put differently to how the code had answered them. A sales
 * admin raising a request for somebody should be offered the people the approval matrix names
 * as requesters — not the whole directory, which is mostly approvers and customer service, and
 * raising a request "for" an approver produces one that cannot route. And the view-as switcher
 * should reach anybody in the sheet, because a CDG request can only be walked end to end by
 * becoming a CDG requester and their chain in turn.
 *
 * Both are route behaviour, so both are exercised over HTTP.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { resetProviders } from '../server/providers/index.js';
import { mountRoutes, parsesOwnBody } from '../server/routes/index.js';

let store;
let server;
let base;
let identity = null;

const ADMIN = { email: 'shashank_srivastava@example.com', displayName: 'Shashank Srivastava' };

before(async () => {
  store = await buildTestRepo({ withDemoRequests: false });
  setRepo(store);
  resetProviders();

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

async function get(path) {
  identity = ADMIN;
  const response = await fetch(base + path);
  return { status: response.status, body: await response.json().catch(() => null) };
}

/** Every address the sheet names in its requester column. */
function sheetRequesters() {
  return new Set((store.getMatrix('IN').rows || [])
    .map((row) => String(row.requester || '').toLowerCase())
    .filter(Boolean));
}

// ---------------------------------------------------------------------------

describe('who a request can be raised for', () => {
  test('the picker is the sheet\'s requester column, not the directory', async () => {
    const { status, body } = await get('/api/directory/users?scope=matrix-requesters&limit=200');
    assert.equal(status, 200);

    const requesters = sheetRequesters();
    assert.ok(requesters.size > 20, 'the fixture has a real requester column');
    assert.ok(body.rows.length > 0);
    for (const user of body.rows) {
      assert.ok(requesters.has(user.email.toLowerCase()),
        `${user.email} is offered as a requester but the sheet does not name them as one`);
    }
  });

  test('an approver who raises nothing is not on it', async () => {
    // Somebody the sheet names only as an approver. Raising a request "for" them produces a
    // request with no matrix row to route by, which the form used to discover at the very end.
    const matrix = store.getMatrix('IN');
    const requesters = sheetRequesters();
    const approverOnly = matrix.rows
      .flatMap((row) => Object.values(row.levels || {}).flatMap((l) => l.people || []))
      .map((e) => e.toLowerCase())
      .find((email) => !requesters.has(email));
    assert.ok(approverOnly, 'the fixture has somebody who only approves');

    const { body } = await get(`/api/directory/users?scope=matrix-requesters&q=${encodeURIComponent(approverOnly)}`);
    assert.deepEqual(body.rows.map((u) => u.email.toLowerCase()), []);

    // And they are still findable without the scope, because they are a real account.
    const all = await get(`/api/directory/users?q=${encodeURIComponent(approverOnly)}`);
    assert.ok(all.body.rows.some((u) => u.email.toLowerCase() === approverOnly));
  });

  test('the whole requester column is reachable, both divisions', async () => {
    const { body } = await get('/api/directory/users?scope=matrix-requesters&limit=200');
    const offered = new Set(body.rows.map((u) => u.email.toLowerCase()));
    const missing = [...sheetRequesters()].filter((email) => !offered.has(email));
    assert.deepEqual(missing, [], 'every requester the sheet names should be offerable');
  });
});

// ---------------------------------------------------------------------------

describe('the view-as switcher', () => {
  test('offers everybody, not a sample of each role', async () => {
    const { status, body } = await get('/api/dev/personas');
    assert.equal(status, 200);
    assert.equal(body.people.length, store.listUsers({ region: 'IN' }).length);
    assert.equal(body.current, ADMIN.email);
  });

  test('says what the sheet names each person as, so a chain can be walked', async () => {
    const { body } = await get('/api/dev/personas');
    const byEmail = new Map(body.people.map((p) => [p.email.toLowerCase(), p]));

    // A CDG requester, and the reviewer their row names — the two ends of a CDG chain.
    const cdgRow = store.getMatrix('IN').rows.find((r) => r.group === 'CDG' && r.requester);
    const requester = byEmail.get(cdgRow.requester.toLowerCase());
    assert.ok(requester, 'the CDG requester is offered');
    assert.ok(requester.matrix.some((m) => m.role === 'Requester'));
    assert.ok(requester.divisions.includes('CDG'));

    const reviewerKey = store.getMatrix('IN').levels.find((l) => l.kind === 'REVIEWER').key;
    const reviewerEmail = cdgRow.levels[reviewerKey].people[0];
    const reviewer = byEmail.get(reviewerEmail.toLowerCase());
    assert.ok(reviewer, 'and so is the reviewer their row names');
    assert.ok(reviewer.matrix.length > 0, 'with what the sheet calls them');
  });

  test('the platform admin is there even though the sheet never names them', async () => {
    const { body } = await get('/api/dev/personas');
    const admin = body.people.find((p) => p.email === ADMIN.email);
    assert.ok(admin);
    assert.deepEqual(admin.matrix, [], 'and is honestly reported as being in no row');
  });
});
