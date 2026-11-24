/**
 * The client's view of the form and the server's have to be the same view.
 *
 * `public/js/template-view.js` says "they mirror server/core/templates.js exactly", and a
 * claim like that decays without anybody noticing: the mirror had drifted twice by the time
 * this was written. It had never learned about `reveal_all_fields`, so Registration
 * Evaluation opened the whole form on the server and showed the lean set on screen; and it
 * did not know that a standard-cost region reveals the cost columns, so the number that
 * decided the approvers was missing from the page they read.
 *
 * Neither drift could ever be caught by a server test, because the server was right both
 * times. This asserts the pair, on every purpose the region has.
 *
 * The client module is imported directly, which is why it must stay free of imports and of
 * DOM references.
 */

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildTestRepo } from '../server/repos/index.js';
import {
  visibleHeaderFields as serverHeaderFields,
  visibleLineColumns as serverLineColumns,
  purposeRequirements,
  INVOICE_FIELDS,
} from '../server/core/templates.js';
import {
  visibleHeaderFields as clientHeaderFields,
  visibleLineColumns as clientLineColumns,
  isRequired as clientIsRequired,
  isLineFieldRequired,
  isNotApplicable as clientIsNotApplicable,
} from '../public/js/template-view.js';
import { isNotApplicable } from '../shared/format.js';

let store;
let template;

before(async () => {
  store = await buildTestRepo({ withDemoRequests: false });
  template = store.getPublishedTemplate('IN', 'NVF');
});

describe('the client mirrors the server, purpose by purpose', () => {
  test('both sides show the same header fields', () => {
    for (const { purpose } of store.listPurposes('IN')) {
      const requirements = purposeRequirements(template, purpose);
      assert.deepEqual(
        clientHeaderFields(template, requirements).map((f) => f.key),
        serverHeaderFields(template, requirements).map((f) => f.key),
        `${purpose} shows a different set of header fields on the two sides`
      );
    }
  });

  test('both sides show the same line columns', () => {
    for (const { purpose } of store.listPurposes('IN')) {
      const requirements = purposeRequirements(template, purpose);
      assert.deepEqual(
        clientLineColumns(template, requirements).map((c) => c.key),
        serverLineColumns(template, requirements).map((c) => c.key),
        `${purpose} shows a different set of columns on the two sides`
      );
    }
  });

  test('both sides require the same fields', () => {
    for (const { purpose } of store.listPurposes('IN')) {
      const requirements = purposeRequirements(template, purpose);
      const fields = serverHeaderFields(template, requirements);
      const serverRequired = fields
        .filter((f) => f.required === true || requirements.required_fields.includes(f.key))
        .map((f) => f.key)
        .sort();
      const clientRequired = fields
        .filter((f) => clientIsRequired(f, requirements))
        .map((f) => f.key)
        .sort();
      assert.deepEqual(clientRequired, serverRequired, `${purpose} disagrees on what is required`);
    }
  });

  test('a standard-cost region reveals the cost columns on both sides', () => {
    // The mirror did not know this rule, so an approver on a cost-banded region read a page
    // that did not show the number their approval was based on.
    const cost = { ...template, schema: { ...template.schema, approval_basis: 'STANDARD_COST' } };
    const requirements = purposeRequirements(template, 'Samples');
    const keys = clientLineColumns(cost, requirements).map((c) => c.key);
    assert.ok(keys.includes('standard_cost_inr'));
    assert.deepEqual(keys, serverLineColumns(cost, requirements).map((c) => c.key));
  });

  test('a field a purpose offers but does not demand shows on both sides', () => {
    // The third state, added on 8 Sep so NIB could name two fields without inheriting every
    // other purpose's. A mirror that knew only "required or absent" would hide them.
    const requirements = purposeRequirements(template, 'Registration Evaluation');
    assert.deepEqual(requirements.optional_fields, ['nib_awb_number', 'nib_inbound_invoice_number']);

    for (const key of requirements.optional_fields) {
      assert.ok(clientHeaderFields(template, requirements).some((f) => f.key === key),
        `the client should show ${key}`);
      assert.ok(serverHeaderFields(template, requirements).some((f) => f.key === key),
        `and so should the server`);
    }
  });

  test('the two sides agree on which per-item fields are mandatory', () => {
    // Requiredness comes off the same list that reveals the column, so the dialog can mark
    // it. Before 8 Sep the dialog called every per-item field optional and the server
    // disagreed a moment later, which is a worse answer than either alone.
    for (const { purpose } of store.listPurposes('IN')) {
      const requirements = purposeRequirements(template, purpose);
      const marked = serverLineColumns(template, requirements)
        .filter((column) => isLineFieldRequired(column, requirements))
        .map((column) => column.key);
      assert.deepEqual(marked, requirements.line_fields,
        `${purpose}: the dialog and the rules must ask for the same per-item fields`);
    }
  });
});

describe('the invoice switch reaches both sides', () => {
  const INVOICE_PURPOSES = [
    'ICCR with credit', 'Local Warranty', 'Logistics related replacement',
    'Reagent rental kits', 'Reagent rental placement',
  ];

  test('exactly five purposes carry the invoice fields', () => {
    const carrying = store.listPurposes('IN')
      .map(({ purpose }) => purpose)
      .filter((purpose) => {
        const required = purposeRequirements(template, purpose).required_fields;
        return INVOICE_FIELDS.every((f) => required.includes(f));
      })
      .sort();
    assert.deepEqual(carrying, [...INVOICE_PURPOSES].sort());
  });

  test('the switch is expanded once, in the template', () => {
    // Readers see field names, never the switch. Five readers interpreting a boolean is a
    // boolean that means five things.
    for (const { purpose, requires_invoice: flag } of store.listPurposes('IN')) {
      const required = purposeRequirements(template, purpose).required_fields;
      for (const field of INVOICE_FIELDS) {
        assert.equal(required.includes(field), Boolean(flag),
          `${purpose}: ${field} should ${flag ? '' : 'not '}be required`);
      }
    }
  });
});

describe('the mirror can be imported at all', () => {
  test('template-view.js has no imports and touches no DOM', () => {
    // It is fetched by the browser and imported by this test. An import of shared/format.js
    // would work in the browser and break here; a `document.` reference would do the reverse.
    const source = readFileSync(new URL('../public/js/template-view.js', import.meta.url), 'utf8');
    assert.ok(!/^import\s/m.test(source), 'template-view.js must not import anything');
    assert.ok(!/\bdocument\.|\bwindow\./.test(source), 'template-view.js must not touch the DOM');
  });

  test('its copy of isNotApplicable agrees with the shared one', () => {
    for (const value of ['N/A', 'n/a', 'NA', 'na', 'N.A.', '', 'NAV', '  N/A  ', '0031']) {
      assert.equal(clientIsNotApplicable(value), isNotApplicable(value), `disagree on "${value}"`);
    }
  });
});
