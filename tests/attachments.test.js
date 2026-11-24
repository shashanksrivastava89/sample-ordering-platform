/**
 * Where an attached file lives, and how much of it a mail can carry.
 *
 * Both answers changed on 8 Sep. Hritik needs to enclose tender copies — "the tender file
 * itself used to be around 20, 30 MB" — and Nikita's team photograph damaged machines, so the
 * limit went from 5 MB to 50. That broke two things at once. A file that size cannot sit
 * inside the request document, because PostgresRepo reads every document into memory to build
 * its projection and rewrites the whole thing on every save; and it cannot be carried by mail
 * either, because Graph's inline attachment collection stops at 3 MB per message.
 *
 * So the bytes moved out of the document, and a message now carries what fits and names the
 * rest. Gogan's requirement — the approvers must be able to see the paperwork — is met for the
 * ordinary case and fails out loud rather than silently for the large one.
 */

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { getProviders, resetProviders } from '../server/providers/index.js';
import {
  createDraft, patchDraft, reviewDraft, submitRequest, addAttachment, removeAttachment,
} from '../server/core/requests.js';
import {
  MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_REQUEST, MAX_MAIL_ATTACHMENT_BYTES,
} from '../server/core/env.js';
import { shippableCustomer } from './fixtures/customers.js';

let store;
let providers;

const JAIRAJ = { email: 'jairaj_ware@example.com', display_name: 'Jairaj Ware' };
const ROLES = ['REQUESTER'];

async function freshStore() {
  const next = await buildTestRepo({ withDemoRequests: false });
  setRepo(next);
  resetProviders();
  providers = getProviders();
  return next;
}

before(async () => { store = await freshStore(); });
beforeEach(async () => { store = await freshStore(); });

/** A file of a given size, as base64. Compressible content, which is fine — size is size. */
function fileOf(bytes) {
  return Buffer.alloc(bytes, 'a').toString('base64');
}

function draft() {
  return createDraft(store, JAIRAJ, ROLES, { purpose: 'Samples' });
}

/** A complete draft, submitted, so there is an approval mail to inspect. */
async function submitted({ files = [] } = {}) {
  const request = draft();
  const product = store.searchProducts('', { limit: 1 })[0];
  const customer = shippableCustomer(store);
  patchDraft(store, JAIRAJ, ROLES, request.id, {
    header: {
      sold_to_customer: customer.customer_code,
      sold_to_name: customer.name,
      ship_to_customer: customer.customer_code,
      ship_to_name: customer.name,
      address: customer.address.street || 'Street',
      city: customer.address.city || 'City',
      foc_justification: 'Evaluation units for the customer trial agreed on 12 Jul.',
    },
    lines: [{
      product_code: product.product_code,
      description: product.description,
      qty: 1,
      unit_price_inr: product.list_price_inr,
    }],
  });
  for (const file of files) {
    addAttachment(store, JAIRAJ, ROLES, request.id, {
      filename: file.filename,
      content_type: file.content_type || 'application/pdf',
      content_base64: fileOf(file.bytes),
    });
  }
  const { confirmation_token: token } = reviewDraft(store, JAIRAJ, ROLES, request.id);
  return (await submitRequest(store, providers, JAIRAJ, ROLES, request.id, token)).request;
}

// ---------------------------------------------------------------------------

describe('where the bytes live', () => {
  test('the request document carries the metadata and not the file', async () => {
    const request = draft();
    addAttachment(store, JAIRAJ, ROLES, request.id, {
      filename: 'quotation.pdf',
      content_type: 'application/pdf',
      content_base64: fileOf(4096),
    });

    const [meta] = store.getRequest(request.id).attachments;
    assert.equal(meta.filename, 'quotation.pdf');
    assert.equal(meta.size, 4096);
    assert.equal(meta.content_base64, undefined, 'the bytes must not be in the document');
    assert.equal(meta.storage_ref, meta.id, 'and the document says where they are');

    assert.equal(
      Buffer.from(await store.readAttachmentBytes(meta.storage_ref), 'base64').byteLength,
      4096,
      'the store gives them back intact'
    );
  });

  test('removing an attachment takes its bytes with it', async () => {
    const request = draft();
    const { attachment } = addAttachment(store, JAIRAJ, ROLES, request.id, {
      filename: 'wrong-file.pdf', content_type: 'application/pdf', content_base64: fileOf(2048),
    });

    removeAttachment(store, JAIRAJ, ROLES, request.id, attachment.id);
    assert.equal(await store.readAttachmentBytes(attachment.id), null);
  });

  test('deleting the whole request does too', async () => {
    const request = draft();
    const { attachment } = addAttachment(store, JAIRAJ, ROLES, request.id, {
      filename: 'gone.pdf', content_type: 'application/pdf', content_base64: fileOf(2048),
    });

    store.deleteRequest(request.id);
    assert.equal(await store.readAttachmentBytes(attachment.id), null);
  });

  test('a snapshot still round-trips a request with its file', async () => {
    // The steward has no other way to move an attachment between environments, so the
    // snapshot inlines the bytes on the way out and splits them back out on the way in.
    const request = draft();
    const { attachment } = addAttachment(store, JAIRAJ, ROLES, request.id, {
      filename: 'invoice.pdf', content_type: 'application/pdf', content_base64: fileOf(3000),
    });

    const snapshot = JSON.parse(JSON.stringify(await store.exportSnapshot()));
    const carried = snapshot.requests
      .find((r) => r.id === request.id).attachments
      .find((a) => a.id === attachment.id);
    assert.ok(carried.content_base64, 'the export carries the bytes');

    const empty = await freshStore();
    empty.importSnapshot(snapshot);
    assert.equal(
      Buffer.from(await empty.readAttachmentBytes(attachment.id), 'base64').byteLength,
      3000
    );
    assert.equal(
      empty.getRequest(request.id).attachments[0].content_base64,
      undefined,
      'and puts them back outside the document'
    );
  });
});

// ---------------------------------------------------------------------------

describe('the limits', () => {
  test('fifty megabytes is the agreed size, and it is accepted', () => {
    assert.equal(MAX_ATTACHMENT_BYTES, 50 * 1024 * 1024);
    const request = draft();
    const { attachment } = addAttachment(store, JAIRAJ, ROLES, request.id, {
      filename: 'tender.pdf',
      content_type: 'application/pdf',
      content_base64: fileOf(MAX_ATTACHMENT_BYTES),
    });
    assert.equal(attachment.size, MAX_ATTACHMENT_BYTES);
  });

  test('a file over it is refused in words, naming the limit', () => {
    const request = draft();
    assert.throws(
      () => addAttachment(store, JAIRAJ, ROLES, request.id, {
        filename: 'far-too-big.pdf',
        content_type: 'application/pdf',
        content_base64: fileOf(MAX_ATTACHMENT_BYTES + 1024),
      }),
      (err) => err.status === 400 && /50 MB/.test(err.message)
    );
  });

  test('ten files, and the eleventh is refused', () => {
    assert.equal(MAX_ATTACHMENTS_PER_REQUEST, 10);
    const request = draft();
    for (let i = 0; i < MAX_ATTACHMENTS_PER_REQUEST; i += 1) {
      addAttachment(store, JAIRAJ, ROLES, request.id, {
        filename: `photo-${i}.png`, content_type: 'image/png', content_base64: fileOf(64),
      });
    }
    assert.throws(
      () => addAttachment(store, JAIRAJ, ROLES, request.id, {
        filename: 'one-too-many.png', content_type: 'image/png', content_base64: fileOf(64),
      }),
      (err) => err.status === 400
    );
  });

  test('an Outlook email is a perfectly good attachment', () => {
    // Hritik asked for it directly. There is no type allowlist and none is wanted: one
    // that has to admit arbitrary .msg files would not be a gate.
    const request = draft();
    const { attachment } = addAttachment(store, JAIRAJ, ROLES, request.id, {
      filename: 'customer request.msg',
      content_type: 'application/vnd.ms-outlook',
      content_base64: fileOf(9000),
    });
    assert.equal(attachment.filename, 'customer request.msg');
  });
});

// ---------------------------------------------------------------------------

describe('what a mail can carry', () => {
  const filesOn = (mail) => (mail.attachments || []).map((a) => a.filename);

  test('a small file rides along, as Gogan asked', async () => {
    const request = await submitted({ files: [{ filename: 'quotation.pdf', bytes: 40 * 1024 }] });
    const mail = store.listMail({ requestId: request.id })
      .find((m) => m.template === 'approval-needed');

    assert.deepEqual(filesOn(mail), ['quotation.pdf']);
    assert.match(mail.html, /quotation\.pdf/);
  });

  test('one too big to send is named in the body instead, with a link', async () => {
    const request = await submitted({
      files: [{ filename: 'tender.pdf', bytes: MAX_MAIL_ATTACHMENT_BYTES + 1024 }],
    });
    const mail = store.listMail({ requestId: request.id })
      .find((m) => m.template === 'approval-needed');

    assert.deepEqual(filesOn(mail), [], 'it cannot be attached');
    assert.match(mail.html, /tender\.pdf/, 'but the approver is told it exists');
    assert.match(mail.html, /Too large to attach/);
    assert.match(mail.html, new RegExp(`/#/requests/${request.id}`), 'and where to read it');
  });

  test('a mixed set carries what fits and says what it left', async () => {
    const request = await submitted({
      files: [
        { filename: 'photo.png', bytes: 80 * 1024, content_type: 'image/png' },
        { filename: 'tender.pdf', bytes: MAX_MAIL_ATTACHMENT_BYTES + 1024 },
      ],
    });
    const mail = store.listMail({ requestId: request.id })
      .find((m) => m.template === 'approval-needed');

    assert.deepEqual(filesOn(mail), ['photo.png']);
    assert.match(mail.html, /tender\.pdf/);
    assert.match(mail.html, /Too large to attach/);
  });

  test('the budget is per message, not per file', async () => {
    // Three files each comfortably under the cap can still exceed it together, and Graph's
    // limit is on the message. The third is named rather than pushing the message over.
    const each = Math.floor(MAX_MAIL_ATTACHMENT_BYTES * 0.4);
    const request = await submitted({
      files: [
        { filename: 'a.pdf', bytes: each },
        { filename: 'b.pdf', bytes: each },
        { filename: 'c.pdf', bytes: each },
      ],
    });
    const mail = store.listMail({ requestId: request.id })
      .find((m) => m.template === 'approval-needed');

    assert.deepEqual(filesOn(mail), ['a.pdf', 'b.pdf']);
    assert.match(mail.html, /c\.pdf/);
  });
});
