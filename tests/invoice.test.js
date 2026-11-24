/**
 * Reading an invoice, and checking a request against it.
 *
 * The fixture is a real Acme commercial invoice, kept because the question this answers is
 * "does the *actual* SAP output parse" and a hand-made PDF would answer a different one. It is
 * an intercompany shipment — Acme Singapore to Acme Australia — so it carries no
 * third-party customer, and its layout is the template India's invoices use.
 *
 * Two things are being protected. That the parser reads this file completely and correctly,
 * which the invoice's own printed total is used to prove. And that when it cannot read a file,
 * it says so instead of reporting a clean check — the failure mode that would quietly approve
 * the wrong thing.
 */

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { resetProviders, getProviders } from '../server/providers/index.js';
import { readInvoice, parseInvoiceDate } from '../server/core/invoice.js';
import { readPdfText } from '../server/core/pdf.js';
import { checkAgainstInvoice } from '../server/core/invoice-check.js';
import {
  createDraft, patchDraft, addAttachment, removeAttachment,
} from '../server/core/requests.js';
import { validateRequest } from '../server/core/validation.js';
import { shippableCustomer } from './fixtures/customers.js';

const FIXTURE = 'tests/fixtures/invoice-sample.pdf';
const JAIRAJ = { email: 'jairaj_ware@example.com', display_name: 'Jairaj Ware' };
const NIKITA = { email: 'nikita_butala@example.com', display_name: 'Nikita Butala' };
const ROLES = ['REQUESTER'];

let store;
let pdf;

async function freshStore() {
  const next = await buildTestRepo({ withDemoRequests: false });
  setRepo(next);
  resetProviders();
  return next;
}

before(async () => {
  store = await freshStore();
  pdf = readFileSync(FIXTURE);
});
beforeEach(async () => { store = await freshStore(); });

// ---------------------------------------------------------------------------

describe('reading the PDF', () => {
  test('the invoice has a text layer, so nothing needs OCR', () => {
    // The premise of the whole approach. If this ever fails for a real invoice, that invoice
    // is a scan and the answer is different.
    const doc = readPdfText(pdf);
    assert.equal(doc.hasTextLayer, true);
    assert.equal(doc.pages.length, 4);
  });

  test('a PDF with no text layer is reported as such, not as an empty invoice', () => {
    /*
      The failure that matters. Somebody prints the invoice, scans it, attaches the scan — and
      a reader that returns "no problems found" has told them the check passed when it never
      ran. So the reason is part of the answer.
    */
    const scan = Buffer.from('%PDF-1.4\n% no content streams at all\n%%EOF\n');
    const read = readInvoice(scan);
    assert.equal(read.readable, false);
    assert.equal(read.reason, 'NO_TEXT_LAYER');
  });

  test('something that is not a PDF is refused rather than guessed at', () => {
    const read = readInvoice(Buffer.from('this is a text file'));
    assert.equal(read.readable, false);
    assert.equal(read.reason, 'NOT_A_PDF');
  });
});

// ---------------------------------------------------------------------------

describe('reading the invoice', () => {
  test('the header fields come back as printed', () => {
    const invoice = readInvoice(pdf);
    assert.equal(invoice.readable, true);
    assert.equal(invoice.invoice_number, '9000000010');
    assert.equal(invoice.invoice_date, '2026-05-29');
    assert.equal(invoice.currency, 'AUD');
  });

  test('both parties come back whole', () => {
    // Bill-to is the party the invoice is raised on, which is what a request calls sold-to.
    const invoice = readInvoice(pdf);
    assert.equal(invoice.bill_to[0], 'ACME LIFE SCIENCES PTY LTD');
    assert.ok(invoice.bill_to.includes('1A/62 Ferndell Street'));
    assert.equal(invoice.ship_to[0], 'ACME LABS PTY, LTD.');
    assert.ok(invoice.ship_to.includes('3E/62 Ferndell Street'));
    // Two different addresses on one invoice, which is the case the check exists for.
    assert.notDeepEqual(invoice.bill_to, invoice.ship_to);
  });

  test('every item is read, across all four pages', () => {
    const invoice = readInvoice(pdf);
    assert.equal(invoice.items.length, 7);
    assert.deepEqual(
      invoice.items.map((i) => i.material).sort(),
      ['12000949', '12020041', '171B6015M', '2702154', '2901006', '7326227', '7326227'].sort()
    );
  });

  test('the parsed lines add up to the total the invoice prints', () => {
    /*
      The check that makes the rest of this trustworthy.

      Every other assertion here says "this value equals the value I read off the page", which
      only proves the parser is consistent with itself. The invoice states its own total,
      computed by SAP from the same rows — so if the parse dropped a line, misread a figure, or
      picked up a row twice, the sum stops matching and this fails.
    */
    const invoice = readInvoice(pdf);
    const sum = invoice.items.reduce(
      (total, item) => total + Number(String(item.line_total).replace(/,/g, '')),
      0
    );
    assert.equal(sum.toFixed(2), '56401.42');
  });

  test('a row whose description wraps is still read correctly', () => {
    /*
      The row that breaks a naive reader. Its description runs onto a second line, which pushes
      the material number six points below the rest of the row — so anything that treats a line
      of text as a row loses it, and the loss looks like a clean parse of six items.
    */
    const invoice = readInvoice(pdf);
    const wrapped = invoice.items.find((item) => item.material === '2702154');
    assert.ok(wrapped, 'the wrapped row should still yield its material number');
    assert.equal(wrapped.qty, '18');
    assert.equal(wrapped.line_total, '26997.66');
    assert.match(wrapped.description, /B-THAL/);
  });

  test('an empty column does not shift the ones after it', () => {
    // Delivery # is declared by the form and filled on none of these rows. If a blank column
    // slid everything left, the batch number would end up in the material field.
    const invoice = readInvoice(pdf);
    const item = invoice.items.find((i) => i.material === '12000949');
    assert.equal(item.batch, '64726186');
    assert.equal(item.uom, 'EA');
    assert.equal(item.currency, 'AUD');
  });

  test('both date formats on the form are understood', () => {
    assert.equal(parseInvoiceDate('May 29, 2026'), '2026-05-29');
    assert.equal(parseInvoiceDate('01-JUN-27'), '2027-06-01');
    assert.equal(parseInvoiceDate('not a date'), null);
  });
});

// ---------------------------------------------------------------------------

describe('checking a request against the invoice', () => {
  /** A draft carrying these product codes, and the parsed fixture invoice attached. */
  function requestFor(codes, header = {}) {
    const draft = createDraft(store, JAIRAJ, ROLES, { purpose: 'Local Warranty' });
    const customer = shippableCustomer(store);

    const { request } = patchDraft(store, JAIRAJ, ROLES, draft.id, {
      header: {
        sold_to_customer: customer.customer_code,
        sold_to_name: customer.name,
        case_number: 'N/A',
        original_invoice_number: '9000000010',
        original_invoice_date: '2026-05-29',
        ship_to_customer: customer.customer_code,
        ship_to_name: customer.name,
        address: customer.address.street || 'Street',
        city: customer.address.city || 'City',
        ...header,
      },
      lines: codes.map((code) => ({
        product_code: code,
        description: 'Whatever this is',
        qty: 1,
        unit_price_inr: 100,
        line_attrs: {},
      })),
    });
    return request;
  }

  const codes = (issues) => issues.map((i) => i.code);

  test('a product that is not on the invoice is named', () => {
    // Nikita: "they are asking for the product which does not mention in the invoice. In such
    // cases we are rejecting." Exact string match, so this one can be stated confidently.
    const request = requestFor(['12000949', '99999999']);
    const issues = checkAgainstInvoice(store, request, readInvoice(pdf));

    const missing = issues.find((i) => i.code === 'INVOICE_PRODUCT_MISSING');
    assert.ok(missing);
    assert.match(missing.message, /99999999/);
    assert.ok(!missing.message.includes('12000949 does'), 'the product that is on it is not named');
  });

  test('a request whose products are all on the invoice is silent about them', () => {
    const request = requestFor(['12000949', '2901006']);
    const issues = checkAgainstInvoice(store, request, readInvoice(pdf));
    assert.ok(!codes(issues).includes('INVOICE_PRODUCT_MISSING'));
  });

  test('nothing it finds ever blocks a submit', () => {
    /*
      Nikita put the legitimate-mismatch rate at about 5% — BSP Diagnostic was discontinued
      while its stock still ships elsewhere, and those NVFs are raised with a deliberate
      mismatch. A rule that refuses the correct answer one time in twenty gets worked around,
      and then it protects nothing.
    */
    const request = requestFor(['99999999']);
    const issues = checkAgainstInvoice(store, request, readInvoice(pdf));
    assert.ok(issues.length > 0, 'this request should raise something');
    assert.ok(issues.every((i) => i.severity === 'warning'));
  });

  test('the party check says whether it compared codes or names', () => {
    /*
      The honesty this turns on. The sample invoice prints no customer code, so the comparison
      is by name — useful, and not the same thing as verified. Presenting a name guess as a
      confirmed mismatch would have people re-raising correct requests.
    */
    const request = requestFor(['12000949']);
    const issues = checkAgainstInvoice(store, request, readInvoice(pdf));

    const party = issues.find((i) => i.code === 'INVOICE_PARTY_MISMATCH');
    assert.ok(party, 'an India customer against an Australian invoice should not match');
    assert.match(party.fix, /by name/);
    assert.match(party.fix, /false alarm/);
  });

  test('an unreadable invoice is a finding, not a pass', () => {
    const request = requestFor(['12000949']);
    const issues = checkAgainstInvoice(store, request, {
      readable: false, reason: 'NO_TEXT_LAYER', items: [], bill_to: [], ship_to: [],
    });
    const issue = issues.find((i) => i.code === 'INVOICE_NO_TEXT_LAYER');
    assert.ok(issue);
    assert.match(issue.message, /scan/);
  });

  test('no invoice at all raises nothing', () => {
    // Most requests are not replacements and have no invoice. Silence is correct there.
    const request = requestFor(['12000949']);
    assert.deepEqual(checkAgainstInvoice(store, request, null), []);
  });
});

// ---------------------------------------------------------------------------

describe('attaching the invoice to a request', () => {
  /** Any approved request from the demo data, and the roles CS act with. */
  async function approvedRequest() {
    const seeded = await buildTestRepo({ withDemoRequests: true });
    setRepo(seeded);
    resetProviders();
    store = seeded;
    const approved = [...seeded.requests.values()].find((r) => r.status === 'APPROVED');
    assert.ok(approved, 'the demo data should contain an approved request');
    return { approved, csRoles: ['CSR'] };
  }

  function draftWithInvoice(codes = ['99999999']) {
    const draft = createDraft(store, JAIRAJ, ROLES, { purpose: 'Local Warranty' });
    const customer = shippableCustomer(store);

    patchDraft(store, JAIRAJ, ROLES, draft.id, {
      header: {
        sold_to_customer: customer.customer_code,
        sold_to_name: customer.name,
        case_number: 'N/A',
        original_invoice_number: '9000000010',
        original_invoice_date: '2026-05-29',
        ship_to_customer: customer.customer_code,
        ship_to_name: customer.name,
        address: customer.address.street || 'Street',
        city: customer.address.city || 'City',
      },
      lines: codes.map((code) => ({
        product_code: code, description: 'Item', qty: 1, unit_price_inr: 100, line_attrs: {},
      })),
    });

    addAttachment(store, JAIRAJ, ROLES, draft.id, {
      filename: 'invoice-9000000001.pdf',
      content_type: 'application/pdf',
      content_base64: pdf.toString('base64'),
    });

    return store.getRequest(draft.id);
  }

  test('attaching it reads it, once, and keeps the result', () => {
    // Parsed at upload rather than on every validation pass: the file does not change, and
    // validation runs on every keystroke.
    const request = draftWithInvoice();
    assert.equal(request.invoice.readable, true);
    assert.equal(request.invoice.invoice_number, '9000000010');
    assert.equal(request.invoice.items.length, 7);
    assert.equal(request.invoice.filename, 'invoice-9000000001.pdf');
  });

  test('the checks then run as part of ordinary validation', () => {
    const request = draftWithInvoice(['99999999']);
    const validation = validateRequest(store, request);

    const found = validation.todo.find((i) => i.code === 'INVOICE_PRODUCT_MISSING');
    assert.ok(found, 'the mismatch should reach the checklist');
    assert.equal(found.severity, 'warning');
  });

  test('removing the file removes what was read from it', () => {
    // Otherwise the checks go on comparing against a document nobody can open any more, and
    // the warning names an invoice the requester has no way to look at.
    const request = draftWithInvoice(['99999999']);
    assert.ok(request.invoice, 'the fixture should have an invoice to remove');

    removeAttachment(store, JAIRAJ, ROLES, request.id, request.invoice.attachment_id);

    const after = store.getRequest(request.id);
    assert.equal(after.invoice, null);
    assert.ok(!validateRequest(store, after).todo.some((i) => i.code === 'INVOICE_PRODUCT_MISSING'));
  });

  test('customer service may swap the invoice on an approved request', async () => {
    /*
      Jorja, 25 Aug, on losing a whole approval round to a small correction: "then it will be a
      huge task again from start to end." The requester attaches whatever copy they have —
      often one a customer forwarded — and customer service have the authoritative one out of
      SAP. Returning the request to change a file would be exactly that huge task.

      Narrow on purpose: an approved request, a PDF, customer service. Everyone else still gets
      the old answer.
    */
    const { csRoles, approved } = await approvedRequest();

    assert.throws(
      () => addAttachment(store, JAIRAJ, ROLES, approved.id, {
        filename: 'mine.pdf', content_type: 'application/pdf', content_base64: pdf.toString('base64'),
      }),
      (err) => /customer service/i.test(err.message)
    );

    const result = addAttachment(store, NIKITA, csRoles, approved.id, {
      filename: 'invoice-9000000001.pdf',
      content_type: 'application/pdf',
      content_base64: pdf.toString('base64'),
    });
    assert.equal(result.invoice.invoice_number, '9000000010');

    // Its own act on the trail. A document added after the approvals is the first thing
    // anybody auditing this will look for, and it must not read as an ordinary upload.
    const event = store.listAudit({ entityId: approved.id })
      .find((e) => e.action === 'CS_INVOICE_REPLACED');
    assert.ok(event);
    assert.match(event.detail, /9000000010/);
  });

  test('a non-PDF attachment is not mistaken for an invoice', () => {
    const draft = createDraft(store, JAIRAJ, ROLES, { purpose: 'Local Warranty' });
    addAttachment(store, JAIRAJ, ROLES, draft.id, {
      filename: 'customer-email.txt',
      content_type: 'text/plain',
      content_base64: Buffer.from('please send replacements').toString('base64'),
    });
    assert.ok(!store.getRequest(draft.id).invoice);
  });
});
