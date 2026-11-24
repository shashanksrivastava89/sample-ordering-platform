/**
 * "This came back, and here is what changed."
 *
 * The same card on the decision page, on the tracker and on the review-before-submit screen,
 * because all three are asking one question from different sides: the approver wants to know
 * what moved since they last read it, the requester wants to see what they are about to send
 * again, and both are better served by the same answer than by two paraphrases of it.
 *
 * Order matters. The note first, because it is a person explaining themselves and it says
 * where to look. Then the diff, which is the evidence. Then what the previous round was sent
 * back for, which is the question the note is answering.
 */

import { h } from '../dom.js';
import { relative } from '/shared/format.js';
import { t, tn } from '/shared/copy.js';
import { diffTable } from './diff-table.js';

const ROLE_KEY = { REVIEWER: 'role.reviewer', APPROVER: 'role.approver', CS: 'role.cs' };

const ROLE_WORD = {
  REVIEWER: 'role.reviewer', APPROVER: 'role.approver', CS: 'role.cs',
  REQUESTER: 'role.requester', CREATOR: 'role.raisedBy',
};

/** "RK" — for the avatar beside each message. */
function initialsOf(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/**
 * One message in the conversation.
 *
 * A send-back and a note look different on purpose — the send-back is a question and the
 * note is its answer — but they share one shape: who, in what capacity, when, and what they
 * said, in their own words and never paraphrased.
 */
function message(item) {
  const sentBack = item.kind === 'sent_back';
  return h('li', { class: ['thread__item', sentBack ? 'thread__item--sent-back' : 'thread__item--note'] },
    h('span', { class: 'thread__avatar', 'aria-hidden': 'true' }, initialsOf(item.by)),
    h('div', { class: 'thread__body' },
      h('div', { class: 'thread__meta' },
        h('strong', {}, item.by || '—'),
        h('span', { class: 'thread__role' }, t(ROLE_WORD[item.role] || 'role.reviewer')),
        h('span', { class: 'thread__verb' },
          sentBack ? t('round.threadSentBack', { n: item.round }) : t('round.threadNote', { n: item.round })),
        h('span', { class: 'thread__when' }, item.at ? relative(item.at) : t('round.threadNotSentYet'))),
      h('p', { class: 'thread__text' }, item.text || '—')));
}

/**
 * @param {object} options
 *   round       model.round — {number, change_note, changes, previous}
 *   thread      model.thread — every send-back and note so far, oldest first
 *   requester   who wrote the current note (used only when the model has no thread)
 *   when        when they resubmitted
 *   actions     optional nodes, e.g. an "Edit the note" link on the review screen
 * @returns {Node|null} null on round 1, which has nothing to say
 */
export function roundCard({ round, thread = [], actions = [] } = {}) {
  if (!round || (round.number || 1) < 2) return null;
  if (!thread.length) return null;

  const live = actions.filter(Boolean);
  const changes = round.changes || [];

  /*
    The diff folds under the conversation.

    It is evidence for the latest note, not a message in its own right, and open by default
    only when it is short — a one-line "City: Mumbai → Pune" is worth the space; thirty rows
    are worth a summary line that opens.
  */
  const details = changes.length
    ? h('details', { class: 'thread__changes', open: changes.length <= 3 },
      h('summary', {}, tn('round.diffCount', changes.length), ' · ', t('round.diffSummary')),
      h('div', { style: { marginTop: 'var(--s-2)' } }, diffTable(changes)))
    // Nothing moved on the form — the note is the whole answer, and a folded empty table
    // would only make somebody open it to find that out.
    : h('p', { class: 'dim small thread__changes' }, t('round.diffNone'));

  return h('section', { class: 'card round-card' },
    h('div', { class: 'row row--between' },
      h('h2', { class: 'card__title' }, t('round.threadTitle', { n: round.number })),
      live.length ? h('div', { class: 'row' }, ...live) : null),
    h('ol', { class: 'thread' }, ...thread.map(message)),
    details);
}

/** The role word for whoever sent a request back. Shared by the banners. */
export function roleWord(role) {
  return t(ROLE_KEY[role] || 'role.reviewer');
}
