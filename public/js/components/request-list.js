/**
 * The request list, shared by My requests, the approver inbox, the CS queue and All.
 *
 * One component rather than four screens' worth of nearly-identical tables: the scopes
 * differ in which columns matter and what the empty state should say, not in what a
 * request looks like.
 */

import { h, clear, debounce, keepingPlace, mount } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import { inr, usd, relative, date } from '/shared/format.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { primaryAction, isWaitingOnMe } from '../primary-action.js';
import { table } from './table.js';
import { statusChip } from './chip.js';
import { emptyState } from './empty-state.js';
import { config } from '../store.js';
import { REQUEST_STATUS } from '/shared/status-map.js';

const COLUMN = {
  ref: () => ({
    key: 'ref_no',
    label: t('list.columnRef'),
    sortable: true,
    render: (row) => h('div', {},
      h('span', { class: 'table__link' }, row.ref_no || `(${t('request.newTitle').toLowerCase()})`),
      h('span', { class: 'table__sub' }, row.purpose)),
  }),
  requester: () => ({
    key: 'requester_name',
    label: t('list.columnRequester'),
    sortable: true,
    render: (row) => h('div', {},
      h('span', {}, row.requester_name),
      row.created_by_name && row.created_by_name !== row.requester_name
        && h('span', { class: 'table__sub' }, t('detail.raisedBy', { name: row.created_by_name }))),
  }),
  value: () => ({
    key: 'value',
    label: t('list.columnValue'),
    align: 'right',
    sortable: true,
    sortValue: (row) => row.totals?.inr ?? 0,
    render: (row) => h('div', {},
      h('span', { class: 'strong tnum' }, inr(row.totals?.inr)),
      h('span', { class: 'table__sub tnum' }, `≈ ${usd(row.totals?.usd)}`)),
  }),
  status: () => ({
    key: 'status',
    label: t('list.columnStatus'),
    sortable: true,
    render: (row) => h('div', {},
      statusChip(row, { waitingOn: row.waiting_on_name, waitingDays: row.waiting_days }),
      row.step_count > 0 && h('span', { class: 'table__sub' },
        `${row.steps_done}/${row.step_count} approved`)),
  }),
  updated: () => ({
    key: 'updated_at',
    label: t('list.columnUpdated'),
    sortable: true,
    render: (row) => h('span', { class: 'dim nowrap' }, relative(row.updated_at)),
  }),
  submitted: () => ({
    key: 'submitted_at',
    label: t('list.columnSubmitted'),
    sortable: true,
    render: (row) => h('span', { class: 'dim nowrap' },
      row.submitted_at ? date(row.submitted_at) : '—'),
  }),
  age: () => ({
    key: 'waiting_days',
    label: t('list.columnAge'),
    align: 'right',
    sortable: true,
    sortValue: (row) => row.waiting_days ?? -1,
    render: (row) => row.waiting_days === null || row.waiting_days === undefined
      ? '—'
      : h('span', { class: 'tnum' }, `${row.waiting_days}d`),
  }),

  /**
   * What clicking this row will do, spelled out.
   *
   * The row is the control — clicking anywhere on it goes here — so this column is a label,
   * not a second button. Showing it is what makes "rows go to different places" read as
   * helpful rather than unpredictable.
   */
  action: () => ({
    key: 'action',
    label: '',
    render: (row) => {
      const action = primaryAction(row);
      return h('span', {
        class: ['rowaction', `rowaction--${action.tone}`],
        'aria-hidden': 'true',
      }, action.label, ' →');
    },
  }),
};

const PRESETS = {
  mine: ['ref', 'value', 'status', 'updated', 'action'],
  inbox: ['ref', 'requester', 'value', 'age', 'submitted', 'action'],
  cs: ['ref', 'requester', 'value', 'status', 'action'],
  all: ['ref', 'requester', 'value', 'status', 'updated', 'action'],
};

/**
 * @param {object} options
 *   scope, columns (override), empty {glyph,title,body,action}, statuses (filter list),
 *   onRowClick, extraFilters
 */
export function requestList({
  scope = 'mine', columns, empty, onRowClick, statusOptions, autoStatuses,
} = {}) {
  const host = h('div');
  const results = h('div');
  const countLabel = h('span', { class: 'dim small' });

  const filters = { q: '', status: '', purpose: '' };

  let loadSeq = 0;

  /*
    A list that is already showing stays on screen, dimmed, until the new one arrives.

    It used to be swapped for a spinner first, which took the page down to a single line
    for the length of a round trip: the list blinked out on every filter, keystroke and
    tab, and anyone scrolled down it was left at the top when it came back. Only the first
    load, with nothing to show yet, gets the spinner.
  */
  async function load() {
    const seq = ++loadSeq;
    if (results.firstChild) {
      results.classList.add('is-refreshing');
      results.setAttribute('aria-busy', 'true');
    } else {
      results.append(h('div', { class: 'loading', role: 'status' },
        h('span', { class: 'spinner', 'aria-hidden': 'true' }), t('common.loading')));
    }

    let payload;
    let failure;
    try {
      payload = await api.listRequests({
        scope,
        q: filters.q || undefined,
        status: filters.status || (autoStatuses ? autoStatuses.join(',') : undefined),
        purpose: filters.purpose || undefined,
        limit: 200,
      });
    } catch (err) {
      failure = err;
    }
    // A later keystroke has already asked again; its answer is the one to show.
    if (seq !== loadSeq) return;

    results.classList.remove('is-refreshing');
    results.removeAttribute('aria-busy');
    keepingPlace(results, () => paintResults(payload, failure));
  }

  function paintResults(payload, failure) {
    clear(results);
    if (failure) {
      results.append(emptyState({ glyph: '✕', title: t('common.error'), body: failure.message }));
      return;
    }

    countLabel.textContent = tn('list.resultCount', payload.total);

    if (!payload.rows.length) {
      results.append(emptyState(
        filters.q
          ? {
            glyph: '⌕',
            title: t('list.emptySearch', { q: filters.q }),
            body: t('list.emptySearchBody'),
          }
          : (empty || { title: 'Nothing here yet' })
      ));
      return;
    }

    const keys = columns || PRESETS[scope] || PRESETS.mine;
    results.append(table({
      columns: keys.map((key) => COLUMN[key]()),
      // Anything waiting on the reader comes first — it is the only part of the list they
      // are being asked to act on.
      rows: [...payload.rows].sort((a, b) => Number(isWaitingOnMe(b)) - Number(isWaitingOnMe(a))),
      // One rule everywhere: a row takes you to the thing you can do with it.
      onRowClick: onRowClick || ((row) => navigate(primaryAction(row).href)),
      caption: t(`list.${scope}Title`) || 'Requests',
      showDensityToggle: true,
      layout: 'requests',
    }));
  }

  const search = debounce(() => load(), 260);

  const statuses = statusOptions
    || Object.keys(REQUEST_STATUS).map((code) => ({ value: code, label: REQUEST_STATUS[code].label }));

  mount(host,
    h('div', { class: 'toolbar list-filters' },
      h('input', {
        class: 'input search',
        type: 'search',
        placeholder: t('common.searchPlaceholder'),
        'aria-label': t('common.search'),
        onInput: (event) => { filters.q = event.target.value; search(); },
      }),
      h('select', {
        class: 'select',
        style: { maxWidth: '190px' },
        'aria-label': t('list.filterStatus'),
        onChange: (event) => { filters.status = event.target.value; load(); },
      },
      h('option', { value: '' }, `${t('list.filterStatus')}: ${t('common.all')}`),
      ...statuses.map((s) => h('option', { value: s.value }, s.label))),
      h('select', {
        class: 'select',
        style: { maxWidth: '210px' },
        'aria-label': t('list.filterPurpose'),
        onChange: (event) => { filters.purpose = event.target.value; load(); },
      },
      h('option', { value: '' }, `${t('list.filterPurpose')}: ${t('common.all')}`),
      ...(config()?.purposes || []).map((p) => h('option', { value: p.purpose }, p.purpose))),
      h('span', { class: 'toolbar__spacer' }),
      countLabel),
    results
  );

  // `ready` settles when the first page of results is on screen, so a screen swapping one
  // list for another can hold its place until the new one has something to show.
  host.ready = load();
  host.reload = load;
  return host;
}
