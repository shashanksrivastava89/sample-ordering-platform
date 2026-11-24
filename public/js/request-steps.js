/**
 * The steps of a request, as data — which sections a phone walks through, and where each
 * validation answer belongs among them. components/stepper.js draws them.
 *
 * Kept free of the DOM and of absolute imports so the rules can be tested under Node
 * (tests/request-steps.test.js), the same way template-view.js is.
 */

import { fieldsBySection } from './template-view.js';

/**
 * How each step looks. Keys are the template's section ids (templates.js SECTIONS) plus the
 * three steps a request has around them. A section added to the template without a line
 * here fails its test rather than turning up on a phone unnamed.
 */
export const STEP_LOOK = {
  changes: { icon: 'returned', labelKey: 'phone.stepChanges' },
  requester: { icon: 'person', labelKey: 'phone.stepRequester' },
  sold_to: { icon: 'building', labelKey: 'phone.stepSoldTo' },
  ship_to: { icon: 'truck', labelKey: 'phone.stepShipTo' },
  purpose: { icon: 'note', labelKey: 'phone.stepPurpose' },
  items: { icon: 'box', labelKey: 'phone.stepItems' },
  review: { icon: 'review', labelKey: 'phone.stepReview' },
};

/**
 * Steps from the sections a form is showing: what came back first (when it did), then the
 * sections in the form's own order, then the items, then review.
 * @param {Array<{id: string, fields: Array<{key: string}>}>} sections
 */
export function stepsFromSections(sections, { returned = false } = {}) {
  const steps = [];
  if (returned) steps.push({ id: 'changes', fields: ['change_note'] });
  for (const section of sections) {
    steps.push({ id: section.id, fields: section.fields.map((field) => field.key) });
  }
  steps.push({ id: 'items', fields: [] });
  steps.push({ id: 'review', fields: [] });
  return steps.map((step) => ({ ...step, ...(STEP_LOOK[step.id] || STEP_LOOK.purpose) }));
}

/** Steps for a request that is not on screen as a form — the review page. */
export function requestSteps({ template, requirements, returned = false, unknown = [] }) {
  const hidden = new Set(unknown);
  const sections = fieldsBySection(template, requirements)
    .map((section) => ({ ...section, fields: section.fields.filter((f) => !hidden.has(f.key)) }))
    .filter((section) => section.fields.length > 0);
  return stepsFromSections(sections, { returned });
}

/**
 * Which step a validation anchor points into, or null.
 * @param {string} attachmentsStep the step the attachment panel sits in
 */
export function stepForAnchor(steps, anchor, { attachmentsStep = null } = {}) {
  if (!anchor) return null;
  if (anchor === 'lines' || anchor === 'chain' || anchor.startsWith('line:')) return 'items';
  if (anchor === 'attachments') return attachmentsStep;
  if (anchor === 'field:change_note') return steps.some((s) => s.id === 'changes') ? 'changes' : null;
  const key = /^field:(.+)$/.exec(anchor)?.[1];
  if (!key) return null;
  return steps.find((step) => step.fields.includes(key))?.id || null;
}

/** What is left in each step: the blocking items of a validation answer, counted by step. */
export function issuesByStep(steps, validation, options) {
  const counts = Object.fromEntries(steps.map((step) => [step.id, 0]));
  for (const item of validation?.todo || []) {
    if (item.severity === 'warning') continue;
    const id = stepForAnchor(steps, item.anchor, options);
    if (id && id in counts) counts[id] += 1;
  }
  return counts;
}
