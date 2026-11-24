/**
 * Field — renders one header field from its template definition.
 *
 * The template describes the field, the server describes its validity, and this renders
 * both. Labels come from copy keys, never literals, and the error text is whatever the
 * server's validation produced, so a rule and its message can never disagree.
 */

import { h, clear, mount, enableDatePicker } from '../dom.js';
import { t, has } from '/shared/copy.js';
import { dateInput } from '/shared/format.js';

/**
 * What to tell the browser about filling this field in.
 *
 * `off` is the honest answer for all of them, and it is respected for most field types.
 * Address-shaped fields are the exception — Chrome weighs its own heuristics above `off`
 * there — so those get an unrecognised token instead. An unknown autocomplete value makes
 * the browser treat the field as having no known semantic meaning, which is precisely the
 * claim being made: this box holds a customer's delivery address from the master data, and
 * the person typing has no interest in saving it to their own profile.
 *
 * This is a request, not a guarantee. Browsers are free to ignore all of it, and a user who
 * has already saved an address for this origin may still be offered it once.
 */
const ADDRESS_SHAPED = new Set([
  'address', 'city', 'state', 'postal_code', 'ship_to_name',
  'contact_person', 'contact_phone',
]);

function autocompleteFor(def) {
  if (ADDRESS_SHAPED.has(def.key)) return `nvf-${def.key}-no-autofill`;
  return 'off';
}

/*
  Which keyboard a box needs.

  On a phone the keyboard is half the screen, so the right one matters: a phone number gets
  the dial pad — twelve big keys — instead of a full keyboard, and a reference number gets
  no autocorrect, which otherwise "fixes" INV2231 into a word. Names start with capitals.
*/
const KEYBOARD = {
  contact_phone: { type: 'tel', inputmode: 'tel' },
  contact_person: { autocapitalize: 'words' },
  function: { autocapitalize: 'words' },
  postal_code: { inputmode: 'numeric' },
  case_number: { autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false' },
  original_invoice_number: { autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false' },
};

function messageFor(state) {
  if (!state) return null;
  if (state.message) return state.message;
  if (!state.messageKey) return null;

  const vars = { ...(state.messageVars || {}) };
  // A field state carries its own `labelKey` but not always a `messageVars.field`, so
  // fall back to it — otherwise "{field} is needed" renders with the braces showing.
  if (!vars.field && state.labelKey) vars.field = state.labelKey;
  // Message variables carry copy keys (a field's own label); resolve them first.
  if (vars.field && String(vars.field).includes('.')) vars.field = t(vars.field);
  return t(state.messageKey, vars);
}

/**
 * @param {object} def   template field definition
 * @param {object} options {value, state, onInput, onChange, disabled, readOnly, id, control}
 *   readOnly — shown and selectable, never typed: the value comes from somewhere else.
 */
export function field(def, {
  value, state, onInput, onChange, disabled = false, readOnly = false, id, control, hint,
} = {}) {
  const fieldId = id || `f-${def.key}`;
  const errorId = `${fieldId}-error`;
  const helpId = `${fieldId}-help`;
  const message = state?.state === 'error' ? messageFor(state) : null;
  /*
    A hint only where there is one to give.

    `helpKey` comes off the form template, which is data and can outlive the copy it names —
    that is how "fields.remarksHint" ended up in a placeholder on UAT. A humanised fallback
    would be no better here: "Remarks hint" is not help. Better to say nothing.
  */
  const help = hint || (def.helpKey && has(def.helpKey) ? t(def.helpKey) : null);

  /*
    Where the hint lives.

    Inside the box, as its placeholder, for anything you type into: the hint is read at the
    moment the eye lands in the box, and it is gone the moment there is an answer in there,
    which is when it has done its job. Beneath the box only where a placeholder cannot exist —
    a select, a date, a picker — so nothing loses its hint for want of somewhere to put it.

    Screen readers get it either way, from `aria-describedby`, so the hint moving into the
    box takes nothing away from somebody who never sees the box.
  */
  const typed = !control && ['text', 'textarea', 'number'].includes(def.type || 'text');
  const hintAsPlaceholder = typed && Boolean(help);

  const described = [help && helpId, message && errorId].filter(Boolean).join(' ') || null;

  const shared = {
    id: fieldId,
    // Deliberately not the bare field key.
    //
    // Nothing here is ever submitted as a form — every write goes through fetch — so the
    // name attribute has no job except to be read by the browser, and a field called
    // "address" or "postal_code" is exactly what Chrome pattern-matches to decide it has
    // found a postal address. It then offers to save or update one every time somebody
    // fills a ship-to, which is noise: these are a customer's addresses out of SAP, not
    // the user's own. Prefixing the name breaks that heuristic; the semantic key stays
    // available on data-field for debugging and for the anchor lookups.
    name: `nvf-${def.key}`,
    autocomplete: autocompleteFor(def),
    disabled,
    readonly: readOnly || null,
    'aria-invalid': message ? 'true' : null,
    'aria-describedby': described,
    maxlength: def.maxLength || null,
  };

  let input;
  if (control) {
    input = control({ ...shared, value });
  } else if (def.type === 'textarea') {
    input = h('textarea', {
      ...shared,
      class: 'textarea',
      placeholder: hintAsPlaceholder ? help : null,
      // A value from the master is read, not written: two lines hold an address.
      rows: readOnly ? 2 : (def.rows || 3),
      onInput: (e) => onInput?.(e.target.value),
      onChange: (e) => onChange?.(e.target.value),
    }, value ?? '');
  } else if (def.type === 'select') {
    input = h('select', {
      ...shared,
      class: 'select',
      onChange: (e) => { onInput?.(e.target.value); onChange?.(e.target.value); },
    },
    h('option', { value: '' }, `— ${t('common.notSet')} —`),
    ...(def.options || []).map((option) => h('option', {
      value: option,
      selected: String(value ?? '') === String(option),
    }, option)));
  } else {
    const keyboard = KEYBOARD[def.key] || {};
    input = h('input', {
      ...shared,
      class: 'input',
      placeholder: hintAsPlaceholder ? help : null,
      type: def.type === 'date' ? 'date' : def.type === 'number' ? 'number' : (keyboard.type || 'text'),
      inputmode: keyboard.inputmode || null,
      autocapitalize: keyboard.autocapitalize || null,
      autocorrect: keyboard.autocorrect || null,
      spellcheck: keyboard.spellcheck || null,
      // The keyboard's return key reads "next"; the form moves on when it is pressed.
      enterkeyhint: def.type === 'date' ? null : 'next',
      value: def.type === 'date' ? dateInput(value) : (value ?? ''),
      onInput: (e) => onInput?.(e.target.value),
      onChange: (e) => onChange?.(e.target.value),
    });
    if (def.type === 'date') enableDatePicker(input);
  }

  /*
    A value from somewhere else, as text, for a phone.

    A read-only box cannot wrap, so a customer's full name was cut off at the edge of a phone,
    and a two-line address box kept an empty second line under a one-line address. On a phone
    the box gives way to this, which wraps; on a desk it is not shown and the box stays.
  */
  const lockedValue = readOnly ? h('div', { class: 'field__value' }, value || '—') : null;

  // Always present, hidden when clean, so the state can be refreshed without rebuilding
  // the input — rebuilding would move the caret out from under whoever is typing.
  const errorEl = h('p', {
    class: 'field-error', id: errorId, role: 'alert', hidden: !message,
  }, message || '');

  /*
    Where this value came from, when it did not come from the person reading it.

    Two sources, and they mean different things. MASTER is a fact copied off a customer or
    product record and is as good as checked. PURPOSE_DEFAULT is a suggestion — the purpose
    knows what this field almost always says, so it says it — and the requester is the one
    who has to agree with it. Marking them the same would present a guess as a lookup.
  */
  const provenanceEl = h('span', { class: 'provenance', hidden: true });
  const paintProvenance = (source) => {
    clear(provenanceEl);
    provenanceEl.hidden = source !== 'MASTER' && source !== 'PURPOSE_DEFAULT';
    if (provenanceEl.hidden) return;
    provenanceEl.classList.toggle('provenance--suggested', source === 'PURPOSE_DEFAULT');
    mount(provenanceEl,
      h('span', { 'aria-hidden': 'true' }, source === 'MASTER' ? '✓' : '✎'),
      source === 'MASTER' ? t('fields.fromMaster') : t('fields.suggested'));
  };
  paintProvenance(state?.provenance);

  /*
    Required, or not — and it can change while somebody is typing.

    The original invoice date stops being required the moment the number above it reads N/A.
    Rendering the marker once at paint meant the form went on demanding a date for an invoice
    the requester had just said does not exist, and only stopped when they submitted.
  */
  const requiredMark = h('span', {});
  const paintRequired = (isRequired) => {
    clear(requiredMark);
    requiredMark.append(isRequired
      ? h('span', { class: 'label__req', 'aria-hidden': 'true' }, '*')
      : h('span', { class: 'label__opt' }, ` (${t('common.optional')})`));
  };
  paintRequired(def.required || state?.required);

  const node = h('div', {
    class: ['field', `field--${def.width || 'full'}`, readOnly && 'field--locked'],
    dataset: { anchor: `field:${def.key}`, field: def.key },
  },
  h('label', { class: 'label', for: fieldId },
    t(def.labelKey),
    requiredMark,
    // Provenance: this value came from the master record, not from someone's memory.
    provenanceEl),
  input,
  lockedValue,
  help && h('p', { class: ['help', hintAsPlaceholder && 'sr-only'], id: helpId }, help),
  errorEl);

  /**
   * Apply a fresh validation state in place.
   *
   * Every save revalidates the whole draft, and the answer has to reach the field the
   * user is looking at. Without this the inline errors are frozen at whatever the first
   * paint said — a field filled from the master keeps insisting it is empty.
   */
  node.applyState = (next) => {
    const text = next?.state === 'error' ? messageFor(next) : null;
    errorEl.textContent = text || '';
    errorEl.hidden = !text;
    paintProvenance(next?.provenance);
    if (next && next.required !== undefined) paintRequired(next.required);

    const control = node.querySelector('input, select, textarea');
    if (!control) return;
    if (text) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
    control.setAttribute('aria-describedby', [help && helpId, text && errorId].filter(Boolean).join(' ') || '');
  };

  /**
   * Put a new value in, without rebuilding the form around it.
   *
   * For the fields one *other* field fills in: the ship-to block follows the customer, and
   * when that customer is let go the block has to follow it back to empty. Repainting the
   * whole form would do it, but the person is mid-keystroke in the box that triggered it
   * and a rebuild takes the focus and the caret with it.
   */
  node.applyValue = (next) => {
    const control = node.querySelector('input, select, textarea');
    if (control && control !== document.activeElement) control.value = next ?? '';
    if (lockedValue) lockedValue.textContent = next || '—';
  };

  return node;
}

/**
 * A plain field outside the template system — filters, dialogs, admin forms.
 *
 * `label` may be a copy key or a literal: `t()` returns the key unchanged when it does
 * not resolve, so a literal passes through intact.
 */
export function simpleField({
  key, label, type = 'text', value, help, error, options, width = 'full',
  onInput, onChange, placeholder, disabled, required, rows, min, step,
}) {
  return field(
    { key, labelKey: label, type, width, required, rows, options },
    {
      value,
      state: error ? { state: 'error', message: error } : null,
      hint: help,
      disabled,
      onInput,
      onChange,
      control: type === 'text' || type === 'number' || type === 'date'
        ? (shared) => enableDatePicker(h('input', {
          ...shared,
          class: 'input',
          type,
          placeholder,
          min,
          step,
          value: type === 'date' ? dateInput(value) : (value ?? ''),
          onInput: (e) => onInput?.(e.target.value),
          onChange: (e) => onChange?.(e.target.value),
        }))
        : null,
    }
  );
}
