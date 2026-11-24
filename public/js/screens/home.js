/**
 * Home — role-aware cards and counts.
 *
 * A requester sees "raise one" and "yours"; an approver sees what is waiting on them; CS
 * sees the queue. Cards that would be zero-for-this-person are not rendered, so the home
 * screen is a shortlist of what this user actually does rather than a site map.
 */

import { h } from '../dom.js';
import { t } from '/shared/copy.js';
import { me, can, hasRole, config } from '../store.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { primaryAction, isWaitingOnMe } from '../primary-action.js';
import { pageHead } from '../components/layout.js';
import { statusChip } from '../components/chip.js';
import { emptyState } from '../components/empty-state.js';
import { seamBar } from '../components/seam-note.js';
import { table } from '../components/table.js';
import { inr, relative, date } from '/shared/format.js';

function partOfDay() {
  const hour = new Date().getHours();
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

function card({ href, title, body, glyph, count }) {
  return h('a', { class: 'card', href: `#${href}` },
    h('div', { class: 'row row--between' },
      h('div', { class: 'card__title' }, title),
      count !== null && count !== undefined
        ? h('span', { class: 'rail-nav__count' }, String(count))
        : h('span', { 'aria-hidden': 'true', class: 'dim' }, glyph)),
    h('p', { class: 'card__body' }, body));
}

export default async function homeScreen() {
  const state = me();
  const counts = state.counts || {};
  const cfg = config();

  const [mine, inbox] = await Promise.all([
    api.listRequests({ scope: 'mine', limit: 6 }),
    counts.inbox > 0 ? api.listRequests({ scope: 'inbox', limit: 6 }) : Promise.resolve({ rows: [] }),
  ]);

  const cards = [];

  if (can('request.create')) {
    cards.push(card({
      href: '/new',
      title: t('home.cardNew'),
      body: t('home.cardNewBody'),
      glyph: '+',
    }));
  }

  // Only for people who raise requests. Customer service holds none, and a card that always
  // reads "0 open · 0 draft" is a card people learn to look past.
  if (can('request.create') || counts.mine > 0) {
    cards.push(card({
      href: '/requests',
      title: t('home.cardMine'),
      body: t('home.cardMineBody', {
        n: counts.mine - counts.drafts,
        drafts: counts.drafts,
      }),
      count: counts.mine || null,
    }));
  }

  if (hasRole('APPROVER') || counts.inbox > 0) {
    cards.push(card({
      href: '/inbox',
      title: t('home.cardInbox'),
      body: t('home.cardInboxBody', { n: counts.inbox }),
      count: counts.inbox || null,
    }));
  }

  if (can('request.cs')) {
    cards.push(card({
      href: '/cs',
      title: t('home.cardCs'),
      body: counts.cs
        ? t('home.cardCsBody', { n: counts.cs, all: counts.cs_all ?? counts.cs })
        : t('home.cardCsBodyNone', { all: counts.cs_all ?? 0 }),
      count: counts.cs || null,
    }));
  }

  if (can('master.sync')) {
    const products = cfg?.master?.products;
    cards.push(card({
      href: '/master',
      title: t('home.cardSteward'),
      body: t('home.cardStewardBody', {
        when: products?.synced_at ? date(products.synced_at) : t('steward.neverSynced'),
      }),
      glyph: '⇊',
    }));
  }

  if (can('admin.config')) {
    cards.push(card({
      href: '/admin',
      title: t('home.cardAdmin'),
      body: t('home.cardAdminBody'),
      glyph: '⚙',
    }));
  }

  cards.push(card({
    href: '/reports',
    title: t('home.cardReports'),
    body: t('home.cardReportsBody'),
    glyph: '▤',
  }));

  const recent = [...(inbox.rows || []), ...(mine.rows || [])]
    .filter((row, index, all) => all.findIndex((r) => r.id === row.id) === index)
    .slice(0, 6);

  return h('div', {},
    pageHead({
      title: t('home.greeting', { partOfDay: partOfDay(), name: state.user.display_name.split(' ')[0] }),
      subtitle: t('home.subtitle'),
    }),

    seamBar(['mail', 'data', 'sap']),

    h('div', { class: 'grid grid--cards', style: { marginBottom: 'var(--s-6)' } }, ...cards),

    h('section', { class: 'section' },
      h('div', { class: 'section__head' },
        h('h2', {}, t('home.recent')),
        recent.length > 0 && h('a', { href: '#/requests', class: 'small' }, t('common.viewAll'))),

      recent.length === 0
        ? emptyState({
          glyph: '○',
          title: t('home.nothingRecent'),
          body: t('list.emptyMineBody'),
          action: can('request.create')
            ? { label: t('nav.newRequest'), onClick: () => navigate('/new') }
            : null,
        })
        : table({
          columns: [
            {
              key: 'ref_no',
              label: t('list.columnRef'),
              render: (row) => h('div', {},
                h('span', { class: 'table__link' }, row.ref_no || `(${t('request.newTitle').toLowerCase()})`),
                h('span', { class: 'table__sub' }, row.purpose)),
            },
            {
              key: 'requester_name',
              label: t('list.columnRequester'),
              render: (row) => row.requester_name,
            },
            {
              key: 'total',
              label: t('list.columnValue'),
              align: 'right',
              render: (row) => inr(row.totals?.inr),
            },
            {
              key: 'status',
              label: t('list.columnStatus'),
              render: (row) => statusChip(row, {
                waitingOn: row.waiting_on_name,
                waitingDays: row.waiting_days,
              }),
            },
            {
              key: 'updated_at',
              label: t('list.columnUpdated'),
              render: (row) => h('span', { class: 'dim' }, relative(row.updated_at)),
            },
            {
              // The same label the row's click will honour. Home is where people arrive
              // without a plan, so the row has to say what it is offering.
              key: 'action',
              label: '',
              render: (row) => {
                const action = primaryAction(row);
                return h('span', {
                  class: ['rowaction', `rowaction--${action.tone}`],
                  'aria-hidden': 'true',
                }, action.label, ' →');
              },
            },
          ],
          // Whatever is waiting on this person leads — that is what home is for.
          rows: [...recent].sort((a, b) => Number(isWaitingOnMe(b)) - Number(isWaitingOnMe(a))),
          // Straight to the decision, not to a read-only page with the decision one more
          // click away. This was the "I clicked my row and ended up in My Requests" gap.
          onRowClick: (row) => navigate(primaryAction(row).href),
          caption: t('home.recent'),
          layout: 'requests',
        })));
}
