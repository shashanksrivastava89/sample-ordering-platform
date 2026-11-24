/**
 * Customer service queue.
 *
 * One list, two actions, no third. Nikita Butala set both bounds on 3 Sep: his team never
 * edits a request, because everybody signed what they read; and they never approve one here,
 * because they approve it in SAP and doing it twice is duplicate work. So a row offers "OK to
 * process" and "send it back", and the SAP number that used to be typed here is gone with the
 * three statuses that followed it.
 *
 * It opens on what the approval matrix assigned to *you*. India's customer service is split by
 * zone and division and everyone can see everything; a queue where four fifths of the rows
 * belong to somebody else is a queue nobody reads. The whole queue is one click away, with its
 * count on the tab, so nothing is hidden — it is only not first.
 */

import { h, clear, keepingPlace, mount } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import { inr, date, relative } from '/shared/format.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { pageHead } from '../components/layout.js';
import { table } from '../components/table.js';
import { chip, statusChip } from '../components/chip.js';
import { emptyState } from '../components/empty-state.js';
import { toastApiError } from '../components/toast.js';
import { openCsAccept, openCsSendBack } from './tracker.js';
import { can } from '../store.js';

const SCOPE_KEY = 'nvf.csScope';

/**
 * What the invoice check found, as a chip.
 *
 * Warnings, never blocks. The approvals are in and customer service is about to punch the
 * order; what this buys them is thirty seconds of "look at line 2 first" — the check they
 * were doing by eye and from memory.
 */
const FINDING = {
  INVOICE_PRODUCT_MISSING: { glyph: '⚠', tone: 'wait', labelKey: 'cs.invoiceItemMissing' },
  INVOICE_PARTY_MISMATCH: { glyph: '⚠', tone: 'wait', labelKey: 'cs.invoicePartyDiffers' },
  INVOICE_UNREADABLE: { glyph: '⊘', tone: 'muted', labelKey: 'cs.invoiceUnread' },
  INVOICE_NO_TEXT_LAYER: { glyph: '⊘', tone: 'muted', labelKey: 'cs.invoiceUnread' },
  DEFAULT: { glyph: '⚠', tone: 'wait', labelKey: 'cs.invoiceWorthALook' },
};

function invoiceChips(row) {
  if (!row.has_invoice) {
    return h('span', { class: 'dim' }, t('cs.invoiceNone'));
  }
  const findings = row.invoice_findings || [];
  if (!findings.length) {
    return chip({ glyph: '✓', tone: 'ok', label: t('cs.invoiceOk') }, { size: 'sm' });
  }
  return h('div', { class: 'row row--wrap' },
    ...findings.slice(0, 3).map((finding) => {
      const meta = FINDING[finding.code] || FINDING.DEFAULT;
      // The whole finding rides in the title: the chip says which kind, hovering says which
      // line, and the tracker's banner says it in full for anyone who opens the request.
      return chip({ ...meta, label: t(meta.labelKey) }, { size: 'sm', title: finding.message || undefined });
    }));
}

export default async function csScreen() {
  if (!can('request.cs')) {
    return emptyState({
      glyph: '⊘',
      title: t('errors.forbiddenTitle'),
      body: t('errors.forbiddenBody', { region: 'IN' }),
      action: { label: t('errors.forbiddenCta'), onClick: () => navigate('/') },
    });
  }

  const host = h('div');
  const tabsHost = h('div');
  const body = h('div', { class: 'stack stack--lg' });

  // Remembered for the session, not forever: somebody working through the whole queue for an
  // afternoon should not have to re-pick the tab on every row they come back from.
  const SCOPES = ['mine', 'all', 'handled'];
  let scope = SCOPES.includes(sessionStorage.getItem(SCOPE_KEY))
    ? sessionStorage.getItem(SCOPE_KEY)
    : 'mine';

  // A tab switch or a handled row reloads the queue; the page keeps its place meanwhile.
  function load() {
    return keepingPlace(body, loadQueue);
  }

  async function loadQueue() {
    let mine;
    let all;
    let handled;
    try {
      [mine, all, handled] = await Promise.all([
        api.listRequests({ scope: 'cs', mine: '1', limit: 200 }),
        api.listRequests({ scope: 'cs', limit: 200 }),
        api.listRequests({ scope: 'cs', view: 'handled', limit: 200 }),
      ]);
    } catch (err) {
      toastApiError(err);
      return;
    }

    paintTabs(mine.total, all.total, handled.total);
    const payload = scope === 'mine' ? mine : scope === 'all' ? all : handled;
    clear(body);

    if (!payload.rows.length) {
      mount(body, scope === 'handled'
        ? emptyState({ glyph: '○', title: t('cs.emptyHandled'), body: t('cs.emptyHandledBody') })
        : scope === 'mine' && all.total
          ? emptyState({
            glyph: '○',
            title: t('cs.emptyMine'),
            body: `${t('cs.emptyMineBody')} ${tn('cs.emptyMineOthers', all.total)}`,
            action: { label: t('cs.showAll'), onClick: () => switchTo('all') },
          })
          : emptyState({
            glyph: '✓',
            title: t('cs.emptyAll'),
            body: t('cs.emptyAllBody'),
          }));
      return;
    }

    /*
      The history reads differently from the queue.

      A handled request has nothing to do on it, so its row carries what became of it — the
      status and when it last moved — in place of the invoice chips and the two buttons. Same
      first three columns, so the eye does not have to re-learn the table between tabs.
    */
    if (scope === 'handled') {
      mount(body, table({
        columns: [
          refColumn(),
          requesterColumn(),
          valueColumn(),
          {
            key: 'status',
            label: t('list.columnStatus'),
            render: (row) => statusChip(row, { returnedBy: row.returned_by_name, acceptedAt: row.accepted_at }),
          },
          {
            key: 'updated_at',
            label: t('list.columnUpdated'),
            sortable: true,
            render: (row) => h('span', { class: 'dim nowrap' }, relative(row.updated_at)),
          },
        ],
        rows: payload.rows,
        onRowClick: (row) => navigate(`/requests/${row.id}`),
        caption: t('cs.tabHandled', { n: handled.total }),
        showDensityToggle: false,
        layout: 'requests',
      }));
      return;
    }

    mount(body, table({
      columns: [
        refColumn(),
        requesterColumn(),
        valueColumn(),
        {
          key: 'invoice',
          label: t('list.columnInvoiceCheck'),
          render: invoiceChips,
        },
        {
          key: 'approved_at',
          label: t('list.columnApproved'),
          sortable: true,
          sortValue: (row) => row.approved_at || '',
          render: (row) => {
            if (!row.approved_at) return h('span', { class: 'dim' }, '—');
            const days = Math.floor((Date.now() - new Date(row.approved_at)) / 86400000);
            return h('div', {},
              h('span', { class: 'nowrap' }, date(row.approved_at)),
              days > 0 && h('span', { class: 'table__sub' }, `${days}d`));
          },
        },
        {
          key: 'action',
          label: '',
          render: (row) => h('div', { class: 'row' },
            h('button', {
              class: 'btn btn--sm btn--primary',
              type: 'button',
              onClick: (event) => { event.stopPropagation(); openCsAccept(row, load); },
            }, t('cs.accept')),
            h('button', {
              class: 'btn btn--sm btn--wait',
              type: 'button',
              onClick: (event) => { event.stopPropagation(); openCsSendBack(row, load); },
            }, `↰ ${t('cs.sendBack')}`)),
        },
      ],
      rows: payload.rows,
      onRowClick: (row) => navigate(`/requests/${row.id}`),
      caption: t('cs.title'),
      showDensityToggle: false,
      layout: 'requests',
    }));
  }

  /* The three columns both tabs share. */
  function refColumn() {
    return {
      key: 'ref_no',
      label: t('list.columnRef'),
      sortable: true,
      render: (row) => h('div', {},
        h('span', { class: 'table__link' }, row.ref_no),
        h('span', { class: 'table__sub' },
          row.purpose,
          row.round > 1 ? ` · ${t('round.chip', { n: row.round })}` : '')),
    };
  }

  function requesterColumn() {
    return {
      key: 'requester_name',
      label: t('list.columnRequester'),
      sortable: true,
      render: (row) => h('div', {},
        h('span', {}, row.requester_name),
        // Who typed it, when that is somebody else. They are the one a send-back goes to.
        row.created_by_name && row.created_by !== row.requester_email
          && h('span', { class: 'table__sub' }, t('detail.raisedBy', { name: row.created_by_name }))),
    };
  }

  function valueColumn() {
    return {
      key: 'value',
      label: t('list.columnValue'),
      align: 'right',
      sortable: true,
      sortValue: (row) => row.totals?.inr ?? 0,
      render: (row) => h('span', { class: 'tnum strong' }, inr(row.totals?.inr)),
    };
  }

  function switchTo(next) {
    scope = next;
    sessionStorage.setItem(SCOPE_KEY, next);
    load();
  }

  /*
    Tabs rather than a dropdown. There are exactly two answers and both carry a number, and a
    number you have to open a menu to see is a number nobody checks.
  */
  function paintTabs(mineCount, allCount, handledCount) {
    const tab = (key, label) => h('button', {
      class: 'tab',
      type: 'button',
      role: 'tab',
      'aria-selected': String(scope === key),
      onClick: () => switchTo(key),
    }, label);
    clear(tabsHost);
    mount(tabsHost, h('div', { class: 'tabs', role: 'tablist' },
      tab('mine', t('cs.tabMine', { n: mineCount })),
      tab('all', t('cs.tabAll', { n: allCount })),
      tab('handled', t('cs.tabHandled', { n: handledCount }))));
  }

  mount(host,
    pageHead({ title: t('cs.title'), subtitle: t('cs.subtitle') }),
    tabsHost,
    body
  );

  await load();
  return host;
}
