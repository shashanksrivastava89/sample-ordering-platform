/**
 * Signing in with a Acme account (server/core/signed-in.js, server/core/access.js).
 *
 * Two facts about Acme's directory decide this suite. Sign-in names are not mail
 * addresses: Easy Auth names the caller u120729@example.com, while the approval
 * matrix, the directory and every approval step know them as shashank_srivastava@example.com.
 * And any Acme account can sign in, because the app — not an Entra group — decides who
 * takes part. So these pin that a sign-in lands on the right person, that the one Entra role
 * grants what it says, and that somebody signed in but not set up is told how to get access
 * and shown nothing else.
 *
 * The requests carry the headers Easy Auth would inject, and the identity helpers are the
 * ones server.js uses, so what is tested is what runs behind Easy Auth.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { resetProviders } from '../server/providers/index.js';
import { mountRoutes, parsesOwnBody } from '../server/routes/index.js';
import {
  readPrincipal, mailClaim, entraRoles, useMailAddress, signedInByPlatform,
} from '../server/core/signed-in.js';
import { hasAccess, matrixPeople } from '../server/core/access.js';

const MAIL_CLAIM = 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress';
const ROLE_CLAIM = 'http://schemas.microsoft.com/ws/2008/06/identity/claims/role';

/** The headers Easy Auth injects for a signed-in Acme account. */
function signedIn({ upn, mail, name, roles = [], roleType = 'roles', platform = true }) {
  const claims = [
    { typ: 'name', val: name },
    { typ: 'preferred_username', val: upn },
    ...(mail ? [{ typ: MAIL_CLAIM, val: mail }] : []),
    ...roles.map((role) => ({ typ: roleType, val: role })),
  ];
  const principal = { auth_typ: 'aad', claims, name_typ: MAIL_CLAIM, role_typ: ROLE_CLAIM };
  return {
    'x-ms-client-principal-name': upn,
    'x-ms-client-principal': Buffer.from(JSON.stringify(principal)).toString('base64'),
    ...(platform ? { 'x-ms-client-principal-idp': 'aad' } : {}),
  };
}

const SHASHANK = { upn: 'u120729@example.com', mail: 'shashank_srivastava@example.com', name: 'Shashank Srivastava (Non_Emp)' };
const JAIRAJ = { upn: 'u100001@example.com', mail: 'jairaj_ware@example.com', name: 'Jairaj Ware' };
// Signed in fine, and known to nobody: the address the matrix would have needed is not there.
const STRANGER = { upn: 'u100002@example.com', mail: 'tiareware_keary@example.com', name: 'Tiare Ware Keary' };
// Platform admin through Entra only: no directory entry, and still has to reach Admin.
const OWNER = { upn: 'u100003@example.com', mail: 'business_owner@example.com', name: 'Business Owner', roles: ['NVF.PlatformAdmin'] };

describe('reading the sign-in', () => {
  test('the mail address comes from the email claim, whatever the sign-in name is', () => {
    const headers = signedIn(SHASHANK);
    assert.equal(mailClaim(headers), 'shashank_srivastava@example.com');
    assert.equal(readPrincipal(headers).claims.length, 3);
  });

  test('the claim is read under its own name too, and lower-cased', () => {
    const principal = { claims: [{ typ: 'email', val: 'Shashank_Srivastava@example.com' }] };
    const headers = { 'x-ms-client-principal': Buffer.from(JSON.stringify(principal)).toString('base64') };
    assert.equal(mailClaim(headers), 'shashank_srivastava@example.com');
  });

  test('no principal, or an unreadable one, is no claims rather than a failure', () => {
    assert.equal(readPrincipal({}), null);
    assert.equal(readPrincipal({ 'x-ms-client-principal': 'not base64 json' }), null);
    assert.equal(mailClaim({ 'x-ms-client-principal': '%%%' }), null);
    assert.deepEqual(entraRoles({}), []);
  });

  test('the Entra app role becomes the platform admin role, under either claim type', () => {
    assert.deepEqual(entraRoles(signedIn({ ...OWNER })), ['PLATFORM_ADMIN']);
    assert.deepEqual(entraRoles(signedIn({ ...OWNER, roleType: ROLE_CLAIM })), ['PLATFORM_ADMIN']);
  });

  test('an app role the app does not define grants nothing', () => {
    assert.deepEqual(entraRoles(signedIn({ ...JAIRAJ, roles: ['NVF.Approver', 'Admin'] })), []);
  });

  test('Microsoft signed this person in when Easy Auth names the provider', () => {
    assert.equal(signedInByPlatform(signedIn(SHASHANK)), true);
    assert.equal(signedInByPlatform(signedIn({ ...SHASHANK, platform: false })), false);
  });

  test('the middleware hands the identity helpers the mail address, and keeps the sign-in name', () => {
    const req = { headers: signedIn(SHASHANK) };
    useMailAddress(req, {}, () => {});
    assert.equal(req.headers['x-ms-client-principal-name'], 'shashank_srivastava@example.com');
    assert.deepEqual(req.signIn, {
      name: 'u120729@example.com', mail: 'shashank_srivastava@example.com', platform: true,
    });
  });

  test('without an email claim the sign-in name is left alone, and that is recorded', () => {
    const req = { headers: signedIn({ ...SHASHANK, mail: null }) };
    useMailAddress(req, {}, () => {});
    assert.equal(req.headers['x-ms-client-principal-name'], 'u120729@example.com');
    assert.equal(req.signIn.mail, null);
  });

  test('nobody signed in passes straight through', () => {
    const req = { headers: {} };
    let called = false;
    useMailAddress(req, {}, () => { called = true; });
    assert.equal(called, true);
    assert.equal(req.signIn, undefined);
  });
});

// ---------------------------------------------------------------------------

let store;
let server;
let base;

before(async () => {
  store = await buildTestRepo({ withDemoRequests: false });
  setRepo(store);
  resetProviders();

  const app = express();
  const json = express.json({ limit: '12mb' });
  app.use((req, res, next) => (parsesOwnBody(req.path) ? next() : json(req, res, next)));
  app.use(useMailAddress);

  // As server.js has them: identity is whatever the headers say once the middleware has run.
  function currentUser(req) {
    const name = req.headers['x-ms-client-principal-name'];
    if (!name) return null;
    let claims = [];
    const encoded = req.headers['x-ms-client-principal'];
    if (encoded) {
      try {
        claims = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')).claims || [];
      } catch { /* malformed header - treat as no claims */ }
    }
    const claim = (type) => (claims.find((c) => c.typ === type) || {}).val || '';
    return { email: name, displayName: claim('name') || name };
  }
  function requireUser(req, res, next) {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: 'Sign-in required.', loginUrl: '/.auth/login/aad' });
    req.user = user;
    next();
  }

  mountRoutes(app, { currentUser, requireUser });
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    res.status(err.status || 500).json({ error: err.message });
  });
  await new Promise((resolve) => { server = app.listen(0, 'localhost', resolve); });
  const { address, family, port } = server.address();
  base = `http://${family === 'IPv6' ? `[${address}]` : address}:${port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

async function call(who, path, { method = 'GET', body } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(who ? signedIn(who) : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* an HTML page */ }
  return { status: response.status, body: parsed, text };
}

describe('a sign-in lands on the right person', () => {
  test('signed in as u######@example.com, known as their mail address', async () => {
    const { status, body } = await call(SHASHANK, '/api/me');
    assert.equal(status, 200);
    assert.equal(body.user.email, 'shashank_srivastava@example.com');
    assert.ok(body.roles.includes('PLATFORM_ADMIN'), 'with the roles the directory gives that address');
    assert.equal(body.access.participant, true);
    assert.deepEqual(body.identity, {
      platform: true, sign_in_name: 'u120729@example.com', matched_by: 'mail',
    });
  });

  test('the name shown is the directory\'s, not the account\'s "(Non_Emp)" label', async () => {
    const { body } = await call(SHASHANK, '/api/me');
    assert.equal(body.user.display_name, store.findUser('shashank_srivastava@example.com').display_name);
  });

  test('a requester reaches their own work', async () => {
    assert.equal((await call(JAIRAJ, '/api/requests?scope=mine')).status, 200);
    assert.equal((await call(JAIRAJ, '/api/config/IN')).status, 200);
  });
});

describe('the Entra platform admin role', () => {
  test('is admin access for somebody the directory has never heard of', async () => {
    const { body } = await call(OWNER, '/api/me');
    assert.ok(body.roles.includes('PLATFORM_ADMIN'));
    assert.equal(body.user.known, false);
    assert.equal(body.access.participant, true);
    assert.equal((await call(OWNER, '/api/admin')).status, 200);
  });
});

describe('signed in, but not part of the app', () => {
  test('/api/me says so, and names the people who can add them', async () => {
    const { status, body } = await call(STRANGER, '/api/me');
    assert.equal(status, 200);
    assert.equal(body.user.email, 'tiareware_keary@example.com');
    assert.equal(body.access.participant, false);
    assert.deepEqual(body.roles, []);
    assert.ok(body.access.admins.some((a) => a.email === 'shashank_srivastava@example.com'),
      'the platform admin is listed to ask');
  });

  test('every API that would show them something refuses, with the code the client knows', async () => {
    for (const path of [
      '/api/config/IN', '/api/requests', '/api/master/customers?q=a', '/api/master/products?q=a',
      '/api/directory/users', '/api/reports/summary', '/api/dev/outbox', '/api/admin',
    ]) {
      const { status, body } = await call(STRANGER, path);
      assert.equal(status, 403, `${path} answered ${status}`);
      assert.equal(body.code, 'NOT_SET_UP', `${path} should say why`);
    }
  });

  test('and so does a write', async () => {
    const { status, body } = await call(STRANGER, '/api/requests', { method: 'POST', body: { purpose: 'Samples' } });
    assert.equal(status, 403);
    assert.equal(body.code, 'NOT_SET_UP');
  });

  test('the outbox page, which is not under /api, is refused as well', async () => {
    assert.equal((await call(STRANGER, '/dev/outbox')).status, 403);
  });

  test('nobody signed in still meets the ordinary sign-in answer, not the gate', async () => {
    const { status, body } = await call(null, '/api/requests');
    assert.equal(status, 401);
    assert.equal(body.loginUrl, '/.auth/login/aad');
  });

  test('a person the matrix names is part of the app even with no role in the directory', () => {
    const named = [...matrixPeople(store, 'IN')][0];
    assert.equal(hasAccess(store, 'IN', named, []), true);
    assert.equal(hasAccess(store, 'IN', 'tiareware_keary@example.com', []), false);
  });
});

describe('being turned away is written down, once a day', () => {
  test('the page notes it, and a second visit the same day adds nothing', async () => {
    const first = await call(STRANGER, '/api/me/turned-away', { method: 'POST', body: {} });
    assert.equal(first.status, 201);
    assert.equal(first.body.recorded, true);
    const again = await call(STRANGER, '/api/me/turned-away', { method: 'POST', body: {} });
    assert.equal(again.body.recorded, false);
  });

  test('somebody with access is never noted', async () => {
    const { body } = await call(JAIRAJ, '/api/me/turned-away', { method: 'POST', body: {} });
    assert.equal(body.recorded, false);
  });

  test('Admin › People lists them by the address they signed in with', async () => {
    const { status, body } = await call(SHASHANK, '/api/admin/people/turned-away');
    assert.equal(status, 200);
    const row = body.people.find((p) => p.email === 'tiareware_keary@example.com');
    assert.ok(row, 'the stranger is on the list');
    assert.equal(row.display_name, 'Tiare Ware Keary');
    assert.equal(row.sign_in_name, 'u100002@example.com');
  });

  test('a requester cannot read that list', async () => {
    assert.equal((await call(JAIRAJ, '/api/admin/people/turned-away')).status, 403);
  });

  test('once they are added, they come off it', async () => {
    const added = await call(SHASHANK, '/api/admin/people', {
      method: 'POST',
      body: { email: 'tiareware_keary@example.com', display_name: 'Tiare Ware Keary', roles: ['REQUESTER'] },
    });
    assert.equal(added.status, 201);
    const { body } = await call(SHASHANK, '/api/admin/people/turned-away');
    assert.ok(!body.people.some((p) => p.email === 'tiareware_keary@example.com'));
    assert.equal((await call(STRANGER, '/api/me')).body.access.participant, true);
  });
});

describe('the development tools, once Microsoft signs people in', () => {
  const mine = 'jairaj_ware@example.com';
  before(() => {
    store.addMail({ to_address: mine, subject: 'For Jairaj', template: 'submitted', status: 'DEV_OUTBOX', html: '<p>a</p>' });
    store.addMail({ to_address: 'someone_else@example.com', cc: `${mine}, x@example.com`, subject: 'Copied to Jairaj', template: 'approved', status: 'DEV_OUTBOX', html: '<p>b</p>' });
    store.addMail({ to_address: 'someone_else@example.com', subject: 'Not for Jairaj', template: 'approved', status: 'DEV_OUTBOX', html: '<p>c</p>' });
  });

  test('the outbox shows a signed-in person what was sent or copied to them, and nothing else', async () => {
    const { status, body } = await call(JAIRAJ, '/api/dev/outbox');
    assert.equal(status, 200);
    const subjects = body.rows.map((m) => m.subject);
    assert.ok(subjects.includes('For Jairaj'));
    assert.ok(subjects.includes('Copied to Jairaj'));
    assert.ok(!subjects.includes('Not for Jairaj'));
    assert.equal(body.only_mine, true);
  });

  test('somebody else\'s message reads as not there', async () => {
    const other = store.listMail({ limit: 100 }).find((m) => m.subject === 'Not for Jairaj');
    assert.equal((await call(JAIRAJ, `/dev/outbox/${other.id}`)).status, 404);
    const theirs = store.listMail({ limit: 100 }).find((m) => m.subject === 'For Jairaj');
    assert.equal((await call(JAIRAJ, `/dev/outbox/${theirs.id}`)).status, 200);
  });

  test('an admin still sees every message', async () => {
    const { body } = await call(SHASHANK, '/api/dev/outbox');
    assert.ok(body.rows.some((m) => m.subject === 'Not for Jairaj'));
    assert.equal(body.only_mine, false);
  });

  test('under the development stub the outbox is still the tester\'s whole view', async () => {
    const { body } = await call({ ...JAIRAJ, platform: false }, '/api/dev/outbox');
    assert.ok(body.rows.some((m) => m.subject === 'Not for Jairaj'));
  });

  test('"Viewing as" is refused rather than left looking as if it works', async () => {
    const { status } = await call(SHASHANK, '/api/dev/impersonate', {
      method: 'POST', body: { email: 'jairaj_ware@example.com' },
    });
    assert.equal(status, 409);
    assert.equal((await call(SHASHANK, '/api/dev/personas')).status, 409);
  });
});
