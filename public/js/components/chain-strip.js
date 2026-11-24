/**
 * The approval path, in one line.
 *
 * It used to be a card in a column of its own to the right of the form, beside the
 * checklist. Two things were wrong with that. The column pushed the form into a third of the
 * screen, and the question this answers — who will sign this, and does that change as I
 * type — is one the requester asks constantly, so it belongs directly under the purpose,
 * full width, repainting as the value moves. The full chain with its skipped-level reasons
 * is still on the review page.
 */

import { h } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import { stepStatus } from '/shared/status-map.js';
import { chip } from './chip.js';
import { reasonFor } from './chain.js';

/** "Gogan Boylan or Hritik Bowman" — everyone the step is offered to, on one line. */
function namesOf(step) {
  const candidates = step.candidates?.length ? step.candidates : [];
  if (candidates.length > 1) {
    const [first, ...rest] = candidates.map((c) => c.name);
    return t('chain.orOneOf', { first, rest: rest.join(', ') });
  }
  return step.assignee_name || t('chain.unresolved');
}

/**
 * @param {object|null} chain  validation.chain from the server
 * @param {object} [options] loading — true while the first answer is on its way
 */
export function chainStrip(chain, { loading = false } = {}) {
  const steps = (chain?.steps || []).filter((s) => s.status !== 'SKIPPED');
  const skipped = chain?.skipped_levels || [];

  return h('section', {
    class: 'chain-strip',
    dataset: { anchor: 'chain' },
    'aria-label': t('chain.previewTitle'),
    'aria-busy': loading ? 'true' : null,
  },
  h('span', { class: 'chain-strip__title' }, t('chain.previewTitle')),

  steps.length
    ? h('ol', { class: 'chain-strip__steps' },
      ...steps.map((step, index) => {
        const meta = stepStatus(step.status);
        return h('li', { class: 'chain-strip__step' },
          index > 0 && h('span', { class: 'chain-strip__arrow', 'aria-hidden': 'true' }, '→'),
          h('span', {
            class: ['chain-strip__glyph', `chain__glyph--${meta.tone}`],
            'aria-hidden': 'true',
          }, meta.glyph),
          h('span', { class: 'chain-strip__who' },
            h('strong', {}, namesOf(step)),
            h('span', { class: 'chain-strip__level' }, step.title)));
      }))
    : h('span', { class: 'dim small' }, t('chain.previewEmpty')),

  chain?.band && chip(
    { glyph: '⌗', tone: 'info', label: chain.band.label || chain.band.band },
    { size: 'sm', title: chain.basis || undefined }
  ),

  // Levels the sheet declares that this request does not use. The reasons are in the title:
  // "why is there no director on this one" stays answerable without a card for it.
  skipped.length
    ? h('span', {
      class: 'dim small chain-strip__skipped',
      title: skipped.map((level) => `${level.title}: ${reasonFor(level)}`).join('\n'),
    }, tn('chain.stripSkipped', skipped.length))
    : null);
}
