/**
 * Table — every list in the app is this component.
 *
 * Sticky header, optional density toggle, sortable columns, and a built-in empty state.
 * Screens supply columns and rows; they never build their own markup, which is what keeps
 * twelve lists looking like one product.
 */

import { h, clear } from '../dom.js';
import { t } from '/shared/copy.js';
import { emptyState } from './empty-state.js';
import { density as globalDensity, setDensity } from '../store.js';

/**
 * @param {object} options
 *   columns: [{key, label, align, width, render(row), sortValue(row), sortable}]
 *   rows, keyFn, empty {glyph,title,body,action}, dense, onRowClick,
 *   caption, showDensityToggle,
 *   layout — 'requests' draws each row as a compact request card on a phone (app.css)
 */
export function table({
  columns, rows, keyFn = (row, i) => row.id || i, empty, onRowClick,
  caption, showDensityToggle = false, dense, layout = null,
} = {}) {
  const state = { sortKey: null, sortDir: 1, rows: [...(rows || [])] };
  const compact = dense ?? (globalDensity() === 'compact');

  if (!rows || !rows.length) {
    return h('div', {},
      showDensityToggle && densityToggle(),
      emptyState(empty || { title: 'Nothing here yet' }));
  }

  const tbody = h('tbody');

  function paint() {
    clear(tbody);
    const ordered = [...state.rows];
    if (state.sortKey) {
      const column = columns.find((c) => c.key === state.sortKey);
      const value = column?.sortValue || ((row) => row[state.sortKey]);
      ordered.sort((a, b) => {
        const av = value(a);
        const bv = value(b);
        if (av === bv) return 0;
        if (av === null || av === undefined) return 1;
        if (bv === null || bv === undefined) return -1;
        return (typeof av === 'number' && typeof bv === 'number'
          ? av - bv
          : String(av).localeCompare(String(bv))) * state.sortDir;
      });
    }

    for (const [index, row] of ordered.entries()) {
      const tr = h('tr', {
        dataset: { key: keyFn(row, index) },
        ...(onRowClick ? {
          tabindex: '0',
          role: 'link',
          style: { cursor: 'pointer' },
          onClick: (event) => {
            // Let real links and buttons inside the row win.
            if (event.target.closest('a,button,input,select')) return;
            onRowClick(row);
          },
          onKeydown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onRowClick(row);
            }
          },
        } : {}),
      },
      ...columns.map((column) => h('td', {
        // The column's key as a class, so a phone can lay a card out by what each cell holds.
        class: [column.align === 'right' ? 'num' : column.align === 'center' ? 'center' : null,
          column.key && `cell--${String(column.key).replace(/[^\w-]/g, '')}`],
        // Phones show each row as a card, with this label beside its value — see app.css.
        dataset: { label: typeof column.label === 'string' ? column.label : '' },
      }, column.render ? column.render(row, index) : formatCell(row[column.key]))));
      tbody.append(tr);
    }
  }

  const thead = h('thead',
    h('tr', ...columns.map((column) => {
      if (!column.sortable) {
        return h('th', {
          class: column.align === 'right' ? 'num' : null,
          style: column.width ? { width: column.width } : null,
          scope: 'col',
        }, column.label);
      }
      return h('th', {
        class: column.align === 'right' ? 'num' : null,
        style: column.width ? { width: column.width } : null,
        scope: 'col',
        'aria-sort': 'none',
      },
      h('button', {
        class: 'btn btn--ghost btn--sm',
        type: 'button',
        onClick: (event) => {
          state.sortDir = state.sortKey === column.key ? -state.sortDir : 1;
          state.sortKey = column.key;
          for (const th of thead.querySelectorAll('th')) th.setAttribute('aria-sort', 'none');
          event.target.closest('th').setAttribute('aria-sort', state.sortDir === 1 ? 'ascending' : 'descending');
          paint();
        },
      }, column.label, h('span', { 'aria-hidden': 'true' }, ' ⇅')));
    })));

  paint();

  return h('div', {},
    showDensityToggle && densityToggle(),
    h('div', { class: 'table-wrap' },
      h('table', {
        class: ['table', compact && 'table--compact', layout && `table--${layout}`],
        // Follows the global setting, so the toggle can change it in place — see below.
        dataset: dense === undefined ? { density: 'global' } : null,
      },
        caption && h('caption', { class: 'sr-only' }, caption),
        thead,
        tbody)));
}

function formatCell(value) {
  if (value === null || value === undefined || value === '') return '—';
  return String(value);
}

/** Comfortable / Compact. The preference is global so it holds across every list. */
export function densityToggle() {
  const current = globalDensity();
  // Not on a phone, where every list is a stack of cards and density means nothing (app.css).
  const wrap = h('div', { class: 'toolbar density-toolbar' },
    h('span', { class: 'toolbar__spacer' }),
    h('span', { class: 'small dim' }, t('common.density')),
    h('div', { class: 'density', role: 'group', 'aria-label': t('common.density') },
      ...['comfortable', 'compact'].map((mode) => h('button', {
        type: 'button',
        dataset: { densityMode: mode },
        'aria-pressed': String(current === mode),
        onClick: () => {
          setDensity(mode);
          /*
            Every list on the screen picks the new density up at once, in place.

            This used to fire a hashchange so the router would rebuild the screen, and a
            route change is a new page: it scrolls to the top, and on Admin it also put the
            reader back on the first tab with their filters gone.
          */
          for (const el of document.querySelectorAll('table[data-density="global"]')) {
            el.classList.toggle('table--compact', mode === 'compact');
          }
          for (const button of document.querySelectorAll('.density [data-density-mode]')) {
            button.setAttribute('aria-pressed', String(button.dataset.densityMode === mode));
          }
        },
      }, mode === 'comfortable' ? t('common.densityComfortable') : t('common.densityCompact')))));
  return wrap;
}
