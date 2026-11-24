/**
 * Who a `?devUser=` link may open as.
 *
 * The point of the parameter is that a tester can be sent a URL that lands them as
 * themselves, before sign-in exists. The point of the rule around it is that a URL is not a
 * way to become an arbitrary address: the approval matrix is the list of people this
 * application is for, and platform admins are the one addition because the sheet has no
 * column for them.
 *
 * Exercised over HTTP as well as directly, because the parameter is read by the identity
 * stub in server.js and what matters is the identity the request ends up with.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { resetProviders } from '../server/providers/index.js';
import { mountRoutes, parsesOwnBody } from '../server/routes/index.js';
import { resolveDevUser, matrixPeople, devUserRefusal } from '../server/core/dev-identity.js';
import { DEV_IMPERSONATION_COOKIE, DEV_REFUSAL_COOKIE } from '../server/core/env.js';

let store;
let server;
let base;

before(async () => {
  store = await buildTestRepo({ withDemoRequests: false });
  setRepo(store);
  resetProviders();

  // The identity stub from server.js, as it actually runs. Copied rather than imported
  // because importing server.js would start listening and boot the schedulers.
  const app = express();
  const json = express.json({ limit: '12mb' });
  app.use((req, res, next) => (parsesOwnBody(req.path) ? next() : json(req, res, next)));
  app.use((req, res, next) => {
    if (req.headers['x-ms-client-principal-name']) return next();
    const cookie = req.headers.cookie || '';
    const match = cookie.match(new RegExp(`${DEV_IMPERSONATION_COOKIE}=([^;]+)`));
    let email = match ? decodeURIComponent(match[1]) : store.getDefaultDevUserEmail();
    const asked = typeof req.query.devUser === 'string' ? req.query.devUser : '';
    if (asked) {
      const resolved = resolveDevUser(store, 'IN', asked);
      if (resolved.ok) {
        email = resolved.email;
        res.cookie(DEV_IMPERSONATION_COOKIE, email, { httpOnly: false, sameSite: 'Lax', path: '/' });
      } else {
        res.cookie(DEV_REFUSAL_COOKIE, devUserRefusal(resolved.reason, asked),
          { httpOnly: false, sameSite: 'Lax', path: '/' });
      }
    }
    if (email) req.headers['x-ms-client-principal-name'] = email;
    next();
  });

  const currentUser = (req) => (req.headers['x-ms-client-principal-name']
    ? { email: req.headers['x-ms-client-principal-name'], displayName: '' }
    : null);
  const requireUser = (req, res, next) => {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: 'Sign-in required.' });
    req.user = user;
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

/** Land on the app the way a shared link would, and report who it opened as. */
async function open(query = '') {
  const response = await fetch(`${base}/api/me${query}`);
  const body = await response.json().catch(() => null);
  const cookies = response.headers.getSetCookie?.() || [];
  return {
    status: response.status,
    email: body?.user?.email || null,
    cookies,
    refused: cookies.find((c) => c.startsWith(`${DEV_REFUSAL_COOKIE}=`)) || null,
    remembered: cookies.find((c) => c.startsWith(`${DEV_IMPERSONATION_COOKIE}=`)) || null,
  };
}

const admin = () => store.listUsers({ region: 'IN' })
  .find((u) => (u.roles || []).some((r) => r.role === 'PLATFORM_ADMIN'));

// ---------------------------------------------------------------------------

describe('who the matrix names', () => {
  test('everyone in it, in every column — not only the requesters', () => {
    const people = matrixPeople(store, 'IN');
    const matrix = store.getMatrix('IN');

    const requester = matrix.rows[0].requester.toLowerCase();
    assert.ok(people.has(requester), 'a requester');

    const approver = Object.values(matrix.rows[0].levels || {})
      .flatMap((l) => l.people || [])[0].toLowerCase();
    assert.ok(people.has(approver), 'an approver — the chain has to be walkable');

    const told = Object.values(matrix.rows[0].informed || {}).flat()[0];
    if (told) assert.ok(people.has(String(told).toLowerCase()), 'and customer service');
  });
});

describe('resolving one', () => {
  test('a rep the sheet names', () => {
    const rep = store.getMatrix('IN').rows[0].requester;
    assert.deepEqual(resolveDevUser(store, 'IN', rep), { ok: true, email: rep.toLowerCase() });
  });

  test('is not case- or whitespace-sensitive, because links are pasted', () => {
    const rep = store.getMatrix('IN').rows[0].requester;
    const result = resolveDevUser(store, 'IN', `  ${rep.toUpperCase()} `);
    assert.equal(result.ok, true);
    assert.equal(result.email, rep.toLowerCase());
  });

  test('the platform admin, whom the sheet never names', () => {
    const me = admin();
    assert.ok(me, 'the fixture has a platform admin');
    assert.ok(!matrixPeople(store, 'IN').has(me.email.toLowerCase()),
      'and they really are absent from the sheet');
    assert.deepEqual(resolveDevUser(store, 'IN', me.email), { ok: true, email: me.email });
  });

  test('somebody with an account but no row is refused', () => {
    // Not in the sheet and not an admin: a real account, still not a person this link may
    // open as. Built rather than searched for, so the test does not depend on the fixture
    // happening to contain one.
    store.upsertUser?.({
      email: 'passer_by@example.com',
      display_name: 'Passer By',
      roles: [{ region: 'IN', role: 'REQUESTER' }],
    });
    if (!store.findUser('passer_by@example.com')) return; // no upsert on this repo: skip
    const result = resolveDevUser(store, 'IN', 'passer_by@example.com');
    assert.deepEqual(result, { ok: false, reason: 'not-in-matrix' });
  });

  test('an address the app has never heard of is refused', () => {
    assert.deepEqual(resolveDevUser(store, 'IN', 'nobody_here@example.com'),
      { ok: false, reason: 'unknown' });
  });

  test('and so is an empty one', () => {
    assert.equal(resolveDevUser(store, 'IN', '').ok, false);
    assert.equal(resolveDevUser(store, 'IN', null).ok, false);
  });

  test('the refusal says which sheet to be added to', () => {
    assert.match(devUserRefusal('not-in-matrix', 'x@example.com'), /approval matrix/);
    assert.match(devUserRefusal('unknown', 'x@example.com'), /not a user/);
  });
});

describe('landing on a link', () => {
  test('opens as the person it names, and remembers them', async () => {
    const rep = store.getMatrix('IN').rows[0].requester;
    const landed = await open(`?devUser=${encodeURIComponent(rep)}`);
    assert.equal(landed.status, 200);
    assert.equal(landed.email, rep.toLowerCase());
    assert.ok(landed.remembered, 'the cookie is set, so the app’s own calls carry it');
    assert.equal(landed.refused, null);
  });

  test('an approver too, so the whole chain can be walked by link', async () => {
    const matrix = store.getMatrix('IN');
    const approver = Object.values(matrix.rows[0].levels || {})
      .flatMap((l) => l.people || [])[0];
    const landed = await open(`?devUser=${encodeURIComponent(approver)}`);
    assert.equal(landed.email, approver.toLowerCase());
  });

  test('a refused link does not open as somebody else in silence', async () => {
    const landed = await open('?devUser=nobody_here@example.com');
    assert.equal(landed.status, 200, 'the app still loads');
    assert.notEqual(landed.email, 'nobody_here@example.com');
    assert.ok(landed.refused, 'and the page is told why, to say so');
    assert.equal(landed.remembered, null, 'nothing is remembered');
  });

  test('no parameter changes nothing', async () => {
    const landed = await open('');
    assert.equal(landed.status, 200);
    assert.equal(landed.refused, null);
    assert.equal(landed.remembered, null);
  });
});
