/**
 * The steps a phone walks a request through (public/js/request-steps.js).
 *
 * On a phone the form shows one section at a time, and what is left to do is counted on the
 * step it belongs to. Both only work if every section of the form has a step and every
 * problem the server can report lands on one. A problem that lands nowhere is a count in the
 * bottom bar that no step owns — "2 things left, but where?" — which is exactly what the
 * phone layout exists to end.
 */

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';

import { buildTestRepo, setRepo } from '../server/repos/index.js';
import { resetProviders } from '../server/providers/index.js';
import { createDraft, previewDraft } from '../server/core/requests.js';
import { purposeRequirements } from '../server/core/templates.js';
import { has } from '../shared/copy.js';
import {
  STEP_LOOK, stepsFromSections, requestSteps, stepForAnchor, issuesByStep,
} from '../public/js/request-steps.js';
import { isTextEntry } from '../public/js/phone.js';

const SECTIONS = [
  { id: 'requester', fields: [{ key: 'requester_email' }, { key: 'function' }] },
  { id: 'sold_to', fields: [{ key: 'sold_to_customer' }, { key: 'sold_to_name' }] },
  { id: 'ship_to', fields: [{ key: 'ship_to_customer' }, { key: 'city' }] },
  { id: 'purpose', fields: [{ key: 'foc_justification' }] },
];

describe('the steps', () => {
  test('are the form\'s sections in its own order, then the items, then review', () => {
    assert.deepEqual(stepsFromSections(SECTIONS).map((step) => step.id),
      ['requester', 'sold_to', 'ship_to', 'purpose', 'items', 'review']);
  });

  test('a request that came back starts with what was changed', () => {
    const steps = stepsFromSections(SECTIONS, { returned: true });
    assert.equal(steps[0].id, 'changes');
    assert.equal(steps.length, 7);
  });

  test('every step has an icon, and a label that copy.js has', () => {
    for (const [id, look] of Object.entries(STEP_LOOK)) {
      assert.ok(look.icon, `${id} has no icon`);
      assert.ok(has(look.labelKey), `${id}: ${look.labelKey} is not in copy.js`);
    }
  });
});

describe('where a problem belongs', () => {
  const steps = stepsFromSections(SECTIONS, { returned: true });

  test('a field goes to its section', () => {
    assert.equal(stepForAnchor(steps, 'field:city'), 'ship_to');
    assert.equal(stepForAnchor(steps, 'field:sold_to_customer'), 'sold_to');
    assert.equal(stepForAnchor(steps, 'field:foc_justification'), 'purpose');
  });

  test('items, and anything about one item, go to Items', () => {
    assert.equal(stepForAnchor(steps, 'lines'), 'items');
    assert.equal(stepForAnchor(steps, 'line:2:qty'), 'items');
    assert.equal(stepForAnchor(steps, 'chain'), 'items');
  });

  test('attachments go wherever the panel is', () => {
    assert.equal(stepForAnchor(steps, 'attachments', { attachmentsStep: 'purpose' }), 'purpose');
  });

  test('the change note goes to Changes — and nowhere on a request that has no such step', () => {
    assert.equal(stepForAnchor(steps, 'field:change_note'), 'changes');
    assert.equal(stepForAnchor(stepsFromSections(SECTIONS), 'field:change_note'), null);
  });

  test('the purpose itself is on no step — a phone marks the purpose pill instead', () => {
    // A purpose outside the request's division, or one no longer configured, is blocking,
    // and it has nowhere on the strip to go. new-request.js puts it on the pill beside the
    // heading and opens the purpose list when the bar's "left" is tapped; that relies on
    // this staying null rather than quietly landing on some other step.
    assert.equal(stepForAnchor(steps, 'field:purpose'), null);
  });

  test('an anchor that names nothing on the form goes nowhere', () => {
    assert.equal(stepForAnchor(steps, 'field:not_a_field'), null);
    assert.equal(stepForAnchor(steps, ''), null);
  });

  test('blocking items are counted on their step, and warnings are not counted', () => {
    const counts = issuesByStep(steps, {
      todo: [
        { anchor: 'field:city' },
        { anchor: 'field:city', severity: 'warning' },
        { anchor: 'line:0:qty' },
        { anchor: 'lines' },
      ],
    });
    assert.equal(counts.ship_to, 1);
    assert.equal(counts.items, 2);
    assert.equal(counts.requester, 0);
  });
});

describe('against the form that is published', () => {
  const JAIRAJ = { email: 'jairaj_ware@example.com', display_name: 'Jairaj Ware' };
  const ROLES = ['REQUESTER'];
  let store;
  let template;

  before(async () => {
    store = await buildTestRepo({ withDemoRequests: false });
    setRepo(store);
    resetProviders();
    template = store.getPublishedTemplate('IN', 'NVF');
  });

  test('every section of the template has a step to show it in', () => {
    for (const section of template.schema.sections) {
      assert.ok(STEP_LOOK[section.id], `section "${section.id}" has no step on a phone`);
    }
  });

  test('everything an empty draft is missing lands on a step, for every purpose', () => {
    for (const { purpose } of store.listPurposes('IN')) {
      const draft = createDraft(store, JAIRAJ, ROLES, { purpose });
      const { validation } = previewDraft(store, JAIRAJ, ROLES, draft.id, {});
      const steps = requestSteps({ template, requirements: purposeRequirements(template, purpose) });
      const attachmentsStep = steps.some((step) => step.id === 'purpose') ? 'purpose' : null;
      const blocking = (validation.todo || []).filter((item) => item.severity !== 'warning');
      assert.ok(blocking.length > 0, `${purpose}: an empty draft should have something left`);
      for (const item of blocking) {
        assert.ok(stepForAnchor(steps, item.anchor, { attachmentsStep }),
          `${purpose}: "${item.anchor}" belongs to no step`);
      }
    }
  });
});

describe('what counts as typing (phone.js)', () => {
  test('a text box, a text area and a picker bring up the keyboard or its stand-in', () => {
    assert.equal(isTextEntry({ tagName: 'INPUT', type: 'text', getAttribute: () => null }), true);
    assert.equal(isTextEntry({ tagName: 'INPUT', type: 'tel', getAttribute: () => null }), true);
    assert.equal(isTextEntry({ tagName: 'TEXTAREA' }), true);
    assert.equal(isTextEntry({ tagName: 'SELECT' }), true);
  });

  test('a read-only box, a button, a checkbox and a picker trigger do not', () => {
    assert.equal(isTextEntry({ tagName: 'INPUT', type: 'text', readOnly: true, getAttribute: () => null }), false);
    assert.equal(isTextEntry({ tagName: 'INPUT', type: 'checkbox', getAttribute: () => null }), false);
    assert.equal(isTextEntry({ tagName: 'INPUT', type: 'text', getAttribute: () => 'none' }), false);
    assert.equal(isTextEntry({ tagName: 'BUTTON' }), false);
    assert.equal(isTextEntry({ tagName: 'BODY' }), false);
    assert.equal(isTextEntry(null), false);
  });
});
