/**
 * The steps of a request, as a phone shows them.
 *
 * On a desk the form is one page of sections. On a phone that page was three thousand
 * pixels long, and with the keyboard up two fields of it were visible at a time: nobody could
 * see where they were in it. So on a phone the same sections become steps, one on screen at a
 * time, with a strip across the top that names them all.
 *
 * The steps are the form's own sections, in the form's own order — Order, Sold to, Ship to,
 * the purpose's details, Items — and then Review. Nothing is renamed or regrouped for the
 * phone: somebody who starts a request at a desk and finishes it in a customer's corridor is
 * looking at the same map. A request that came back to them gets one more step at the front,
 * for what they changed.
 *
 * Each step in the strip carries its own count of what is left in it, so "2 things left"
 * stops being a sentence at the bottom of the screen and becomes two marks on the map, where
 * the things are.
 */

import { h } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import { icon } from './icons.js';

// The rules live in request-steps.js, where they can be tested without a browser.
export { stepsFromSections, requestSteps, stepForAnchor, issuesByStep } from '../request-steps.js';

/**
 * The strip.
 *
 * @param {object} options
 *   steps, current (id), counts (id → number left), known (false until the first
 *   validation answer, so nothing is marked done before anything has been checked),
 *   onSelect(id)
 */
export function stepper({ steps, current, counts = {}, known = true, onSelect }) {
  return h('nav', { class: 'stepper', 'aria-label': t('phone.stepsLabel') },
    h('ol', { class: 'stepper__list' },
      ...steps.map((step, index) => {
        const left = counts[step.id] || 0;
        const isCurrent = step.id === current;
        const done = known && left === 0 && step.id !== 'review';
        const state = left > 0 ? tn('phone.stepLeft', left) : done ? t('phone.stepClear') : '';
        return h('li', { class: 'stepper__item' },
          h('button', {
            type: 'button',
            class: ['stepper__step', isCurrent && 'is-current', left > 0 && 'has-issues', done && 'is-done'],
            'aria-current': isCurrent ? 'step' : null,
            'aria-label': [
              t('phone.stepOf', { n: index + 1, total: steps.length }),
              t(step.labelKey),
              state,
            ].filter(Boolean).join(' · '),
            onClick: () => onSelect?.(step.id),
          },
          h('span', { class: 'stepper__icon' },
            icon(step.icon, { size: 20 }),
            left > 0
              ? h('span', { class: 'stepper__badge', 'aria-hidden': 'true' }, String(left))
              : done && h('span', { class: 'stepper__tick', 'aria-hidden': 'true' },
                icon('check', { size: 10, width: 3.2 }))),
          h('span', { class: 'stepper__label', 'aria-hidden': 'true' }, t(step.labelKey))));
      })));
}
