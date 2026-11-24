/**
 * Modal and confirm dialogs.
 *
 * Every gated or destructive action shows consequence text before it happens — not "Are
 * you sure?" but "Submitting will route to: L1 Ranbir Barrqushi → L2 Feargal Butala". The
 * dialog traps focus, closes on Escape, and restores focus to whatever opened it.
 */

import { h, trapFocus } from '../dom.js';
import { t } from '/shared/copy.js';
import { iconButton } from './icons.js';
import { holdBack, isTouch, isTextEntry } from '../phone.js';

let frameSeq = 0;

/**
 * The frame every dialog shares.
 *
 * A title with a close button beside it, a body, and a foot for the buttons. The close
 * button is the change: until 24 Sep the only ways out were Cancel at the bottom and the
 * backdrop, and on a phone both were somewhere else — the item dialog opened with the
 * keyboard up, Cancel went under the keyboard and the dialog covered the backdrop. The ✕ is
 * always at the top of what is visible, Escape still closes, and on a phone so does the
 * back gesture (see phone.js).
 *
 * On a phone the frame is a sheet sized to the visible area rather than to the page, so its
 * buttons stay above the keyboard; `full` makes it the whole of that area, for a dialog that
 * is really a small page of its own.
 *
 * @param {object} options
 *   title, body (Node), foot (Node|null), wide, full, className, initialFocus (Node), onClose
 * @returns {{close: () => void, node: HTMLElement}}
 */
export function dialogFrame({
  title, body, foot = null, wide = false, full = false, className = null,
  initialFocus = null, onClose,
} = {}) {
  const titleId = `modal-title-${++frameSeq}`;
  let closed = false;

  const closeButton = iconButton('close', {
    label: t('common.close'),
    className: 'modal__close',
    onClick: () => close(),
  });

  const dialog = h('div', {
    class: ['modal', wide && 'modal--wide', full && 'modal--full', className],
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': titleId,
    tabindex: '-1',
  },
  h('div', { class: 'modal__head' },
    h('h2', { class: 'modal__title', id: titleId }, title),
    closeButton),
  h('div', { class: 'modal__body' }, body),
  foot);

  const backdrop = h('div', {
    class: 'modal-backdrop',
    onClick: (event) => { if (event.target === backdrop) close(); },
  }, dialog);

  function onKeydown(event) {
    // A picker opened from inside the dialog closes itself first.
    if (event.target.closest?.('.combo-sheet')) return;
    if (event.key === 'Escape') { event.stopPropagation(); close(); }
  }

  let releaseFocus;
  let releaseBack;
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeydown, true);
    releaseFocus?.();
    releaseBack?.();
    backdrop.remove();
    if (!document.querySelector('.modal-backdrop')) document.documentElement.classList.remove('has-sheet');
    onClose?.();
  }

  document.body.append(backdrop);
  document.documentElement.classList.add('has-sheet');
  document.addEventListener('keydown', onKeydown, true);

  /*
    First focus: what the dialog asked for, else the first control in it — never the ✕,
    which is there to leave by rather than to start on. On a touch screen, never a text box
    either: focusing one opens the keyboard over the sheet before it has been read, so the
    sheet itself takes focus and the box waits to be tapped.
  */
  // Only a control that is showing: a phone does not draw Cancel, and focusing a hidden
  // button fails quietly, leaving focus on the page behind the dialog.
  const showing = (el) => el.getClientRects().length > 0;
  const firstControl = initialFocus
    || [...dialog.querySelectorAll('.modal__body, .modal__foot')]
      .map((part) => [...part.querySelectorAll(
        'a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)')]
        .find(showing))
      .find(Boolean);
  const initial = firstControl && !(isTouch() && isTextEntry(firstControl)) ? firstControl : dialog;
  releaseFocus = trapFocus(dialog, { initial });
  releaseBack = holdBack(() => close());

  return { close, node: dialog };
}

/**
 * @param {object} options
 *   title, body (Node|string), actions [{label, tone, onClick, autofocus, dismiss}],
 *   wide, onClose
 *   `dismiss` marks the action that only closes the dialog — Cancel. On a phone the ✕ says
 *   the same thing in less room, so it is not drawn there. Anything labelled Cancel counts.
 * @returns {{close: () => void, node: HTMLElement}}
 */
export function modal({ title, body, actions = [], wide = false, onClose } = {}) {
  let frame;
  const close = () => frame.close();

  const isDismiss = (action) => action.dismiss ?? action.label === t('common.cancel');
  // Nothing but Cancel: on a phone, where Cancel is not drawn, there is no bar at all.
  const onlyDismiss = actions.length > 0 && actions.every(isDismiss);
  const foot = actions.length ? h('div', { class: ['modal__foot', onlyDismiss && 'modal__foot--dismiss-only'] },
    ...actions.map((action) => {
      const dismiss = isDismiss(action);
      const button = h('button', {
        // 'danger' was passed by three call sites and matched nothing, so the button that
        // ends a request rendered identically to Cancel. Both spellings map to the same
        // class rather than renaming the callers and leaving the next one to find out.
        class: ['btn', action.tone === 'primary' && 'btn--primary',
          (action.tone === 'bad' || action.tone === 'danger') && 'btn--bad',
          action.tone === 'ok' && 'btn--ok',
          action.tone === 'wait' && 'btn--wait', action.tone === 'ghost' && 'btn--ghost',
          dismiss && 'modal__dismiss'],
        type: 'button',
        autofocus: action.autofocus,
        onClick: () => action.onClick?.({ close, setBusy }),
      }, action.label);

      /**
       * Show that an action is in flight, and stop it being started twice.
       * Passing null restores the button, which is what a failed action needs so the user
       * can read the error and try again.
       */
      function setBusy(label) {
        button.disabled = Boolean(label);
        button.textContent = label || action.label;
      }

      return button;
    })) : null;

  frame = dialogFrame({ title, body, foot, wide, onClose });
  return frame;
}

/**
 * Confirm with consequence text.
 * @returns {Promise<boolean>} resolves true when confirmed
 */
export function confirmAction({
  title, body, consequence, confirmLabel = t('common.confirm'), cancelLabel = t('common.cancel'), tone = 'primary',
}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value, close) => { settled = true; close?.(); resolve(value); };

    const { close } = modal({
      title,
      body: h('div', {},
        body && h('p', {}, body),
        consequence && h('p', { class: 'consequence' }, consequence)),
      actions: [
        { label: cancelLabel, tone: 'ghost', dismiss: true, onClick: ({ close: c }) => finish(false, c) },
        { label: confirmLabel, tone, autofocus: true, onClick: ({ close: c }) => finish(true, c) },
      ],
      onClose: () => { if (!settled) resolve(false); },
    });
    void close;
  });
}

/**
 * Confirm gated on typing an exact word. Used where a mistake is expensive and
 * irreversible — switching a dataset's source of truth, restoring a snapshot.
 */
export function confirmTyped({ title, body, word, confirmLabel = 'Confirm', tone = 'bad' }) {
  return new Promise((resolve) => {
    let settled = false;
    let input;

    const { close } = modal({
      title,
      body: h('div', {},
        body && h('p', {}, body),
        h('label', { class: 'label', for: 'confirm-word' }, `Type ${word} to confirm`),
        h('input', {
          class: 'input', id: 'confirm-word', autocomplete: 'off',
          ref: (el) => { input = el; },
          onInput: () => {
            const button = document.getElementById('confirm-typed-btn');
            if (button) button.disabled = input.value.trim().toUpperCase() !== word.toUpperCase();
          },
        })),
      actions: [
        {
          label: t('common.cancel'),
          tone: 'ghost',
          dismiss: true,
          onClick: ({ close: c }) => { settled = true; c(); resolve(false); },
        },
        {
          label: confirmLabel,
          tone,
          onClick: ({ close: c }) => {
            if (input.value.trim().toUpperCase() !== word.toUpperCase()) return;
            settled = true; c(); resolve(true);
          },
        },
      ],
      onClose: () => { if (!settled) resolve(false); },
    });

    // The confirm button starts disabled and unlocks only on an exact match.
    const buttons = document.querySelectorAll('.modal__foot .btn');
    const confirmButton = buttons[buttons.length - 1];
    if (confirmButton) { confirmButton.id = 'confirm-typed-btn'; confirmButton.disabled = true; }
    void close;
  });
}
