/**
 * The customer fields are SAP's.
 *
 * Settled on 23 Sep with Bhavini Keehan, Jorja and Gogan: the ship-to on a request is an SAP
 * ship-to, and CS punches the order against that record. An address typed over in this app
 * does not change the account in SAP — it makes the request and the SAP document disagree
 * under one customer number. A different address is a new ship-to in SAP, chosen afterwards.
 *
 * So these tests pin three things. The mapping from a customer record to the fields it
 * fills, which the form and the server share. The server's refusal to take those fields from
 * anywhere else — the part that matters, because a rule enforced only in the browser would
 * be walked past by the API and the email actions. And what a requester is told when the
 * SAP record itself is incomplete, because a locked box you are told to fill is a dead end.
 */

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';

import {
  CUSTOMER_FIELDS, MASTER_FILLED, isMasterFilled, nameFieldFor, addressLine, fieldsFromCustomer,
  customerDisplay, hasLetGo, fieldsToRelease, isLinked,
} from '../shared/customer-fields.js';
import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { resetProviders } from '../server/providers/index.js';
import { createDraft, patchDraft, previewDraft } from '../server/core/requests.js';
import { buildNvfTemplate } from '../server/core/templates.js';
import { shippableCustomers, incompleteCustomer } from './fixtures/customers.js';

// ---------------------------------------------------------------- the mapping

describe('what a customer record fills', () => {
  const record = {
    customer_code: '0009000028',
    name: 'PIONEER RESEARCH INSTITUTE LTD',
    address: {
      street: '116 Gandhi Marg', name2: null,
      city: 'New Delhi', state: 'DL', postal_code: '110062',
    },
  };

  test('the ship-to brings its name and the whole address block', () => {
    assert.deepEqual(fieldsFromCustomer(record, 'ship_to_customer'), {
      ship_to_name: 'PIONEER RESEARCH INSTITUTE LTD',
      address: '116 Gandhi Marg',
      city: 'New Delhi',
      state: 'DL',
      postal_code: '110062',
    });
  });

  test('the sold-to brings its name and nothing else — one address on a form, not two', () => {
    assert.deepEqual(fieldsFromCustomer(record, 'sold_to_customer'), {
      sold_to_name: 'PIONEER RESEARCH INSTITUTE LTD',
    });
  });

  test('every field is present even when the record is blank, so nothing is left behind', () => {
    const bare = fieldsFromCustomer({ name: 'X', address: {} }, 'ship_to_customer');
    assert.deepEqual(Object.keys(bare).sort(), [...CUSTOMER_FIELDS.ship_to_customer].sort());
    assert.equal(bare.city, '');
  });

  test('the address is street then second line, and the second line only once', () => {
    assert.equal(addressLine({ street: 'Plot 9', name2: 'SEZ Unit' }), 'Plot 9, SEZ Unit');
    assert.equal(addressLine({ street: 'Plot 9', name2: null }), 'Plot 9');
    assert.equal(addressLine({ street: null, name2: 'SEZ Unit' }), 'SEZ Unit');
    // Three accounts in the India master carry the same text in both lines.
    assert.equal(
      addressLine({ street: "IT'S A UNIT OF HOPE HEALTHCARE", name2: "IT'S A UNIT OF HOPE HEALTHCARE" }),
      "IT'S A UNIT OF HOPE HEALTHCARE"
    );
  });

  test('the set of fields nobody types', () => {
    assert.deepEqual([...MASTER_FILLED].sort(),
      ['address', 'city', 'postal_code', 'ship_to_name', 'sold_to_name', 'state']);
    assert.equal(isMasterFilled('city'), true);
    assert.equal(isMasterFilled('contact_person'), false, 'the delivery contact stays the rep’s');
  });

  test('matches what the template declares, field for field', () => {
    // The template says which customer a field comes from; this module says which fields the
    // server and the form fill. If they drift, a box is locked that nothing fills, or filled
    // and still typeable.
    const template = buildNvfTemplate({ region: 'IN', purposes: [] });
    for (const [customerKey, fields] of Object.entries(CUSTOMER_FIELDS)) {
      const declared = template.schema.header_fields
        .filter((f) => f.provenance === customerKey)
        .map((f) => f.key);
      assert.deepEqual(declared.sort(), [...fields].sort(), `${customerKey} disagrees with the template`);
      assert.ok(fields.includes(nameFieldFor(customerKey)));
    }
  });
});

// ------------------------------------------------------ letting a customer go

describe('whether the box still shows the customer that was chosen', () => {
  const header = { ship_to_customer: '0009000028', ship_to_name: 'PIONEER RESEARCH INSTITUTE LTD' };

  test('the display is the name and the code, which is what the picker writes', () => {
    assert.equal(customerDisplay(header, 'ship_to_customer'), 'PIONEER RESEARCH INSTITUTE LTD (0009000028)');
    assert.equal(customerDisplay({}, 'ship_to_customer'), '');
  });

  test('typing over it, or emptying it, lets it go', () => {
    assert.equal(hasLetGo(header, 'ship_to_customer', customerDisplay(header, 'ship_to_customer')), false);
    assert.equal(hasLetGo(header, 'ship_to_customer', 'SOME OTHER HOSPITAL'), true);
    assert.equal(hasLetGo(header, 'ship_to_customer', ''), true);
  });

  test('letting go takes back only what the master filled', () => {
    const provenance = { ship_to_name: 'MASTER', address: 'MASTER', city: 'MASTER', sold_to_name: 'MASTER' };
    assert.deepEqual(fieldsToRelease(header, provenance, 'ship_to_customer').sort(),
      ['address', 'city', 'ship_to_name']);
    assert.ok(!fieldsToRelease(header, provenance, 'ship_to_customer').includes('sold_to_name'),
      'letting the ship-to go leaves the sold-to alone');
  });

  test('there is nothing to let go of on an empty form', () => {
    assert.equal(isLinked({}, 'ship_to_customer'), false);
    assert.equal(isLinked(header, 'ship_to_customer'), true);
  });
});

// ------------------------------------------------------- the server decides

describe('the server takes these fields from the master, and from nowhere else', () => {
  let store;
  const JAIRAJ = { email: 'jairaj_ware@example.com', display_name: 'Jairaj Ware' };
  const ROLES = ['REQUESTER'];

  before(async () => {
    store = await buildTestRepo({ withDemoRequests: false });
    setRepo(store);
    resetProviders();
  });

  const draft = () => createDraft(store, JAIRAJ, ROLES, { purpose: 'Samples' });

  test('what the browser sends for the address is ignored', () => {
    const [customer] = shippableCustomers(store, 1);
    const { request } = patchDraft(store, JAIRAJ, ROLES, draft().id, {
      header: {
        ship_to_customer: customer.customer_code,
        ship_to_name: 'A NAME SAP HAS NEVER HEARD',
        address: 'Typed over',
        city: 'Somewhere else',
      },
    });
    const expected = fieldsFromCustomer(customer, 'ship_to_customer');
    for (const [key, value] of Object.entries(expected)) {
      assert.equal(request.header[key], value, `${key} is the master's, whatever was sent`);
      assert.equal(request.provenance[key], 'MASTER');
    }
  });

  test('so is a later save that tries to change one field', () => {
    const [customer] = shippableCustomers(store, 1);
    const { request: first } = patchDraft(store, JAIRAJ, ROLES, draft().id, {
      header: { ship_to_customer: customer.customer_code },
    });
    const { request } = patchDraft(store, JAIRAJ, ROLES, first.id, {
      header: { ...first.header, city: 'Changed by hand' },
    });
    assert.equal(request.header.city, fieldsFromCustomer(customer, 'ship_to_customer').city);
  });

  test('and a validation preview tells the same story as the save would', () => {
    const [customer] = shippableCustomers(store, 1);
    const { request } = patchDraft(store, JAIRAJ, ROLES, draft().id, {
      header: { ship_to_customer: customer.customer_code },
    });
    const { validation } = previewDraft(store, JAIRAJ, ROLES, request.id, {
      header: { ...request.header, city: '' },
    });
    // Blanked in the preview's input, refilled from the master — so it is not "missing".
    assert.equal(validation.fields.city.state, 'ok');
  });

  test('choosing a different customer replaces every field the first one filled', () => {
    const [first, second] = shippableCustomers(store, 2);
    const { request: a } = patchDraft(store, JAIRAJ, ROLES, draft().id, {
      header: { ship_to_customer: first.customer_code },
    });
    const { request: b } = patchDraft(store, JAIRAJ, ROLES, a.id, {
      header: { ...a.header, ship_to_customer: second.customer_code },
    });
    assert.deepEqual(
      Object.fromEntries(CUSTOMER_FIELDS.ship_to_customer.map((k) => [k, b.header[k]])),
      fieldsFromCustomer(second, 'ship_to_customer')
    );
  });

  test('clearing the customer clears what it filled', () => {
    const [customer] = shippableCustomers(store, 1);
    const { request: filled } = patchDraft(store, JAIRAJ, ROLES, draft().id, {
      header: { ship_to_customer: customer.customer_code },
    });
    const { request } = patchDraft(store, JAIRAJ, ROLES, filled.id, {
      header: { ...filled.header, ship_to_customer: '' },
    });
    for (const key of CUSTOMER_FIELDS.ship_to_customer) {
      assert.equal(request.header[key], '', `${key} goes with the customer`);
      assert.equal(request.provenance[key], undefined);
    }
  });

  test('what the rep adds, SAP does not hold, is kept', () => {
    const [customer] = shippableCustomers(store, 1);
    const { request } = patchDraft(store, JAIRAJ, ROLES, draft().id, {
      header: {
        ship_to_customer: customer.customer_code,
        contact_person: 'Dr Pike',
        contact_phone: '98450 00000',
      },
    });
    assert.equal(request.header.contact_person, 'Dr Pike');
    assert.equal(request.header.contact_phone, '98450 00000');
  });

  test('an account whose SAP record lacks a city is refused with the reason, not "still needed"', () => {
    const incomplete = incompleteCustomer(store);
    assert.ok(incomplete, 'the test master holds one, as the real one does');
    const { validation } = patchDraft(store, JAIRAJ, ROLES, draft().id, {
      header: { ship_to_customer: incomplete.customer_code },
    });
    assert.equal(validation.fields.city.messageKey, 'validation.masterFieldMissing');
    assert.equal(validation.fields.city.messageVars.account, incomplete.name);
    assert.equal(validation.can_submit, false);
  });

  test('a code the master does not hold is the customer’s problem, reported once', () => {
    const { validation } = patchDraft(store, JAIRAJ, ROLES, draft().id, {
      header: { ship_to_customer: '0009999999', city: 'Typed' },
    });
    assert.equal(validation.fields.ship_to_customer.messageKey, 'validation.customerNotInMaster');
    // Its city is not reported as a second, separate problem.
    assert.notEqual(validation.fields.city.state, 'error');
    assert.equal(validation.todo.filter((t) => t.field === 'city').length, 0);
  });
});
