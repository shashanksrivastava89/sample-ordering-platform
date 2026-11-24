/**
 * Combobox — async master-data lookup.
 *
 * Used for products in the line grid, customers in the ship-to block, and people in the
 * "on behalf of" picker. Follows the ARIA combobox pattern: arrows move, Enter picks,
 * Escape closes, and the active option is announced through aria-activedescendant.
 *
 * It never blocks typing. A code can be typed straight in and the request still validates
 * server-side against the master list — the picker is an accelerator, not a gate.
 */

import { h, debounce } from '../dom.js';
import { inr, truncate } from '/shared/format.js';
import { freshnessChip } from './chip.js';
import { t } from '/shared/copy.js';
import { iconButton } from './icons.js';
import { holdBack, isPhone, isTouch } from '../phone.js';

let comboSeq = 0;

/**
 * @param {object} options
 *   value, placeholder, search(query) -> {rows, as_of}, renderOption(row),
 *   optionValue(row), onPick(row), onInput(text), className, ariaLabel, id, disabled,
 *   inGrid (renders the popup wide, for the line grid),
 *   freeText (a value that is not in the list is an answer too: product codes)
 */
export function combobox({
  value = '', placeholder, search, renderOption, optionValue, onPick, onInput,
  className = 'input', ariaLabel, id, disabled = false, inGrid = false, staleAfterDays,
  freeText = false,
}) {
  const uid = `combo-${++comboSeq}`;
  const listId = `${uid}-list`;
  let rows = [];
  let active = -1;
  let open = false;
  let asOf = null;

  const list = h('div', { class: ['combo__list', inGrid && 'combo__list--grid'], id: listId, role: 'listbox', hidden: true });

  const input = h('input', {
    class: className,
    id: id || uid,
    type: 'text',
    role: 'combobox',
    autocomplete: 'off',
    'aria-expanded': 'false',
    'aria-controls': listId,
    'aria-autocomplete': 'list',
    'aria-label': ariaLabel,
    placeholder,
    disabled,
    value,
    onInput: (event) => {
      onInput?.(event.target.value);
      runSearch(event.target.value);
    },
    onFocus: (event) => { if (!sheetMode && event.target.value) runSearch(event.target.value); },
    onKeydown,
    onBlur: () => {
      // Delay so a click on an option lands before the list is torn down.
      setTimeout(() => close(), 160);
    },
  });

  function close() {
    open = false;
    active = -1;
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function paint() {
    list.replaceChildren();
    if (!rows.length) {
      list.append(h('div', { class: 'combo__empty' },
        t('request.productNotFound', { q: truncate(input.value, 24) })));
    } else {
      rows.forEach((row, index) => {
        list.append(h('div', {
          class: 'combo__option',
          id: `${uid}-opt-${index}`,
          role: 'option',
          'aria-selected': String(index === active),
          onMousedown: (event) => { event.preventDefault(); pick(index); },
          onMouseenter: () => { active = index; syncActive(); },
        }, renderOption(row)));
      });
    }
    // Freshness travels with the data: a price is only as good as the last sync.
    if (asOf) {
      list.append(h('div', { class: 'combo__foot' },
        freshnessChip(asOf.synced_at, staleAfterDays),
        h('span', {}, ` ${asOf.active} records`)));
    }
    list.hidden = false;
    open = true;
    input.setAttribute('aria-expanded', 'true');
    syncActive();
  }

  function syncActive() {
    [...list.querySelectorAll('.combo__option')].forEach((el, index) => {
      el.setAttribute('aria-selected', String(index === active));
      if (index === active) {
        input.setAttribute('aria-activedescendant', el.id);
        el.scrollIntoView({ block: 'nearest' });
      }
    });
    if (active < 0) input.removeAttribute('aria-activedescendant');
  }

  function pick(index) {
    const row = rows[index];
    if (!row) return;
    if (optionValue) input.value = optionValue(row);
    close();
    onPick?.(row);
  }

  /*
    What the list on screen answers, and what was last asked.

    Searching waits for a pause in typing, so the list can be for an earlier version of what
    is in the box. Enter then picked from the old list — "1000" chosen when "100045" had been
    typed — and a slow answer to an early keystroke could replace the answer to a later one.
  */
  let rowsFor = null;
  let asked = null;

  async function searchNow(query) {
    asked = query;
    if (!query || query.length < 1) { close(); return; }
    try {
      const result = await search(query);
      if (query !== asked) return; // a later keystroke has asked again
      rows = result.rows || [];
      asOf = result.as_of || null;
      rowsFor = query;
      active = rows.length ? 0 : -1;
      paint();
    } catch {
      close(); // a failed lookup must not block typing the code by hand
    }
  }
  const runSearch = debounce(searchNow, 200);

  function onKeydown(event) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) { runSearch(input.value); return; }
      active = Math.min(active + 1, rows.length - 1);
      syncActive();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      active = Math.max(active - 1, 0);
      syncActive();
    } else if (event.key === 'Enter') {
      if (open && active >= 0) {
        event.preventDefault();
        event.stopPropagation();
        if (rowsFor === input.value) {
          pick(active);
        } else {
          // Typed since the list was drawn: ask about the box as it reads now, then pick.
          const typed = input.value;
          runSearch.cancel();
          void searchNow(typed).then(() => { if (rowsFor === typed && rows.length) pick(0); });
        }
      }
    } else if (event.key === 'Escape') {
      if (open) { event.stopPropagation(); close(); }
    } else if (event.key === 'Tab') {
      close();
    }
  }

  /*
    On a phone the box opens a search of its own.

    Typing into the box in the form put the keyboard over the bottom half of the screen and
    the results in the few lines between the box and the keyboard — on an iPhone 14, one and
    a half customers. So on a phone the box in the form only shows what was chosen, and
    tapping it opens a full-screen search sized to what the keyboard leaves: the search box
    at the top, the results filling the rest, and back to leave everything as it was.
  */
  const sheetMode = isPhone() && isTouch() && !inGrid;
  if (sheetMode) {
    input.readOnly = true;
    input.setAttribute('inputmode', 'none');
    input.setAttribute('aria-haspopup', 'dialog');
    input.classList.add('combo__trigger');
    input.addEventListener('click', () => { if (!input.disabled) openSheet(); });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openSheet(); }
    });
  }

  let sheet = null;

  function openSheet() {
    if (sheet) return;
    const sheetList = h('div', { class: 'combo-sheet__list', id: `${uid}-sheet-list`, role: 'listbox' });
    let sheetRows = [];
    let sheetActive = -1;
    let sheetAsOf = null;
    // What the results on screen answer, and what was last asked (see rowsFor above).
    let shownFor = '';
    let sheetAsked = '';
    let releaseBack = null;

    const query = h('input', {
      class: 'input combo-sheet__input',
      type: 'search',
      role: 'combobox',
      'aria-expanded': 'true',
      'aria-controls': sheetList.id,
      'aria-autocomplete': 'list',
      'aria-label': ariaLabel,
      placeholder: placeholder || t('common.searchPlaceholder'),
      autocomplete: 'off',
      autocorrect: 'off',
      autocapitalize: 'off',
      spellcheck: 'false',
      enterkeyhint: 'search',
      onInput: (event) => sheetSearch(event.target.value),
      onKeydown: (event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          closeSheet();
        } else if (event.key === 'ArrowDown') {
          event.preventDefault();
          sheetActive = Math.min(sheetActive + 1, sheetRows.length - 1);
          paintSheet();
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          sheetActive = Math.max(sheetActive - 1, 0);
          paintSheet();
        } else if (event.key === 'Enter') {
          event.preventDefault();
          const typed = query.value;
          if (typed === shownFor) {
            enter(typed);
          } else {
            sheetSearch.cancel();
            void sheetSearchNow(typed).then(() => { if (shownFor === typed) enter(typed); });
          }
        }
      },
    });

    function option(content, onChoose, index) {
      return h('button', {
        class: 'combo-sheet__option',
        type: 'button',
        role: 'option',
        id: index === undefined ? null : `${uid}-sheet-opt-${index}`,
        'aria-selected': String(index !== undefined && index === sheetActive),
        // Keeps the search box focused through the tap, so the keyboard does not start to
        // drop before the choice lands. The choice itself waits for the click: a finger that
        // drags to scroll the results never produces one, so scrolling cannot pick.
        onMousedown: (event) => event.preventDefault(),
        onClick: () => onChoose(),
      }, content);
    }

    function paintSheet() {
      sheetList.replaceChildren();
      const typed = shownFor.trim();
      if (!typed) {
        sheetList.append(h('p', { class: 'combo-sheet__hint' }, t('phone.pickerPrompt')));
        return;
      }
      if (freeText) {
        sheetList.append(option(
          h('div', { class: 'combo-sheet__typed' }, t('phone.pickerUseTyped', { q: truncate(typed, 40) })),
          () => useTyped(typed)));
      }
      if (!sheetRows.length) {
        sheetList.append(h('p', { class: 'combo-sheet__hint' },
          t('request.productNotFound', { q: truncate(typed, 24) })));
      }
      sheetRows.forEach((row, index) => {
        sheetList.append(option(renderOption(row), () => choose(row), index));
      });
      if (sheetAsOf) {
        sheetList.append(h('div', { class: 'combo__foot' },
          freshnessChip(sheetAsOf.synced_at, staleAfterDays),
          h('span', {}, ` ${sheetAsOf.active} records`)));
      }
      const current = sheetActive >= 0 && sheetList.querySelector(`#${uid}-sheet-opt-${sheetActive}`);
      if (current) query.setAttribute('aria-activedescendant', current.id);
      else query.removeAttribute('aria-activedescendant');
    }

    async function sheetSearchNow(text) {
      sheetAsked = text;
      let found = [];
      let foundAsOf = null;
      if (text.trim()) {
        try {
          const result = await search(text);
          found = result.rows || [];
          foundAsOf = result.as_of || null;
        } catch {
          found = []; // a failed lookup must not block typing the code by hand
        }
      }
      if (text !== sheetAsked) return; // a later keystroke has asked again
      sheetRows = found;
      sheetAsOf = foundAsOf;
      shownFor = text;
      sheetActive = found.length ? 0 : -1;
      paintSheet();
    }
    const sheetSearch = debounce(sheetSearchNow, 200);

    /** Enter, once the results answer what is typed: the first match, or the text itself. */
    function enter(typed) {
      if (!sheet) return;
      if (sheetRows[sheetActive]) choose(sheetRows[sheetActive]);
      else if (freeText && typed.trim()) useTyped(typed.trim());
    }

    function choose(row) {
      if (optionValue) input.value = optionValue(row);
      closeSheet();
      onPick?.(row);
    }

    function useTyped(text) {
      input.value = text;
      closeSheet();
      onInput?.(text);
    }

    function closeSheet() {
      if (!sheet) return;
      sheet.remove();
      sheet = null;
      releaseBack?.();
      if (!document.querySelector('.modal-backdrop, .combo-sheet')) {
        document.documentElement.classList.remove('has-sheet');
      }
      input.focus({ preventScroll: true });
    }

    sheet = h('div', { class: 'combo-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': ariaLabel },
      h('div', { class: 'combo-sheet__bar' },
        iconButton('back', { label: t('common.back'), className: 'combo-sheet__back', onClick: () => closeSheet() }),
        query),
      sheetList);
    paintSheet();
    document.body.append(sheet);
    document.documentElement.classList.add('has-sheet');
    // Inside the tap that opened it, which is what lets a phone bring its keyboard up.
    query.focus();
    releaseBack = holdBack(() => closeSheet());
  }

  const wrap = h('div', { class: ['combo', sheetMode && 'combo--sheet'] }, input, list);
  wrap.input = input;
  wrap.setValue = (next) => { input.value = next ?? ''; };
  return wrap;
}

/** Product picker — code, description and the master price. */
export function productOption(product) {
  return h('div', {},
    h('div', { class: 'combo__option-main' },
      h('span', { class: 'combo__option-code' }, product.product_code),
      h('span', { class: 'nowrap dim' }, inr(product.list_price_inr))),
    h('div', { class: 'combo__option-sub' },
      truncate(product.description, 64),
      product.status !== 'ACTIVE' && ' · deactivated'));
}

export function customerOption(customer) {
  return h('div', {},
    h('div', { class: 'combo__option-main' },
      h('span', { class: 'strong' }, truncate(customer.name, 44)),
      h('span', { class: 'nowrap dim mono' }, customer.customer_code)),
    h('div', { class: 'combo__option-sub' },
      [customer.address?.city, customer.address?.state].filter(Boolean).join(', ') || '—'));
}

/**
 * A person, led by their address.
 *
 * The display name is derived from the address by the matrix importer, so it is a guess —
 * a good one for "Jairaj Ware", a poor one for "L Stacey Joshi". Where somebody is being
 * *picked*, the address is the fact and belongs first; the name stays beside it as the thing
 * a human actually recognises. Once Graph resolves real names this can flip back.
 */
export function userOption(user) {
  return h('div', {},
    h('div', { class: 'combo__option-main' },
      h('span', { class: 'strong' }, user.email),
      h('span', { class: 'nowrap dim small' }, user.function || '')),
    h('div', { class: 'combo__option-sub' }, user.display_name));
}
