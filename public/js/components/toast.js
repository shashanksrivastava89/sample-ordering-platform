/**
 * Toasts — top-right, non-blocking, announced.
 *
 * The container is an aria-live region so a screen-reader user hears "Submitted" without
 * the toast stealing focus. Errors stay until dismissed; confirmations time out.
 */

import { h, $ } from '../dom.js';

function container() {
  let el = $('.toasts');
  if (!el) {
    el = h('div', {
      class: 'toasts',
      role: 'status',
      'aria-live': 'polite',
      'aria-label': 'Notifications',
    });
    document.body.append(el);
  }
  return el;
}

/**
 * @param {string} message
 * @param {{tone?: 'ok'|'bad'|'wait'|'info', timeout?: number, action?: {label, onClick}}} options
 */
export function toast(message, { tone = 'info', timeout, action } = {}) {
  const glyph = { ok: '✓', bad: '✕', wait: '◐', info: 'ℹ' }[tone] || 'ℹ';
  // An error a user has not read yet is worse than a lingering toast — hold it until
  // they dismiss it. Everything else clears itself.
  const ms = timeout ?? (tone === 'bad' ? 0 : 4000);

  const node = h('div', { class: `toast toast--${tone}` },
    h('span', { 'aria-hidden': 'true' }, glyph),
    h('div', {},
      h('div', {}, message),
      action && h('button', {
        class: 'btn btn--sm',
        type: 'button',
        style: { marginTop: '8px' },
        onClick: () => { action.onClick(); dismiss(); },
      }, action.label)),
    h('button', {
      class: 'toast__close',
      type: 'button',
      'aria-label': 'Dismiss',
      onClick: () => dismiss(),
    }, '✕'));

  function dismiss() { node.remove(); }

  container().append(node);
  if (ms > 0) setTimeout(dismiss, ms);
  return dismiss;
}

export const toastOk = (message, options) => toast(message, { tone: 'ok', ...options });
export const toastError = (message, options) => toast(message, { tone: 'bad', ...options });

/** Turn an ApiError into a toast without every caller writing the same three lines. */
export function toastApiError(err, fallback = 'Something went wrong') {
  toastError(err?.message || fallback);
}
