/**
 * The two request bodies that are legitimately huge, over HTTP.
 *
 * A snapshot import carries the whole product and customer master: UAT's is 35,000 rows and
 * the export runs past 30 MB, which the API's general 12 MB body limit refused with a 413 the
 * first time a reset was tried against real data. An attachment upload is the other, since
 * the limit went to 50 MB on 8 Sep — about 67 MB of base64, which the general parser would
 * refuse before the code that explains limits in words ever ran.
 *
 * Both routes parse their own body at their own limit, and everything else keeps the general
 * one. These are the tests that would have caught either.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { resetProviders } from '../server/providers/index.js';
import { mountRoutes, parsesOwnBody } from '../server/routes/index.js';
import { createDraft } from '../server/core/requests.js';

let store;
let server;
let base;
let identity = null;

const ADMIN = { email: 'shashank_srivastava@example.com', displayName: 'Shashank Srivastava' };

before(async () => {
  store = await buildTestRepo({ withDemoRequests: false });
  setRepo(store);
  resetProviders();

  // The same parser arrangement server.js uses: the general limit for everything, and the
  // snapshot import left to parse itself.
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

async function post(path, body) {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

describe('importing a snapshot over the wire', () => {
  test('a snapshot far bigger than the general body limit is restored in full', async () => {
    identity = ADMIN;
    const snapshot = await store.exportSnapshot();
    const template = snapshot.products[0];

    // Enough products to push the body well past 12 MB — the shape of the real master.
    const padded = [];
    for (let i = 0; i < 30000; i += 1) {
      padded.push({
        ...template,
        product_code: `PAD${String(i).padStart(6, '0')}`,
        description: `${template.description} — padding row ${i} ${'x'.repeat(400)}`,
      });
    }
    snapshot.products = [...snapshot.products, ...padded];
    const body = JSON.stringify({ snapshot });
    assert.ok(body.length > 12 * 1024 * 1024, `the body is bigger than the general limit (${body.length} bytes)`);

    const { status, body: result } = await post('/api/snapshot/import', body);
    assert.equal(status, 200, JSON.stringify(result));
    assert.equal(result.restored.products, snapshot.products.length, 'every product came back');
    assert.equal(store.getProduct('PAD029999')?.product_code, 'PAD029999');
  });

  test('every other route keeps the general limit', async () => {
    identity = ADMIN;
    const { status } = await post('/api/requests', JSON.stringify({ padding: 'x'.repeat(13 * 1024 * 1024) }));
    assert.equal(status, 413);
  });

  test('the import still needs the capability, whatever its size', async () => {
    identity = { email: 'jairaj_ware@example.com', displayName: 'Jairaj Ware' };
    const { status } = await post('/api/snapshot/import', JSON.stringify({ snapshot: await store.exportSnapshot() }));
    assert.equal(status, 403);
  });
});

// ---------------------------------------------------------------------------

describe('uploading and fetching an attachment over the wire', () => {
  /** A file big enough to prove the route is not using the general 12 MB parser. */
  const BIG = 20 * 1024 * 1024;

  test('a file past the general body limit uploads, and comes back byte for byte', async () => {
    identity = ADMIN;
    const draft = createDraft(
      store,
      { email: ADMIN.email, display_name: ADMIN.displayName },
      ['PLATFORM_ADMIN'],
      { purpose: 'Samples', requester_email: ADMIN.email }
    );

    const content = Buffer.alloc(BIG, 'z');
    const body = JSON.stringify({
      filename: 'tender copy.pdf',
      content_type: 'application/pdf',
      content_base64: content.toString('base64'),
    });
    assert.ok(body.length > 12 * 1024 * 1024, `the body is past the general limit (${body.length})`);

    const upload = await post(`/api/requests/${draft.id}/attachments`, body);
    assert.equal(upload.status, 201, JSON.stringify(upload.body));
    assert.equal(upload.body.attachment.size, BIG);
    assert.equal(upload.body.attachment.content_base64, undefined,
      'the upload response must not hand the file straight back');

    const download = await fetch(
      `${base}/api/requests/${draft.id}/attachments/${upload.body.attachment.id}`
    );
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'application/pdf');
    assert.match(download.headers.get('content-disposition') || '', /^attachment;/);
    assert.equal(Buffer.from(await download.arrayBuffer()).byteLength, BIG);
  });

  test('a type nobody should render inline is served as a plain download', async () => {
    /*
      There is no allowlist on upload and there should not be — Outlook .msg files have to be
      accepted. So the defence is on the way out: the browser is told to save the file, told
      not to sniff, and given a neutral type for anything but the few worth rendering.
    */
    identity = ADMIN;
    const draft = createDraft(
      store,
      { email: ADMIN.email, display_name: ADMIN.displayName },
      ['PLATFORM_ADMIN'],
      { purpose: 'Samples', requester_email: ADMIN.email }
    );

    const upload = await post(`/api/requests/${draft.id}/attachments`, JSON.stringify({
      filename: 'customer request.msg',
      content_type: 'text/html',
      content_base64: Buffer.from('<script>alert(1)</script>').toString('base64'),
    }));
    assert.equal(upload.status, 201);

    const download = await fetch(
      `${base}/api/requests/${draft.id}/attachments/${upload.body.attachment.id}`
    );
    assert.equal(download.headers.get('content-type'), 'application/octet-stream',
      'an uploader-supplied text/html must not be echoed back');
    assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
  });
});
