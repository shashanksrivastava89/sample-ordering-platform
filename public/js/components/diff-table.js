/**
 * What changed between one round and the next.
 *
 * The evidence half of the resubmission story. The note says what the requester meant to
 * change; this says what actually moved, which is what an approver needs before deciding
 * whether to read the whole form again.
 *
 * Three columns and no more. What, before, after — an approver reading this on a phone is
 * comparing two values, and anything else in the row is competing with them.
 */

import { h } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import { inr, date } from '/shared/format.js';
import { diffKind } from '/shared/status-map.js';

/** Values render by their declared type, so a price reads as a price and a date as a date. */
function value(raw, type) {
  if (raw === null || raw === undefined || raw === '') {
    return h('span', { class: 'diff__empty' }, t('round.diffEmpty'));
  }
  if (type === 'inr') return h('span', { class: 'tnum' }, inr(raw));
  if (type === 'date') return h('span', {}, date(raw));
  return h('span', {}, String(raw));
}

function label(change) {
  return change.labelVars ? t(change.labelKey, change.labelVars) : t(change.labelKey);
}

function row(change) {
  const kind = diffKind(change.change);
  return h('tr', {},
    // Glyph first, and it carries the meaning on its own: this reads the same in greyscale,
    // and the screen reader gets the word rather than the symbol.
    h('td', { class: ['diff__kind', `diff__kind--${kind.tone}`] },
      h('span', { 'aria-hidden': 'true' }, kind.glyph),
      h('span', { class: 'sr-only' }, kind.label)),
    h('th', { scope: 'row' }, label(change)),
    h('td', { class: 'diff__before' }, value(change.before, change.type)),
    h('td', { class: 'diff__after' }, value(change.after, change.type)));
}

/**
 * @param {Array} changes  from shared/diff.js
 * @param {object} [options] collapseAfter — how many rows before the rest fold away
 */
export function diffTable(changes = [], { collapseAfter = 6 } = {}) {
  if (!changes.length) {
    return h('p', { class: 'help' }, t('round.diffNone'));
  }

  const body = h('tbody', {}, ...changes.slice(0, collapseAfter).map(row));
  const table = h('div', { class: 'table-wrap' },
    h('table', { class: 'table table--compact diff' },
      h('thead', {},
        h('tr', {},
          // Labelled, not filled. `.sr-only` cannot hide it — the table's sticky header sets
          // `position: sticky` and wins, so the text stayed visible and the row read
          // "What  What  Before  After". Every cell in this column already announces its own
          // kind, so the header only has to be reachable, not written out.
          h('th', { scope: 'col', class: 'diff__kind', 'aria-label': t('round.diffKind') }),
          h('th', { scope: 'col' }, t('round.diffWhat')),
          h('th', { scope: 'col' }, t('round.diffBefore')),
          h('th', { scope: 'col' }, t('round.diffAfter')))),
      body));

  if (changes.length <= collapseAfter) return table;

  /*
    Beyond six, the rest fold away.

    Six is roughly where a table stops being something you take in and starts being something
    you scroll — and a resubmission that changed thirty fields is one where the note matters
    more than the list. Nothing is hidden: the count is on the button.
  */
  let expanded = false;
  const toggle = h('button', {
    class: 'btn btn--sm btn--ghost',
    type: 'button',
    'aria-expanded': 'false',
    onClick: () => {
      expanded = !expanded;
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.textContent = expanded
        ? t('round.diffShowFewer')
        : t('round.diffShowAll', { n: changes.length });
      body.replaceChildren(...(expanded ? changes : changes.slice(0, collapseAfter)).map(row));
    },
  }, t('round.diffShowAll', { n: changes.length }));

  return h('div', {}, table, h('div', { style: { marginTop: 'var(--s-2)' } }, toggle));
}

/** "3 changes" — for a summary line where the table itself would be too much. */
export function diffCount(changes = []) {
  return tn('round.diffCount', changes.length);
}
