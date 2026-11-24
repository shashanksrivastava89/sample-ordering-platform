/**
 * The items list.
 *
 * Two modes, chosen deliberately rather than guessed at.
 *
 * **Panel** is the default and the right one for entering an item: a product is one
 * decision — which product, how many, at what price, from which lot — and the dialog keeps
 * the rules that tie those together in one place. It is also the only place the product
 * itself can be changed, because changing it cascades into the price and the lot list.
 *
 * **Grid** is for afterwards. Ten items entered through the dialog then need a quantity
 * nudged and a lot corrected, and confirming a panel ten times to do that is a poor trade.
 * Here the cells that are safe to change in place — quantity, price, lot, and the
 * purpose-specific extras — become inputs, and a row is added without leaving the table.
 *
 * The mode is explicit and remembered, so within a mode every row behaves the same way. A
 * row that is sometimes typed into and sometimes clicked through is a row nobody trusts;
 * a row that is always one or the other, with a visible switch between them, is fine.
 *
 * What the grid owns in both modes is the *reading* job — a per-row validity mark so a long
 * list can be scanned for problems without opening anything, a density toggle, sticky
 * headers, and the running total.
 */

import { h, clear, enableDatePicker, keepingPlace } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import {
  inr, toNumber, round2, qty as fmtQty, date, dateInput,
} from '/shared/format.js';
import { setDensity, density as globalDensity, gridMode, setGridMode } from '../store.js';
import { openLineEditor } from './line-editor.js';
import { emptyState } from './empty-state.js';
import { iconButton } from './icons.js';
import { confirmAction } from './modal.js';
import { isTouch } from '../phone.js';

/**
 * @param {object} options
 *   columns: visible line columns from the template
 *   lines: current model
 *   validation: server line states
 *   onChange(lines): called after any edit
 *   staleAfterDays
 */
export function lineGrid({ columns, requirements, lines, validation, onChange, staleAfterDays }) {
  const model = lines.map((line) => ({ ...line, line_attrs: { ...(line.line_attrs || {}) } }));
  const compact = globalDensity() === 'compact';
  let lineStates = validation?.lines || [];
  /*
    A phone gets the panel, whatever was remembered.

    The grid mode is a desk tool: a row of inputs is quick when there is a keyboard and a
    screen wide enough to see the whole line. At 375px there is neither, and a table of text
    boxes becomes something to scroll sideways through. The panel is one item on one screen,
    which is what a rep standing in a customer's lab can actually use.
  */
  const phone = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 760px)').matches;
  let mode = phone ? 'panel' : gridMode();

  const tbody = h('tbody');
  // Lives outside paint() so switching mode updates it rather than leaving the old
  // instruction sitting above a grid that no longer behaves that way.
  const modeHint = h('span', { class: 'dim small linegrid-modes' });
  const totalCell = h('td', { class: 'num' });
  const body = h('div');
  let grid;

  const ext = (line) => {
    const q = toNumber(line.qty);
    const p = toNumber(line.unit_price_inr);
    return q === null || p === null ? null : round2(q * p);
  };
  const total = () => round2(model.reduce((sum, line) => sum + (ext(line) || 0), 0));

  const notify = () => onChange?.(model);

  // --- editing, one item at a time ------------------------------------------

  function edit(index) {
    openLineEditor({
      line: model[index],
      index,
      columns,
      requirements,
      staleAfterDays,
      onSave: (next) => {
        model[index] = { ...model[index], ...next };
        paint();
        notify();
      },
    });
  }

  function add() {
    openLineEditor({
      line: null,
      index: model.length,
      columns,
      requirements,
      staleAfterDays,
      onSave: (next, { addAnother }) => {
        model.push(next);
        paint();
        notify();
        void addAnother; // the dialog stays open and calls back again
      },
    });
  }

  /*
    On a touch screen, asked first. The remove button sits at the corner of a card a thumb is
    scrolling past, and an item lost to a stray tap is a product, a quantity and a lot number
    to find and type again. With a mouse it stays one click, as it always was.
  */
  async function remove(index) {
    if (isTouch()) {
      const line = model[index];
      const yes = await confirmAction({
        title: t('request.removeLine', { n: index + 1 }),
        body: [line?.product_code, line?.description].filter(Boolean).join(' · ') || null,
        confirmLabel: t('common.remove'),
        tone: 'bad',
      });
      if (!yes) return;
    }
    model.splice(index, 1);
    paint();
    notify();
  }

  // --- painting ---------------------------------------------------------------

  /**
   * Three states, not two. An empty list is neither complete nor broken, and a row the
   * server has not answered on yet is neutral rather than optimistic.
   */
  function rowMark(index) {
    const state = lineStates[index];
    if (!state) return { glyph: '·', tone: 'empty', label: t('a11y.rowChecking', { n: index + 1 }) };
    return state.valid
      ? { glyph: '✓', tone: 'ok', label: t('a11y.rowValid', { n: index + 1 }) }
      : { glyph: '✕', tone: 'bad', label: t('a11y.rowInvalid', { n: index + 1 }) };
  }

  const extraColumns = columns.filter((c) => c.attr);

  // --- inline cells ----------------------------------------------------------

  /** Commit a change from an inline cell: update the model, repaint totals, save. */
  function change(index, apply) {
    apply(model[index]);
    const line = model[index];
    const value = ext(line);
    const cell = tbody.rows[index]?.querySelector('.cell-ext');
    if (cell) cell.textContent = inr(value);
    totalCell.replaceChildren(
      h('span', { class: 'strong' }, inr(total())),
      h('span', { class: 'dim small' }, ` · ${tn('request.lineCount', model.length)}`)
    );
    notify();
  }

  function numberCell(index, key, value) {
    return h('input', {
      class: 'input input--sm input--cell', autocomplete: 'off',
      type: 'text',
      inputmode: 'decimal',
      value: value ?? '',
      'aria-label': `${t(key === 'qty' ? 'request.quantity' : 'request.unitPrice')} ${index + 1}`,
      onChange: (event) => change(index, (line) => {
        line[key] = toNumber(event.target.value);
        // Typing over the master price makes it a hand-entered one, and the flag that
        // tells approvers so has to follow. The server derives this too; doing it here
        // keeps the mark honest before the next save comes back.
        if (key === 'unit_price_inr') line.price_source = 'USER';
      }),
    });
  }

  function attrCell(index, column, line) {
    const raw = line.line_attrs?.[column.key] ?? '';
    const isDate = column.type === 'date';
    const input = h('input', {
      class: 'input input--sm input--cell', autocomplete: 'off',
      type: isDate ? 'date' : 'text',
      maxlength: column.maxLength || null,
      value: isDate ? dateInput(raw) : raw,
      'aria-label': `${t(column.labelKey)} ${index + 1}`,
      onChange: (event) => change(index, (l) => { l.line_attrs[column.key] = event.target.value; }),
    });
    if (isDate) enableDatePicker(input);
    return input;
  }

  function paintRows() {
    clear(tbody);

    const inline = mode === 'grid';

    model.forEach((line, index) => {
      const mark = rowMark(index);
      const row = h('tr', inline ? {} : {
        tabindex: '0',
        role: 'button',
        'aria-label': t('request.editLine', { n: index + 1 }),
        style: { cursor: 'pointer' },
        onClick: (event) => {
          if (event.target.closest('button')) return;
          edit(index);
        },
        onKeydown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); edit(index); }
        },
      },
      // The data-labels are for phones, where each row is drawn as a card — see app.css.
      h('td', { class: 'rowstate', dataset: { label: '' } },
        h('span', { class: `rowglyph rowglyph--${mark.tone}`, role: 'img', 'aria-label': mark.label },
          mark.glyph)),
      h('td', { class: 'rowno', dataset: { label: '' } }, String(index + 1)),
      // The product itself is never edited in the grid: changing it cascades into the
      // price and the lot list, which is exactly what the panel is for. It opens one.
      h('td', { class: 'nowrap strong cell-product', dataset: { label: '' } },
        inline
          ? h('button', {
            class: 'btn btn--ghost btn--sm',
            type: 'button',
            title: t('request.editLine', { n: index + 1 }),
            onClick: () => edit(index),
          }, line.product_code || '—')
          : (line.product_code || '—')),
      h('td', { class: 'cell-description', dataset: { label: '' } },
        line.description || h('span', { class: 'dim' }, '—')),
      // A phone's version of the three number cells: "3 × ₹31,785.00" and the value, on one
      // line. Only in panel mode, which is the only mode a phone has; app.css shows it there.
      !inline && h('td', { class: 'cell-sum phone-only', dataset: { label: '' } },
        h('span', { class: 'dim tnum' },
          `${line.qty === null || line.qty === undefined ? '—' : fmtQty(line.qty)} × ${inr(line.unit_price_inr)}`,
          // The same mark the desk shows on a price typed over the master's.
          line.price_source === 'USER'
            && h('span', { title: t('request.priceTyped'), style: { color: 'var(--status-warning)' } }, ' ✎')),
        h('strong', { class: 'tnum' }, inr(ext(line)))),
      ...extraColumns.map((column) => h('td', { class: 'dim', dataset: { label: t(column.labelKey) } },
        inline
          ? attrCell(index, column, line)
          : (column.type === 'date'
            ? (line.line_attrs?.[column.key] ? date(line.line_attrs[column.key]) : '—')
            : (line.line_attrs?.[column.key] || '—')))),
      h('td', { class: 'num', dataset: { label: t('request.quantity') } },
        inline
          ? numberCell(index, 'qty', line.qty)
          : (line.qty === null || line.qty === undefined ? '—' : fmtQty(line.qty))),
      h('td', { class: 'num nowrap', dataset: { label: t('request.unitPrice') } },
        inline
          ? numberCell(index, 'unit_price_inr', line.unit_price_inr)
          : [
            inr(line.unit_price_inr),
            line.price_source === 'USER'
              && h('span', { title: t('request.priceTyped'), style: { color: 'var(--status-warning)' } }, ' ✎'),
          ]),
      h('td', { class: 'num strong nowrap cell-ext', dataset: { label: t('request.extPrice') } }, inr(ext(line))),
      h('td', { class: 'rowdel', dataset: { label: '' } },
        iconButton('trash', {
          label: t('request.removeLine', { n: index + 1 }),
          size: 18,
          onClick: (event) => { event.stopPropagation(); void remove(index); },
        })));

      tbody.append(row);
    });

    totalCell.replaceChildren(
      h('span', { class: 'strong' }, inr(total())),
      h('span', { class: 'dim small' }, ` · ${tn('request.lineCount', model.length)}`)
    );
  }

  // Adding, editing or removing an item redraws the table; the page keeps its place.
  function paint() {
    keepingPlace(body, paintTable);
  }

  function paintTable() {
    modeHint.textContent = mode === 'grid'
      ? t('request.gridModeInlineHint')
      : t('request.addLineHint');
    clear(body);

    if (!model.length) {
      body.append(emptyState({
        glyph: '▤',
        title: t('request.emptyGridTitle'),
        body: t('request.emptyGridBody'),
        action: { label: t('request.addLine'), onClick: add },
      }));
      return;
    }

    const head = h('thead',
      h('tr',
        h('th', { scope: 'col', class: 'rowstate' }, h('span', { class: 'sr-only' }, 'Row status')),
        h('th', { scope: 'col' }, t('request.lineNo')),
        h('th', { scope: 'col' }, t('request.productCode')),
        h('th', { scope: 'col' }, t('request.description')),
        ...extraColumns.map((column) => h('th', { scope: 'col' }, t(column.labelKey))),
        h('th', { scope: 'col', class: 'num' }, t('request.quantity')),
        h('th', { scope: 'col', class: 'num' }, t('request.unitPrice')),
        h('th', { scope: 'col', class: 'num' }, t('request.extPrice')),
        h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, t('common.remove')))));

    const foot = h('tfoot',
      h('tr',
        h('td', { colspan: String(4 + extraColumns.length + 2) },
          h('button', { class: 'btn btn--sm', type: 'button', onClick: add }, `+ ${t('request.addLine')}`)),
        totalCell,
        h('td')));

    grid = h('table', { class: ['linegrid', compact && 'linegrid--compact'] }, head, tbody, foot);
    paintRows();
    body.append(h('div', { class: 'linegrid-wrap' }, grid));
  }

  /** Apply fresh server validation without rebuilding rows the user may be reading. */
  function applyValidation(next) {
    lineStates = next?.lines || [];
    // Marks update in place. Nothing in a row's shape depends on the validation result any
    // more — the lot picker used to, and it is a plain text box now — so the grid never has
    // to be rebuilt under somebody who is reading it.
    [...tbody.rows].forEach((row, index) => {
      const mark = rowMark(index);
      const glyph = row.querySelector('.rowglyph');
      if (!glyph) return;
      glyph.textContent = mark.glyph;
      glyph.className = `rowglyph rowglyph--${mark.tone}`;
      glyph.setAttribute('aria-label', mark.label);
    });
  }

  paint();

  const wrap = h('div', { dataset: { anchor: 'lines' } },
    h('div', { class: 'toolbar' },
      h('h2', { style: { fontSize: 'var(--fs-2)' } }, t('request.sectionLines')),
      h('span', { class: 'toolbar__spacer' }),
      modeHint,
      // Two modes, named for what they do rather than what they are.
      // Desk controls: a phone always gets the panel, so both toggles hide there (app.css).
      h('div', { class: 'density linegrid-modes', role: 'group', 'aria-label': t('request.gridModeLabel') },
        ...[['panel', 'request.gridModePanel'], ['grid', 'request.gridModeInline']].map(([id, key]) =>
          h('button', {
            type: 'button',
            'aria-pressed': String(mode === id),
            onClick: (event) => {
              mode = id;
              setGridMode(id);
              for (const button of event.target.parentElement.children) {
                button.setAttribute('aria-pressed', String(button === event.target));
              }
              paint();
            },
          }, t(key)))),
      h('div', { class: 'density linegrid-modes', role: 'group', 'aria-label': t('common.density') },
        ...['comfortable', 'compact'].map((mode) => h('button', {
          type: 'button',
          'aria-pressed': String((compact ? 'compact' : 'comfortable') === mode),
          onClick: (event) => {
            setDensity(mode);
            grid?.classList.toggle('linegrid--compact', mode === 'compact');
            for (const button of event.target.parentElement.children) {
              button.setAttribute('aria-pressed', String(button === event.target));
            }
          },
        }, mode === 'comfortable' ? t('common.densityComfortable') : t('common.densityCompact')))),
      h('button', { class: 'btn btn--sm btn--primary', type: 'button', onClick: add },
        `+ ${t('request.addLine')}`)),
    body);

  wrap.applyValidation = applyValidation;
  wrap.getLines = () => model;
  /** The checklist rail jumps here; open the item it is complaining about. */
  wrap.focusField = (rowIndex) => {
    if (!model[rowIndex]) return false;
    edit(rowIndex);
    return true;
  };
  return wrap;
}

/** Read-only line table for the review card, tracker and print view. */
export function lineTable(model) {
  const extraColumns = model.extra_columns || [];
  return h('div', { class: 'table-wrap' },
    h('table', { class: 'table lines-table' },
      h('thead',
        h('tr',
          h('th', { scope: 'col', style: { width: '34px' } }, '#'),
          h('th', { scope: 'col' }, t('request.productCode')),
          h('th', { scope: 'col' }, t('request.description')),
          ...extraColumns.map((column) => h('th', { scope: 'col' }, t(column.labelKey))),
          h('th', { scope: 'col', class: 'num' }, t('request.quantity')),
          h('th', { scope: 'col', class: 'num' }, t('request.unitPrice')),
          h('th', { scope: 'col', class: 'num' }, t('request.extPrice')))),
      // The data-labels are for phones, where each line is drawn as a card — see app.css.
      h('tbody', ...model.lines.map((line) => h('tr',
        h('td', { class: 'dim line-n', dataset: { label: '' } }, String(line.n)),
        h('td', { class: 'strong nowrap', dataset: { label: t('request.productCode') } },
          line.product_code,
          line.master_status && line.master_status !== 'ACTIVE'
            && h('span', { title: t('request.deactivatedProduct'), style: { color: 'var(--status-warning)' } }, ' ⚠')),
        h('td', { dataset: { label: '' } }, line.description),
        ...extraColumns.map((column) => {
          const attr = (line.attrs || []).find((a) => a.key === column.key);
          return h('td', { dataset: { label: t(column.labelKey) } }, attr?.value ?? '—');
        }),
        h('td', { class: 'num', dataset: { label: t('request.quantity') } }, fmtQty(line.qty)),
        h('td', { class: 'num nowrap', dataset: { label: t('request.unitPrice') } },
          inr(line.unit_price_inr),
          line.price_source === 'USER'
            && h('span', { title: t('request.priceTyped'), style: { color: 'var(--status-warning)' } }, ' ✎')),
        h('td', { class: 'num strong nowrap', dataset: { label: t('request.extPrice') } }, inr(line.ext_price_inr)),
        // A phone's version of the three number cells, on one line (app.css).
        h('td', { class: 'cell-sum phone-only', dataset: { label: '' } },
          h('span', { class: 'dim tnum' }, `${fmtQty(line.qty)} × ${inr(line.unit_price_inr)}`),
          h('strong', { class: 'tnum' }, inr(line.ext_price_inr)))))),
      h('tfoot',
        h('tr',
          h('td', { colspan: String(3 + extraColumns.length + 2), class: 'dim' },
            tn('request.lineCount', model.totals.line_count)),
          h('td', { class: 'num strong' }, inr(model.totals.inr))))));
}
