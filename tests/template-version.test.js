/**
 * Whether the form an environment serves is the form its code describes.
 *
 * The published template lives in the database and `bootstrap()` hydrates from /seed only
 * when that database is empty. So deploying code does not replace the form, and on 8 Sep UAT
 * demonstrated the cost: the new build was serving the 25 August schema, and half of a review
 * with the business went on field rules that had been changed a week earlier and never
 * arrived — a case number NIB no longer wanted, a justification meant to be mandatory
 * everywhere that was mandatory nowhere.
 *
 * Nothing had gone wrong that anybody could see. These tests are about being able to see it.
 */

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { buildTestRepo } from '../server/repos/index.js';
import {
  templateFingerprint, currentFingerprint, buildNvfTemplate, unknownTemplateFields,
  visibleHeaderFields,
} from '../server/core/templates.js';
import { publishNewTemplateVersion } from '../server/routes/admin.js';
import { t, has } from '../shared/copy.js';

let store;

before(async () => { store = await buildTestRepo({ withDemoRequests: false }); });
beforeEach(async () => { store = await buildTestRepo({ withDemoRequests: false }); });

describe('the fingerprint of a form', () => {
  test('a freshly seeded environment matches the code it was seeded by', () => {
    const published = store.getPublishedTemplate('IN', 'NVF');
    assert.ok(published, 'the seed publishes a template');
    assert.equal(templateFingerprint(published.schema), currentFingerprint());
  });

  test('it changes when a field changes, and not when the form is merely republished', () => {
    const published = store.getPublishedTemplate('IN', 'NVF');
    const before_ = templateFingerprint(published.schema);

    // Republishing changes the version and the timestamp and nothing about the shape. A
    // fingerprint that moved here would cry stale after every ordinary purpose edit.
    publishNewTemplateVersion(store, 'IN');
    const again = store.getPublishedTemplate('IN', 'NVF');
    assert.ok(again.version > published.version, 'the version moved');
    assert.equal(templateFingerprint(again.schema), before_, 'the shape did not');

    // A field that stops being required is exactly the drift that went unnoticed.
    const altered = structuredClone(again.schema);
    altered.header_fields.find((f) => f.key === 'foc_justification').required = false;
    assert.notEqual(templateFingerprint(altered), before_);
  });

  test('it notices a field appearing, disappearing, or changing section', () => {
    const schema = structuredClone(store.getPublishedTemplate('IN', 'NVF').schema);
    const base = templateFingerprint(schema);

    const removed = structuredClone(schema);
    removed.header_fields = removed.header_fields.filter((f) => f.key !== 'nib_awb_number');
    assert.notEqual(templateFingerprint(removed), base, 'a field removed');

    const moved = structuredClone(schema);
    moved.header_fields.find((f) => f.key === 'city').section = 'sold_to';
    assert.notEqual(templateFingerprint(moved), base, 'a field moved section');

    const grid = structuredClone(schema);
    grid.line_columns = grid.line_columns.filter((c) => c.key !== 'expiry');
    assert.notEqual(templateFingerprint(grid), base, 'a per-item column removed');
  });

  test('the 25 August form on UAT would have been caught', () => {
    /*
      The shape of the actual incident, built rather than fetched: a template published
      before the September rework, carrying the two fields that were deleted and a case
      number required on every purpose. This is what the environment was serving while the
      code said otherwise.
    */
    const stale = buildNvfTemplate({
      region: 'IN', version: 1, purposes: store.listPurposes('IN'), approvalBasis: 'LIST_PRICE',
    });
    stale.schema.header_fields = [
      ...stale.schema.header_fields.filter((f) => !f.key.startsWith('nib_')),
      { key: 'iccr_number', section: 'purpose', type: 'text', showWhen: 'purpose' },
      { key: 'remarks', section: 'notes', type: 'textarea' },
    ];
    stale.schema.header_fields.find((f) => f.key === 'case_number').required = true;

    assert.notEqual(templateFingerprint(stale.schema), currentFingerprint());
  });
});

describe('republishing the form', () => {
  test('it rebuilds from the code, so the fingerprint matches again', () => {
    // Standing in for the environment: a template whose shape has drifted from the code.
    const drifted = structuredClone(store.getPublishedTemplate('IN', 'NVF'));
    drifted.schema.header_fields = drifted.schema.header_fields
      .filter((f) => f.key !== 'nib_inbound_invoice_number');
    store.upsertTemplate(drifted);
    assert.notEqual(
      templateFingerprint(store.getPublishedTemplate('IN', 'NVF').schema),
      currentFingerprint(),
      'the environment is serving something else'
    );

    publishNewTemplateVersion(store, 'IN');

    assert.equal(
      templateFingerprint(store.getPublishedTemplate('IN', 'NVF').schema),
      currentFingerprint()
    );
  });

  test('and it carries the purposes as they are configured now', () => {
    // The reason this is a button and not something done at boot: the purposes are database
    // rows too, so a rebuild reflects whatever they currently say. Pressing it with a stale
    // purposes row would publish a different wrong answer, which is a person's call to make.
    const purposes = store.listPurposes('IN').map((p) => (
      p.purpose === 'Marketing' ? { ...p, requires_invoice: true } : p
    ));
    store.setPurposes('IN', purposes);

    publishNewTemplateVersion(store, 'IN');

    const requirements = store.getPublishedTemplate('IN', 'NVF')
      .schema.purpose_requirements.Marketing;
    assert.equal(requirements.requires_invoice, true);
    assert.ok(requirements.required_fields.includes('case_number'),
      'the invoice switch is expanded at publish, so the rebuild has to carry it');
  });
});

// ---------------------------------------------------------------------------

describe('a form older than the code that renders it', () => {
  /*
    The 8 Sep screenshot, as a test.

    UAT was running the current build against the 25 August template, and the result was not
    merely "older field rules" — which is how it was described, and an understatement. A
    requester was looking at a required case number on a purpose that had not asked for one in
    a week, a Reason box pre-filled from a purpose default that had been deleted, and a field
    labelled FIELDS.REMARKS whose placeholder read "fields.remarksHint", because the copy had
    been deleted along with the field while the published template kept both.

    None of that was catchable by the suite: every test built its template from the code, so
    the code and the form always agreed. This is the case where they do not.
  */
  const staleSchema = () => ({
    sections: [
      { id: 'requester' }, { id: 'sold_to' }, { id: 'ship_to' }, { id: 'purpose' }, { id: 'notes' },
    ],
    line_columns: [],
    header_fields: [
      { key: 'requester_email', section: 'requester', labelKey: 'fields.requesterEmail', type: 'user' },
      // Required on every purpose, which is what put a case number on the NIB form.
      {
        key: 'case_number', section: 'purpose', labelKey: 'fields.caseNumber',
        helpKey: 'fields.caseNumberHint', type: 'text', required: true,
      },
      // Both deleted from the code on 3 Sep, both still described here — with copy keys that
      // went with them.
      { key: 'iccr_number', section: 'purpose', labelKey: 'fields.iccrNumber', type: 'text' },
      {
        key: 'remarks', section: 'notes', labelKey: 'fields.remarks',
        helpKey: 'fields.remarksHint', type: 'textarea',
      },
    ],
    purpose_requirements: {
      'Registration Evaluation': {
        required_fields: ['nib_testing_code', 'foc_justification'],
        line_fields: ['lot_number', 'mfg_date', 'expiry'],
        field_defaults: { foc_justification: 'NIB evaluation' },
        reveal_all_fields: true,
      },
    },
  });

  test('the fields this build cannot process are named', () => {
    assert.deepEqual(unknownTemplateFields(staleSchema()), ['iccr_number', 'remarks']);
  });

  test('and a form built from the code names none', () => {
    const current = buildNvfTemplate({
      region: 'IN', version: 1, purposes: store.listPurposes('IN'), approvalBasis: 'LIST_PRICE',
    });
    assert.deepEqual(unknownTemplateFields(current.schema), []);
  });

  test('nothing it describes renders as a raw copy key', () => {
    /*
      The actual complaint. A field the code has deleted keeps its labelKey in the published
      template, the key no longer resolves, and the label used to be rendered as itself —
      "FIELDS.REMARKS" on a form a business user was filling in.
    */
    for (const field of staleSchema().header_fields) {
      for (const key of [field.labelKey, field.helpKey].filter(Boolean)) {
        assert.ok(!/^[a-z]+\.[a-zA-Z]/.test(t(key)),
          `${key} renders as an identifier: ${t(key)}`);
      }
    }
    assert.equal(t('fields.remarks'), 'Remarks');
    assert.equal(has('fields.remarks'), false, 'and it is still knowably missing');
  });

  test('a hint whose copy has gone is no hint, not a humanised one', () => {
    // "Remarks hint" is not help. The field renderer asks `has` before showing one.
    assert.equal(has('fields.remarksHint'), false);
    assert.equal(has('fields.caseNumberHint'), true);
  });

  test('every field the current form describes has copy for its label and its hint', () => {
    // The forward half: a field shipped without copy would show a humanised guess, which is
    // survivable and still wrong. Cheap to keep honest.
    const current = buildNvfTemplate({
      region: 'IN', version: 1, purposes: store.listPurposes('IN'), approvalBasis: 'LIST_PRICE',
    });
    const missing = [];
    for (const field of current.schema.header_fields) {
      for (const key of [field.labelKey, field.helpKey].filter(Boolean)) {
        if (!has(key)) missing.push(`${field.key} → ${key}`);
      }
    }
    for (const column of current.schema.line_columns) {
      if (column.labelKey && !has(column.labelKey)) missing.push(`${column.key} → ${column.labelKey}`);
    }
    assert.deepEqual(missing, []);
  });

  test('a stale form still shows its own fields, because a pinned request must read as approved', () => {
    // Filtering happens in the editor, not here: a request submitted against this template was
    // approved with these fields on it, and the review card has to keep showing them.
    const schema = staleSchema();
    const visible = visibleHeaderFields({ schema }, schema.purpose_requirements['Registration Evaluation']);
    assert.ok(visible.some((f) => f.key === 'remarks'), 'read-only views keep every pinned field');
  });
});
