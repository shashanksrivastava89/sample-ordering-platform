/**
 * Add / edit one item.
 *
 * The grid used to be edited cell by cell. That is fast once you know it and unforgiving
 * before you do: a line is really one decision — *which product, how many, at what price*
 * — and splitting it across five cells means the rules that tie them together (the master
 * price, the purpose-specific lot and expiry) only speak up after you have moved on.
 * Doing it in one dialog lets the product lookup fill the rest in and lets every field
 * for that item sit together.
 *
 * The product can be found two ways, because people hold products both ways: by catalogue
 * number when they have it in front of them, and by description when they do not.
 *
 * Lot/batch sits with the other four fields rather than below a divider, because it decides
 * which physical stock ships. It is free text, always, on every product and every purpose.
 * That is not a simplification — it is what the data actually supports. Jorja, 25 Aug: "lot
 * number will be different every time, it cannot be updated in master data because it's
 * something related to the inventory we are getting from DC." Gogan: the inventory is
 * replenished every fifteen days, so a lot in a master file is stale before anybody reads
 * it. Offering a list of stale lots and refusing anything outside it was worse than asking.
 *
 * So: type it, paste it from SAP, or write N/A. Leading zeros survive — the field is text
 * and never meets a number parser.
 */

import { h, clear, mount, enableDatePicker } from '../dom.js';
import { t } from '/shared/copy.js';
import { isLineFieldRequired } from '../template-view.js';
import { inr, toNumber, round2, dateInput } from '/shared/format.js';
import { api } from '../api.js';
import { combobox, productOption } from './combobox.js';
import { dialogFrame } from './modal.js';
import { isTouch } from '../phone.js';

/**
 * @param {object} options
 *   line: the line being edited, or null to add a new one
 *   index: zero-based position, for the title
 *   columns: visible line columns for this purpose
 *   staleAfterDays
 *   onSave(line, { addAnother }): called with the completed line
 * @returns {{close: () => void}}
 */
export function openLineEditor({ line, index, columns, requirements, staleAfterDays, onSave }) {
  const isNew = !line;
  const draft = {
    id: line?.id ?? null,
    product_code: line?.product_code ?? '',
    description: line?.description ?? '',
    qty: line?.qty ?? null,
    unit_price_inr: line?.unit_price_inr ?? null,
    line_attrs: { ...(line?.line_attrs || {}) },
  };

  /**
   * The line's other attributes — mfg date, expiry, pack size — for the purposes that ask
   * for them. Lot has its own place above; it is not an occasional extra.
   */
  const extraColumns = columns.filter((c) => c.attr && c.key !== 'lot_number');

  /**
   * How a per-item label reads: an asterisk, or "(optional)".
   *
   * Every one of these said "(optional)" until 8 Sep, whatever the purpose asked for, so NIB
   * demanded a lot number and an expiry while the dialog promised neither was needed — and
   * the requester found out from the checklist after saving. The header fields have painted
   * this correctly all along; this is the same answer from the same source.
   */
  const labelFor = (column, labelKey) => h('label', { class: 'label', for: `line-${column.key}` },
    t(labelKey || column.labelKey),
    isLineFieldRequired(column, requirements)
      ? h('span', { class: 'label__req', 'aria-hidden': 'true' }, '*')
      : h('span', { class: 'label__opt' }, ` (${t('common.optional')})`));

  let masterPrice = null;
  /** Lots on file for the chosen product. Empty means "not lot tracked". */
  const valueEl = h('strong', { class: 'tnum' }, inr(null));
  const priceNote = h('p', { class: 'help' }, '');
  const errorEl = h('p', { class: 'field-error', role: 'alert', hidden: true });

  let descriptionBox;
  let priceInput;

  function recompute() {
    const qty = toNumber(draft.qty);
    const price = toNumber(draft.unit_price_inr);
    valueEl.textContent = qty === null || price === null ? inr(null) : inr(round2(qty * price));

    if (masterPrice === null || price === null) {
      priceNote.textContent = t('request.priceFromMaster');
      priceNote.classList.remove('field-warn');
      return;
    }
    // Say it here rather than after submit: a hand-typed price is allowed, and approvers
    // are told about it, but the requester should know that before it goes.
    if (round2(price) !== round2(masterPrice)) {
      priceNote.textContent = `${t('request.priceTyped')} · ${t('request.priceFromMaster')}: ${inr(masterPrice)}`;
      priceNote.classList.add('field-warn');
    } else {
      priceNote.textContent = `${t('request.priceFromMaster')} · ${inr(masterPrice)}`;
      priceNote.classList.remove('field-warn');
    }
  }

  /** Fill everything a chosen product decides, without clobbering a deliberate override. */
  function applyProduct(product) {
    draft.product_code = product.product_code;
    masterPrice = product.list_price_inr;

    draft.description = product.description || '';
    descriptionBox?.setValue(draft.description);

    if (toNumber(draft.unit_price_inr) === null) {
      draft.unit_price_inr = product.list_price_inr;
      if (priceInput) priceInput.value = product.list_price_inr ?? '';
    }

    // A typed lot survives a change of product. It used to be deleted, on the reasoning that
    // a lot belongs to a product — but the lot comes off the physical box in front of the
    // person, and silently clearing what they typed is how a request goes out with no lot at
    // all. If it is wrong they can see it and change it.
    paintLot();

    errorEl.hidden = true;
    recompute();
  }

  // --- lot / batch -----------------------------------------------------------

  const lotHost = h('div', { class: 'field field--third', dataset: { anchor: 'field:lot_number' } });

  /** One shape: a text box. Typed, pasted, or "N/A" — all three are answers. */
  function paintLot() {
    clear(lotHost);
    const id = 'line-lot_number';
    mount(lotHost,
      labelFor({ key: 'lot_number' }, 'request.lotNumber'),
      h('input', {
        class: 'input',
        id,
        type: 'text',
        // Never type="number": a lot like 0061750 loses its zeros the moment a browser
        // treats it as a quantity, and Nikita copies these straight out of SAP.
        inputmode: 'text',
        value: draft.line_attrs.lot_number || '',
        placeholder: t('request.lotPlaceholder'),
        maxlength: 40,
        autocomplete: 'off',
        onInput: (event) => { draft.line_attrs.lot_number = event.target.value; },
      }),
      h('p', { class: 'help' }, t('request.lotHint')));
  }

  // --- product, by code or by description -----------------------------------

  const codeBox = combobox({
    value: draft.product_code,
    ariaLabel: t('request.productCode'),
    placeholder: t('request.productSearchAny'),
    staleAfterDays,
    search: (query) => api.searchProducts({ q: query, limit: 12 }),
    renderOption: productOption,
    optionValue: (product) => product.product_code,
    // A code can be typed straight in; the picker is an accelerator, not a gate.
    freeText: true,
    onInput: (value) => { draft.product_code = value; masterPrice = null; recompute(); },
    onPick: applyProduct,
  });

  descriptionBox = combobox({
    value: draft.description,
    ariaLabel: t('request.description'),
    placeholder: t('request.descriptionSearch'),
    staleAfterDays,
    // Same master list, same endpoint — it already matches on code *and* description, so
    // typing "ddPCR assay" finds the product just as a catalogue number does.
    search: (query) => api.searchProducts({ q: query, limit: 12 }),
    renderOption: productOption,
    optionValue: (product) => product.description,
    freeText: true,
    onInput: (value) => { draft.description = value; },
    onPick: (product) => {
      applyProduct(product);
      codeBox.setValue(product.product_code);
    },
  });

  // --- quantity and price ----------------------------------------------------

  const qtyInput = h('input', {
    class: 'input', type: 'text', inputmode: 'decimal', autocomplete: 'off', enterkeyhint: 'next',
    id: 'line-qty', value: draft.qty ?? '',
    onInput: (event) => { draft.qty = toNumber(event.target.value); recompute(); },
  });

  priceInput = h('input', {
    class: 'input', type: 'text', inputmode: 'decimal', autocomplete: 'off', enterkeyhint: 'next',
    id: 'line-price', value: draft.unit_price_inr ?? '',
    onInput: (event) => { draft.unit_price_inr = toNumber(event.target.value); recompute(); },
  });

  function extraField(column) {
    const id = `line-${column.key}`;
    const raw = draft.line_attrs[column.key] ?? '';
    const isDate = column.type === 'date';
    const input = h('input', {
      class: 'input', id, autocomplete: 'off',
      type: isDate ? 'date' : 'text',
      maxlength: column.maxLength || null,
      // A date input silently shows nothing unless its value is exactly yyyy-mm-dd.
      value: isDate ? dateInput(raw) : raw,
      onInput: (event) => { draft.line_attrs[column.key] = event.target.value; },
    });
    if (isDate) enableDatePicker(input);

    return h('div', { class: 'field field--third' }, labelFor(column), input);
  }

  // --- assembly --------------------------------------------------------------

  const body = h('div', {},
    h('div', { class: 'form-grid' },
      h('div', { class: 'field field--half' },
        h('label', { class: 'label', for: 'line-code' }, t('request.productCode')),
        codeBox,
        h('p', { class: 'help' }, t('request.findEitherWay'))),
      h('div', { class: 'field field--half' },
        h('label', { class: 'label', for: 'line-desc' }, t('request.description')),
        descriptionBox)),

    // Quantity and price side by side even on a phone: two short numbers, one decision.
    h('div', { class: 'form-grid line-editor__nums' },
      h('div', { class: 'field field--third' },
        h('label', { class: 'label', for: 'line-qty' }, t('request.quantity')),
        qtyInput),
      h('div', { class: 'field field--third' },
        h('label', { class: 'label', for: 'line-price' }, t('request.unitPrice')),
        priceInput,
        priceNote),
      h('div', { class: 'field field--third' },
        h('label', { class: 'label' }, t('request.extPrice')),
        h('div', { class: 'line-editor__value' }, valueEl))),

    // Lot sits with the fields that decide what ships, not below a divider with the
    // occasional purpose-specific extras.
    h('div', { class: 'form-grid' }, lotHost),

    extraColumns.length > 0 && h('div', {},
      h('div', { class: 'label', style: { marginTop: 'var(--s-2)' } }, t('request.itemDetails')),
      h('div', { class: 'form-grid' }, ...extraColumns.map(extraField))),

    errorEl);

  codeBox.input.id = 'line-code';
  descriptionBox.input.id = 'line-desc';

  // An existing line already names a product; its master price is fetched so the typed-price
  // mark is right without waiting for the requester to touch the field.
  if (draft.product_code) {
    api.searchProducts({ q: draft.product_code, limit: 4 })
      .then((rows) => {
        const match = rows.find((row) => row.product_code === draft.product_code);
        if (!match) return;
        masterPrice = match.list_price_inr;
        recompute();
      })
      .catch(() => { /* the typed value stands; the server still validates it */ });
  }
  paintLot();
  recompute();

  // --- the dialog ------------------------------------------------------------

  const foot = h('div', { class: 'modal__foot' },
    h('button', {
      class: 'btn btn--ghost modal__dismiss', type: 'button', onClick: () => close(),
    }, t('common.cancel')),
    isNew && h('button', {
      class: 'btn', type: 'button', onClick: () => commit({ addAnother: true }),
    }, t('request.saveAndAdd')),
    h('button', {
      class: 'btn btn--primary', type: 'button', onClick: () => commit({ addAnother: false }),
    }, isNew ? t('request.addLine') : t('common.save')));

  function fail(message) {
    errorEl.textContent = message;
    errorEl.hidden = false;
  }

  /**
   * Only the checks that stop a *nonsense* line getting into the grid. Everything else —
   * whether the code resolves, whether a purpose needs a lot number — is the server's
   * answer, shown in the checklist once the draft saves.
   */
  function commit({ addAnother }) {
    if (!String(draft.product_code || '').trim() && !String(draft.description || '').trim()) {
      fail(t('validation.lineNeedsSomething'));
      codeBox.input.focus();
      return;
    }
    const qty = toNumber(draft.qty);
    if (qty !== null && qty <= 0) {
      fail(t('validation.mustBePositive', { field: t('request.quantity') }));
      qtyInput.focus();
      return;
    }
    onSave({ ...draft, line_attrs: { ...draft.line_attrs } }, { addAnother });

    if (!addAnother) { close(); return; }

    // Keep the dialog open for the next one, cleared and back at the top.
    draft.id = null;
    draft.product_code = '';
    draft.description = '';
    draft.qty = null;
    draft.unit_price_inr = null;
    draft.line_attrs = {};
    masterPrice = null;
    paintLot();
    codeBox.setValue('');
    descriptionBox.setValue('');
    qtyInput.value = '';
    priceInput.value = '';
    for (const input of dialog.querySelectorAll('.form-grid input')) {
      if (!['line-code', 'line-desc', 'line-qty', 'line-price'].includes(input.id)) input.value = '';
    }
    errorEl.hidden = true;
    recompute();
    codeBox.input.focus();
  }

  /*
    Enter commits the item at a desk, where it is the natural end of typing a quantity.
    On a phone the same key is the keyboard's "next", and committing on it would close the
    dialog under somebody's thumb halfway through — so there it moves to the next box, and
    the last box lets the keyboard go.
  */
  function onKeydown(event) {
    if (event.key !== 'Enter' || event.target.getAttribute('aria-expanded') === 'true') return;
    if (event.target.tagName === 'TEXTAREA' || event.target.tagName === 'BUTTON') return;
    event.preventDefault();
    if (!isTouch()) { commit({ addAnother: false }); return; }
    const boxes = [...frame.node.querySelectorAll('.modal__body input:not([readonly]):not([type=hidden])')];
    const next = boxes[boxes.indexOf(event.target) + 1];
    if (next) next.focus(); else event.target.blur();
  }

  const frame = dialogFrame({
    title: isNew ? t('request.addLine') : t('request.editLine', { n: index + 1 }),
    body,
    foot,
    wide: true,
    full: true,
    className: 'line-editor',
    // At a desk the product box is where every item starts. On a phone it waits to be
    // tapped, so the keyboard does not arrive before the dialog has been seen.
    initialFocus: isTouch() ? null : codeBox.input,
    onClose: () => document.removeEventListener('keydown', onKeydown, true),
  });
  const dialog = frame.node;
  const close = () => frame.close();
  document.addEventListener('keydown', onKeydown, true);

  return { close };
}
