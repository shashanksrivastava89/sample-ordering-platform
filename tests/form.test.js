/**
 * What the form asks for, after the 20 Aug meeting.
 *
 * Three changes, each traceable to something Jorja said, and each of them the kind of thing
 * that is easy to half-implement — a field that appears but is not checked, a value the form
 * offers but the server rejects, a purpose that reveals more and quietly demands more too.
 */

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { resetProviders } from '../server/providers/index.js';
import { createDraft, patchDraft } from '../server/core/requests.js';
import { validateRequest } from '../server/core/validation.js';
import {
  visibleHeaderFields, visibleLineColumns, purposeRequirements, INVOICE_FIELDS,
} from '../server/core/templates.js';
import { shippableCustomer, shippableCustomers } from './fixtures/customers.js';

let store;

const JAIRAJ = { email: 'jairaj_ware@example.com', display_name: 'Jairaj Ware' };
const ROLES = ['REQUESTER'];

async function freshStore() {
  const next = await buildTestRepo({ withDemoRequests: false });
  setRepo(next);
  resetProviders();
  return next;
}

before(async () => { store = await freshStore(); });
beforeEach(async () => { store = await freshStore(); });

/** Any product. The master carries no lots any more, so they are all the same shape. */
function anyProduct() {
  const found = store.searchProducts('', { limit: 1 })[0];
  assert.ok(found, 'the seed should contain products');
  return found;
}

/** A draft filled in far enough that only the thing under test is missing. */
function draftWith({ header = {}, lines = null, purpose = 'Samples' } = {}) {
  const draft = createDraft(store, JAIRAJ, ROLES, { purpose });
  const customer = shippableCustomer(store);
  const product = anyProduct();

  return patchDraft(store, JAIRAJ, ROLES, draft.id, {
    header: {
      sold_to_customer: customer.customer_code,
      sold_to_name: customer.name,
      case_number: 'N/A',
      ship_to_customer: customer.customer_code,
      ship_to_name: customer.name,
      address: customer.address.street || 'Street',
      city: customer.address.city || 'City',
      foc_justification: 'Evaluation units for a customer trial.',
      nib_testing_code: 'NIB-TEST-1',
      rr_contract_number: 'RR-1',
      ...header,
    },
    lines: lines || [{
      product_code: product.product_code,
      description: product.description,
      qty: 2,
      unit_price_inr: product.list_price_inr,
      line_attrs: { lot_number: 'L26A0417', mfg_date: '2026-01-01', expiry: '2027-01-01' },
    }],
  });
}

const blockers = (validation) => validation.todo
  .filter((item) => item.severity === 'blocking')
  .map((item) => item.messageKey || item.message);

// ---------------------------------------------------------------------------

describe('sold-to, on every request', () => {
  test('the form asks for it on every purpose', () => {
    // Jorja: "We also require to add sold to & ship to for all type of request."
    const template = store.getPublishedTemplate('IN', 'NVF');
    for (const purpose of store.listPurposes('IN')) {
      const keys = visibleHeaderFields(
        template, purposeRequirements(template, purpose.purpose)
      ).map((f) => f.key);
      assert.ok(keys.includes('sold_to_customer'), `${purpose.purpose} should ask for sold-to`);
      assert.ok(keys.includes('ship_to_customer'), `${purpose.purpose} should ask for ship-to`);
    }
  });

  test('a draft without one cannot be submitted', () => {
    const { validation } = draftWith({ header: { sold_to_customer: '', sold_to_name: '' } });
    assert.equal(validation.can_submit, false);
    assert.equal(validation.fields.sold_to_customer?.state, 'error');
  });

  test('a field filled in by choosing the customer is not an error until then', () => {
    // `gatedBy`: sold-to name comes from the account, so asking for it before an account has
    // been picked is asking a question that has no answer yet.
    const draft = createDraft(store, JAIRAJ, ROLES, { purpose: 'Samples' });
    const validation = validateRequest(store, draft);
    assert.equal(validation.fields.sold_to_name?.state, 'pending');
    assert.equal(validation.fields.sold_to_name?.gatedBy, 'sold_to_customer');
  });

  test('an empty required field is reported, and reported as required', () => {
    /*
      The contract the form relies on to stay quiet on first load.

      The server answers one question — is this required and empty — and it answers the same
      way whether the person has been in the field or not, because the checklist and
      `can_submit` both need it from the start. What the *form* does with that answer is a
      separate decision: an untouched field stays quiet, because a form that greets somebody
      with red teaches them that red means nothing. The screenshot that prompted this had the
      whole sold-to and ship-to block in red before a character was typed.

      So both halves have to hold: the state says `error`, the reason says `required`, and the
      todo carries it. The form keys off exactly that pair.
    */
    const draft = createDraft(store, JAIRAJ, ROLES, { purpose: 'Samples' });
    const validation = validateRequest(store, draft);

    for (const key of ['sold_to_customer', 'ship_to_customer']) {
      assert.equal(validation.fields[key].state, 'error', key);
      assert.equal(validation.fields[key].messageKey, 'validation.required', key);
      assert.ok(validation.todo.some((item) => item.field === key), `${key} is on the checklist`);
    }
    assert.equal(validation.can_submit, false);
  });

  test('a mistake about something typed is not the same as an unanswered question', () => {
    // Length and date errors are about a value that exists, so they are shown immediately —
    // the form only holds back `validation.required`, and this is what makes that safe.
    // On a field a person types. The address block is the master's and has no length to get
    // wrong, so the contact is the one to trip.
    const { validation } = draftWith({ header: { contact_person: 'x'.repeat(200) } });
    assert.equal(validation.fields.contact_person.state, 'error');
    assert.equal(validation.fields.contact_person.messageKey, 'validation.tooLong');
    assert.notEqual(validation.fields.contact_person.messageKey, 'validation.required');
  });

  test('the two are separate accounts, not one field twice', () => {
    const customers = shippableCustomers(store, 2);
    const { request } = draftWith({
      header: {
        sold_to_customer: customers[0].customer_code,
        sold_to_name: customers[0].name,
        case_number: 'N/A',
        ship_to_customer: customers[1].customer_code,
        ship_to_name: customers[1].name,
      },
    });
    assert.notEqual(request.header.sold_to_customer, request.header.ship_to_customer);
  });
});

// ---------------------------------------------------------------------------

describe('lot and batch numbers', () => {
  /*
    Free text, everywhere, always.

    The master used to carry lots and the form used to make you pick one of them. Jorja,
    25 Aug: "lot number will be different every time, it cannot be updated in master data
    because it's something related to the inventory which we are getting from DC." Gogan: the
    inventory is replenished every fifteen days. So the list could only ever be stale, and a
    stale list does not fail politely — it refuses the correct answer.

    What these tests protect is that nothing came back: no picker, no master lookup, no
    special meaning for "N/A", and above all no number parsing.
  */

  test('the column is offered on every purpose', () => {
    // Jorja: "Batch/Lot no should available for all type of request."
    const template = store.getPublishedTemplate('IN', 'NVF');
    for (const purpose of store.listPurposes('IN')) {
      const keys = visibleLineColumns(template, purpose).map((c) => c.key);
      assert.ok(keys.includes('lot_number'), `${purpose.purpose} should offer a lot number`);
    }
  });

  test('the product master carries no lots to pick from', () => {
    // The premise, checked directly. If a lot column ever creeps back into the product
    // extract the picker would have something to offer again, and the rest follows.
    for (const product of store.products.values()) {
      assert.ok(!('lots' in product), `${product.product_code} should carry no lots`);
    }
  });

  test('any lot is accepted, and nothing is required', () => {
    const product = anyProduct();
    const { request, validation } = draftWith({
      lines: [{
        product_code: product.product_code,
        description: product.description,
        qty: 1,
        unit_price_inr: product.list_price_inr,
        line_attrs: { lot_number: 'LOT-NOBODY-HAS-HEARD-OF' },
      }],
    });
    assert.equal(validation.can_submit, true, JSON.stringify(validation.todo));
    assert.equal(request.lines[0].line_attrs.lot_number, 'LOT-NOBODY-HAS-HEARD-OF');
  });

  test('leaving it blank does not block a submit', () => {
    const product = anyProduct();
    const { validation } = draftWith({
      lines: [{
        product_code: product.product_code,
        description: product.description,
        qty: 1,
        unit_price_inr: product.list_price_inr,
        line_attrs: {},
      }],
    });
    assert.equal(validation.can_submit, true, JSON.stringify(validation.todo));
  });

  test('N/A is stored as written, not as a blank', () => {
    // Jorja: "also allow us to mention NA if not available." It carries no special meaning
    // any more — but CS reading the request still needs to tell "they said no lot" from
    // "nobody filled this in", so it has to survive the round trip verbatim.
    const product = anyProduct();
    const { request } = draftWith({
      lines: [{
        product_code: product.product_code,
        description: product.description,
        qty: 1,
        unit_price_inr: product.list_price_inr,
        line_attrs: { lot_number: 'N/A' },
      }],
    });
    assert.equal(request.lines[0].line_attrs.lot_number, 'N/A');
  });

  test('leading zeros survive, because a lot is text', () => {
    /*
      Nikita tested this live on 25 Aug: "6D, D for Delhi, 1750", prefixed with zeros, pasted
      out of SAP. A lot that goes anywhere near a number parser comes back as 61750 and CS
      ships against the wrong stock. This is the whole reason the field is typed as text.
    */
    const product = anyProduct();
    const { request } = draftWith({
      lines: [{
        product_code: product.product_code,
        description: product.description,
        qty: 1,
        unit_price_inr: product.list_price_inr,
        line_attrs: { lot_number: '006D1750' },
      }],
    });
    assert.equal(request.lines[0].line_attrs.lot_number, '006D1750');

    // And again after a reload, which is where a numeric column would betray itself.
    const reloaded = store.getRequest(request.id);
    assert.equal(reloaded.lines[0].line_attrs.lot_number, '006D1750');
  });

  test('NIB asks for one, and for the two dates with it', () => {
    /*
      Reversed on 8 Sep, in the room, by the people who receive these kits.

      It was removed on 4 Sep as clutter — no purpose asked for anything per item. Gogan and
      Nikita then explained what the clutter was for: a kit sent to NIB for batch release is
      identified by its lot and its expiry, and without them the desk cannot tell one carton
      from another. So all three come back, mandatory, and on this purpose alone.
    */
    const product = anyProduct();
    const { validation } = draftWith({
      purpose: 'Registration Evaluation',
      lines: [{
        product_code: product.product_code,
        description: product.description,
        qty: 1,
        unit_price_inr: product.list_price_inr,
        line_attrs: {},
      }],
    });

    for (const key of ['lot_number', 'mfg_date', 'expiry']) {
      assert.equal(validation.lines[0].fields[key]?.state, 'error', `NIB should ask for ${key}`);
      assert.ok(validation.todo.some((item) => item.field === key), `and say so in the checklist`);
    }
    assert.equal(validation.can_submit, false);
  });

  test('and no other purpose does', () => {
    // The complaint on 4 Sep was that these columns were on every item of every purpose.
    const product = anyProduct();
    const { validation } = draftWith({
      purpose: 'Samples',
      lines: [{
        product_code: product.product_code,
        description: product.description,
        qty: 1,
        unit_price_inr: product.list_price_inr,
        line_attrs: {},
      }],
    });
    for (const key of ['lot_number', 'mfg_date', 'expiry']) {
      assert.notEqual(validation.lines[0].fields[key]?.state, 'error');
    }
  });
});

// ---------------------------------------------------------------------------

describe('NIB asks for what NIB uses', () => {
  test('the fields it names, and not the ones it never wanted', () => {
    /*
      Jorja's ask on 20 Aug was "enable all the fields once selected for NIB", and it was
      built as a switch that opened every field at once. On 8 Sep the cost of that showed:
      Nikita objected to a case number on a sample and Gogan could not read "NIB testing
      code", both of which NIB was carrying only because the switch had no finer setting.
      It now names what it uses — and a purpose-scoped field it does not name is off the form.
    */
    const template = store.getPublishedTemplate('IN', 'NVF');
    const nib = purposeRequirements(template, 'Registration Evaluation');
    const keys = visibleHeaderFields(template, nib).map((f) => f.key);

    assert.ok(keys.includes('nib_testing_code'), 'what NIB is testing');
    assert.ok(keys.includes('nib_awb_number'), 'the airway bill the kit landed under');
    assert.ok(keys.includes('nib_inbound_invoice_number'), 'and the invoice with it');
    assert.ok(keys.includes('foc_justification'), 'the reason, which every purpose asks');

    for (const field of ['case_number', 'rr_contract_number', ...INVOICE_FIELDS]) {
      assert.ok(!keys.includes(field), `NIB should not carry ${field} at all`);
    }
    assert.ok(!template.schema.header_fields.some((f) => 'reveal_all_fields' in (nib || {})),
      'the switch that opened everything is gone');
  });

  test('the two logistics numbers are offered and never demanded', () => {
    // Gogan wanted somewhere to record them, not a gate. Both arrive after the request is
    // raised, so requiring either would block the request that produces them.
    const template = store.getPublishedTemplate('IN', 'NVF');
    const nib = purposeRequirements(template, 'Registration Evaluation');

    assert.deepEqual(nib.optional_fields, ['nib_awb_number', 'nib_inbound_invoice_number']);
    for (const field of nib.optional_fields) {
      assert.ok(!nib.required_fields.includes(field), `${field} must stay optional`);
    }

    const draft = createDraft(store, JAIRAJ, ROLES, { purpose: 'Registration Evaluation' });
    const validation = validateRequest(store, draft);
    for (const field of nib.optional_fields) {
      assert.notEqual(validation.fields[field]?.state, 'error');
      assert.ok(!validation.todo.some((item) => item.field === field));
    }
  });

  test('revealing is not requiring', () => {
    // The whole point of the distinction: a field that appears is a field somebody may fill,
    // not one they must. Making them all mandatory would block a submit on information
    // nobody agreed was needed.
    const nib = store.getPurpose('IN', 'Registration Evaluation');
    const draft = createDraft(store, JAIRAJ, ROLES, { purpose: 'Registration Evaluation' });
    const validation = validateRequest(store, draft);

    const demanded = validation.todo
      .filter((i) => i.severity === 'blocking' && i.field)
      .map((i) => i.field);
    const alwaysRequired = store.getPublishedTemplate('IN', 'NVF').schema.header_fields
      .filter((f) => f.required)
      .map((f) => f.key);

    for (const field of demanded) {
      assert.ok(
        nib.required_fields.includes(field) || alwaysRequired.includes(field),
        `${field} is demanded on NIB but nobody asked for it`
      );
    }
  });
});

// ---------------------------------------------------------------------------

describe('the invoice fields', () => {
  /*
    Three fields, one question, five purposes.

    In August the case number was asked everywhere. Nikita's reason held — a replacement
    cannot be punched without the SFDC case it answers — but on 3 Sep the scope became
    precise: it is the purposes that replace something already shipped that need it, and
    asking Marketing for the invoice a poster replaces taught people to type N/A without
    reading, which is the opposite of what the field is for.

    N/A is still an answer where the question is real. Gogan's objection to a mandatory field
    was that people would type it; the reply is that a required field somebody can answer
    "not applicable" still asks the question at the moment they know it.
  */
  const INVOICE_PURPOSES = [
    'ICCR with credit', 'Local Warranty', 'Logistics related replacement',
    'Reagent rental kits', 'Reagent rental placement',
  ];

  const requirementsFor = (purpose) =>
    purposeRequirements(store.getPublishedTemplate('IN', 'NVF'), purpose);

  test('the five purposes that answer an invoice ask for all three', () => {
    const template = store.getPublishedTemplate('IN', 'NVF');
    for (const purpose of INVOICE_PURPOSES) {
      const keys = visibleHeaderFields(template, requirementsFor(purpose)).map((f) => f.key);
      for (const field of INVOICE_FIELDS) {
        assert.ok(keys.includes(field), `${purpose} should ask for ${field}`);
      }
    }
  });

  test('the other five ask for none of them', () => {
    const template = store.getPublishedTemplate('IN', 'NVF');
    for (const { purpose } of store.listPurposes('IN')) {
      if (INVOICE_PURPOSES.includes(purpose)) continue;
      const requirements = requirementsFor(purpose);
      const keys = visibleHeaderFields(template, requirements).map((f) => f.key);
      for (const field of INVOICE_FIELDS) {
        assert.ok(!keys.includes(field), `${purpose} should not ask for ${field}`);
      }
    }
  });

  test('an empty case number blocks a submit where it is asked', () => {
    for (const purpose of INVOICE_PURPOSES) {
      const { validation } = draftWith({ purpose, header: { case_number: '' } });
      assert.equal(validation.fields.case_number.state, 'error', purpose);
      assert.equal(validation.fields.case_number.messageKey, 'validation.required', purpose);
      assert.equal(validation.can_submit, false, purpose);
    }
  });

  test('N/A answers it', () => {
    for (const purpose of INVOICE_PURPOSES) {
      const { request, validation } = draftWith({
        purpose,
        header: { case_number: 'N/A', original_invoice_number: 'N/A' },
      });
      assert.equal(validation.fields.case_number.state, 'ok', purpose);
      assert.equal(validation.fields.case_number.notApplicable, true, purpose);
      assert.equal(request.header.case_number, 'N/A');
    }
  });

  test('an invoice number of N/A waives the date', () => {
    // There is no date for an invoice that does not exist. Demanding one teaches people to
    // invent one, and an invented date is worse than a blank.
    const { validation } = draftWith({
      purpose: 'Local Warranty',
      header: { case_number: 'N/A', original_invoice_number: 'N/A', original_invoice_date: '' },
    });
    assert.notEqual(validation.fields.original_invoice_date.state, 'error');

    const withNumber = draftWith({
      purpose: 'Local Warranty',
      header: { case_number: 'N/A', original_invoice_number: 'INV-1', original_invoice_date: '' },
    });
    assert.equal(withNumber.validation.fields.original_invoice_date.state, 'error');
  });

  test('a real case number is kept as typed', () => {
    const { request } = draftWith({ purpose: 'Local Warranty', header: { case_number: '00123456' } });
    assert.equal(request.header.case_number, '00123456');
  });
});

// ---------------------------------------------------------------------------

describe('the reason, on every request', () => {
  /*
    It replaced Remarks outright. Two free-text boxes meant the reason went into whichever
    the requester met first and approvers read whichever they looked at first — and every
    approver in the room said this is the field they read before anything else.
  */
  test('every purpose asks for it and none of them let it be blank', () => {
    for (const { purpose } of store.listPurposes('IN')) {
      const { validation } = draftWith({ purpose, header: { foc_justification: '' } });
      assert.equal(validation.fields.foc_justification.state, 'error', purpose);
      assert.equal(validation.can_submit, false, purpose);
    }
  });

  test('Remarks is gone from the form entirely', () => {
    const template = store.getPublishedTemplate('IN', 'NVF');
    const keys = (template.schema.header_fields || []).map((f) => f.key);
    assert.ok(!keys.includes('remarks'));
    assert.ok(!keys.includes('iccr_number'), 'the ICCR number folded into the case number');
  });
});

// ---------------------------------------------------------------------------

describe('nothing is pre-answered', () => {
  /*
    Registration Evaluation used to arrive with "NIB evaluation" already typed into the
    reason, on Gogan's suggestion of 25 Aug. Shashank took it out on 4 Sep: the reason is the
    field the approvers read first, and a pre-filled one is a field nobody reads. The
    mechanism (`field_defaults`) stays in the template for a purpose that earns it; no purpose
    uses it today, and this pins that.
  */
  test('no purpose fills in the reason for you', () => {
    for (const { purpose } of store.listPurposes('IN')) {
      const draft = createDraft(store, JAIRAJ, ROLES, { purpose });
      assert.equal(draft.header.foc_justification ?? '', '', `${purpose} pre-fills the reason`);
      assert.equal(draft.provenance.foc_justification, undefined);
    }
  });

  test('the template carries no defaults for any purpose', () => {
    const template = store.getPublishedTemplate('IN', 'NVF');
    for (const [purpose, requirements] of Object.entries(template.schema.purpose_requirements)) {
      assert.deepEqual(requirements.field_defaults, {}, `${purpose} carries a default`);
    }
  });
});
