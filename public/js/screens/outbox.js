/**
 * Dev outbox — every message the app would have sent.
 *
 * Mail is not connected, and rather than pretending otherwise this shows the rendered
 * message with its action links live. That is what makes the whole approval chain
 * demonstrable and testable before any mail infrastructure exists: QA clicks the same
 * Approve button an approver will click from Outlook.
 */

import { h } from '../dom.js';
import { t } from '/shared/copy.js';
import { dateTime, relative } from '/shared/format.js';
import { api } from '../api.js';
import { pageHead } from '../components/layout.js';
import { table } from '../components/table.js';
import { chip } from '../components/chip.js';
import { emptyState } from '../components/empty-state.js';
import { seamNote } from '../components/seam-note.js';
import { navigate } from '../router.js';
import { me } from '../store.js';

export default async function outboxScreen() {
  if (!me()?.dev_mode) {
    return emptyState({
      glyph: '⊘',
      title: t('errors.notFoundTitle'),
      body: 'The outbox is a development tool and is not available here.',
      action: { label: t('errors.notFoundCta'), onClick: () => navigate('/') },
    });
  }

  const payload = await api.devOutbox();

  return h('div', {},
    pageHead({
      title: t('mail.outboxTitle'),
      subtitle: t('mail.outboxSubtitle'),
      actions: [
        h('a', { class: 'btn btn--ghost', href: '/dev/outbox', target: '_blank', rel: 'noopener' },
          'Open standalone view'),
      ],
    }),

    h('div', { class: 'seambar' }, seamNote(payload.provider)),

    payload.rows.length === 0
      ? emptyState({
        glyph: '✉',
        title: t('mail.outboxEmpty'),
        body: t('mail.outboxEmptyBody'),
        action: { label: t('nav.newRequest'), onClick: () => navigate('/new') },
      })
      : table({
        columns: [
          {
            key: 'at',
            label: t('mail.outboxWhen'),
            sortable: true,
            render: (mail) => h('div', {},
              h('span', {}, dateTime(mail.at)),
              h('span', { class: 'table__sub' }, relative(mail.at))),
          },
          {
            key: 'to_address',
            label: t('mail.outboxTo'),
            sortable: true,
            render: (mail) => h('div', {},
              h('span', {}, mail.to_name || mail.to_address),
              h('span', { class: 'table__sub' }, mail.to_address)),
          },
          {
            key: 'subject',
            label: t('mail.outboxSubject'),
            render: (mail) => h('div', {},
              h('span', {}, mail.subject),
              h('span', { class: 'table__sub mono' }, mail.template)),
          },
          {
            key: 'status',
            label: 'Status',
            render: (mail) => chip({
              glyph: mail.status === 'DEV_OUTBOX' ? '◌' : mail.status === 'SENT' ? '✓' : '⚠',
              tone: mail.status === 'DEV_OUTBOX' ? 'info' : mail.status === 'SENT' ? 'ok' : 'wait',
              label: mail.status,
            }, { size: 'sm' }),
          },
          {
            // Opening the message is the only thing anyone does here, so the whole row is
            // the target and this is a label. A small button inside a wide clickable row is
            // a smaller target for the same action.
            key: 'open',
            label: '',
            render: () => h('span', { class: 'rowaction rowaction--primary', 'aria-hidden': 'true' },
              t('mail.outboxOpen'), ' →'),
          },
        ],
        onRowClick: (mail) => window.open(`/dev/outbox/${mail.id}`, '_blank', 'noopener'),
        rows: payload.rows,
        caption: t('mail.outboxTitle'),
        showDensityToggle: true,
      }));
}
