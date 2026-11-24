/**
 * EmptyState — one component for every empty, edge and seam-off state.
 *
 * The shape is fixed on purpose: a glyph, one sentence, and at most one action. An empty
 * screen is where a user is most likely to be lost, and "here is what this is and here is
 * the one thing to do" beats a blank panel or a paragraph of explanation.
 */

import { h } from '../dom.js';

/**
 * @param {object} options
 *   glyph, title, body, action {label, href|onClick}, tone
 */
export function emptyState({ glyph = '○', title, body, action, tone } = {}) {
  return h('div', { class: 'empty', 'data-tone': tone },
    h('div', { class: 'empty__glyph', 'aria-hidden': 'true' }, glyph),
    title && h('p', { class: 'empty__title' }, title),
    body && h('p', { class: 'empty__body' }, body),
    action && (action.href
      ? h('a', { class: 'btn btn--primary', href: action.href }, action.label)
      : h('button', { class: 'btn btn--primary', type: 'button', onClick: action.onClick }, action.label)));
}

/** Loading placeholder — same footprint as the content it will be replaced by. */
export function loading(label = 'Loading…') {
  return h('div', { class: 'loading', role: 'status' },
    h('span', { class: 'spinner', 'aria-hidden': 'true' }),
    h('span', {}, label));
}

/** Error state with a retry, for a screen whose data failed to load. */
export function errorState({ title, body, onRetry }) {
  return h('div', { class: 'empty', 'data-tone': 'bad' },
    h('div', { class: 'empty__glyph', 'aria-hidden': 'true' }, '✕'),
    h('p', { class: 'empty__title' }, title),
    body && h('p', { class: 'empty__body' }, body),
    onRetry && h('button', { class: 'btn', type: 'button', onClick: onRetry }, 'Try again'));
}
