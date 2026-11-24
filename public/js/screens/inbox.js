/**
 * Approver inbox.
 *
 * Ordered by how long each request has been waiting, because that is the only ordering an
 * approver cares about. Rows go straight to the decision view, not the tracker — an
 * approver opening their inbox is here to decide.
 *
 * The second tab is what they have already decided. Without it an approval was a thing that
 * left no trace on the approver's own screen: they signed something off, it vanished from
 * the inbox, and there was nowhere to answer "what did I agree to last week?" — a question
 * people are asked in meetings and could only answer by searching their mail.
 */

import { h, clear, keepingPlace, mount } from '../dom.js';
import { t } from '/shared/copy.js';
import { STATUS_GROUPS } from '/shared/status-map.js';
import { navigate } from '../router.js';
import { pageHead } from '../components/layout.js';
import { requestList } from '../components/request-list.js';
import { seamBar } from '../components/seam-note.js';

const TABS = [
  { id: 'inbox', labelKey: 'list.inboxTab' },
  { id: 'decided', labelKey: 'list.decidedTab' },
];

export default function inboxScreen() {
  let active = 'inbox';
  const panel = h('div');

  function waiting() {
    return requestList({
      scope: 'inbox',
      autoStatuses: STATUS_GROUPS.AWAITING,
      statusOptions: [
        { value: 'IN_REVIEW', label: t('list.filterInReview') },
        { value: 'IN_APPROVAL', label: t('list.inboxTitle') },
      ],
      onRowClick: (row) => navigate(`/requests/${row.id}/decide`),
      empty: {
        glyph: '✓',
        title: t('list.emptyInbox'),
        body: t('list.emptyInboxBody'),
      },
    });
  }

  function decided() {
    const list = requestList({
      scope: 'decided',
      // What happened to it afterwards matters as much as what they decided, so the
      // status column stays and the row still goes wherever it can be acted on.
      columns: ['ref', 'requester', 'value', 'status', 'updated', 'action'],
      empty: {
        glyph: '◷',
        title: t('list.emptyDecided'),
        body: t('list.emptyDecidedBody'),
      },
    });
    const wrap = h('div', {},
      h('p', { class: 'help', style: { marginBottom: 'var(--s-3)' } }, t('list.decidedHint')),
      list);
    wrap.ready = list.ready;
    return wrap;
  }

  function paint() {
    // Held at its height until the other tab's list has loaded, rather than blinking out.
    return keepingPlace(panel, () => {
      const list = active === 'inbox' ? waiting() : decided();
      clear(panel);
      panel.append(list);
      return list.ready;
    });
  }

  paint();

  return h('div', {},
    pageHead({
      title: t('list.inboxTitle'),
      subtitle: t('mail.approvalAction'),
    }),
    seamBar(['mail']),
    h('div', { class: 'tabs', role: 'tablist' },
      ...TABS.map((tab) => h('button', {
        class: 'tab',
        type: 'button',
        role: 'tab',
        'aria-selected': String(tab.id === active),
        onClick: (event) => {
          active = tab.id;
          for (const el of event.target.parentElement.children) {
            el.setAttribute('aria-selected', String(el === event.target));
          }
          paint();
        },
      }, t(tab.labelKey)))),
    panel);
}
