/**
 * New request — purpose first, then everything else.
 *
 * The form opens with one question: what is this order for? The purpose decides the order
 * type, the sales office, which fields appear, which line columns appear and who approves,
 * so asking it first means the rest of the form is only ever the fields this request
 * actually needs. Nothing is revealed until it is relevant.
 *
 * A draft is created when the purpose is chosen, not when the screen opens — otherwise
 * every abandoned click leaves an empty draft in someone's list.
 *
 * Validation is entirely server-side. Every edit debounces into a call that revalidates the
 * whole draft and returns field states, the checklist and the approval chain. The screen
 * renders that answer; it never decides validity itself, which is what keeps the form, the
 * email actions and the future assistant agreeing.
 *
 * Validating and *saving* are deliberately separate. Typing asks the server "is this valid
 * yet?" — which writes nothing and audits nothing. Saving happens when the user leaves:
 * focus moves out of the form, the tab is hidden, the page closes, or they navigate on.
 * Writing on every keystroke gave a correct form and an unreadable history — dozens of
 * "Draft edited" rows burying the approvals, and a store that grew while someone thought
 * about a quantity.
 */

import { h, clear, debounce, focusAnchor, keepingPlace, mount } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import { inr, usd, relative, dateTime } from '/shared/format.js';
import { api } from '../api.js';
import { config, template as getTemplate, can, me } from '../store.js';
import { navigate, replaceQuery } from '../router.js';
import { pageHead } from '../components/layout.js';
import { banner } from '../components/banner.js';
import { field } from '../components/field.js';
import { lineGrid } from '../components/line-grid.js';
import { chainStrip } from '../components/chain-strip.js';
import { combobox, customerOption, userOption } from '../components/combobox.js';
import {
  hasLetGo, fieldsToRelease, isLinked, fieldsFromCustomer, CUSTOMER_FIELDS,
} from '/shared/customer-fields.js';
import { toast, toastApiError } from '../components/toast.js';
import { confirmAction, modal } from '../components/modal.js';
import { emptyState } from '../components/empty-state.js';
import { pendingNote } from '../components/seam-note.js';
import { isRoutable, blockedReason, divisionLabel, purposeInDivision } from '/shared/divisions.js';
import { attachmentPanel } from '../components/attachments.js';
import { icon } from '../components/icons.js';
import { stepper, stepsFromSections, stepForAnchor, issuesByStep } from '../components/stepper.js';
import { isPhone, isTouch, isTextEntry, inUserAction } from '../phone.js';
import {
  fieldsBySection, visibleLineColumns, isRequired, purposeRequirements,
} from '../template-view.js';

/** Who sent it back, in their own terms. Anyone in the chain can now, so it is never assumed. */
const ROLE_KEY = { REVIEWER: 'role.reviewer', APPROVER: 'role.approver', CS: 'role.cs' };

export default async function newRequestScreen(ctx) {
  const cfg = config();

  if (!can('request.create')) {
    return emptyState({
      glyph: '⊘',
      title: t('errors.forbiddenTitle'),
      body: t('errors.forbiddenBody', { region: me().region }),
      action: { label: t('errors.forbiddenCta'), onClick: () => navigate('/') },
    });
  }

  // No id yet: ask the one question that shapes everything else.
  if (!ctx.params.id) return purposePicker(cfg);

  const detail = await api.getRequest(ctx.params.id);
  // One person holds the pen: whoever raised it, while it is a draft or has come back to
  // them. A reviewer used to as well, until 8 Sep — see state-machine.js. Checked here as
  // well as on the server so a hand-typed URL lands somewhere sensible rather than on a form
  // that refuses every save.
  if (!detail.can_edit) {
    // Otherwise it is not editable. Send the user to the tracker rather than showing a form
    // that will refuse every save.
    navigate(`/requests/${ctx.params.id}`, { replace: true });
    return h('div', {});
  }

  return editor(detail.request, cfg, ctx.query);
}

// --------------------------------------------------------------- purpose picker

/*
  Every purpose can be raised.

  Chips used to carry a blocked state, because a purpose named approver roles and a role
  nobody had filled in meant the request could not route. Approvers come from the approval
  matrix now, and the matrix does not know what a request is for, so there is no such thing
  as a purpose that cannot be approved.

  What a chip can still say is that CS has no SAP mapping for it yet — a real gap, but one
  that bites after approval rather than before, so it is stated and not a barrier.
*/
function purposeChip(purpose, onPick) {
  return h('button', {
    class: 'purpose-chip',
    type: 'button',
    'aria-pressed': 'false',
    onClick: () => onPick(purpose),
  },
  h('span', { class: 'purpose-chip__name' }, purpose.purpose),
  h('span', { class: 'purpose-chip__meta' },
    purpose.config_pending
      ? t('seam.pendingCheckpoint', { id: 'H1' })
      : `${purpose.order_type} · ${purpose.sales_office}`));
}

/**
 * Starting a request: who it is for, then the division, then the purpose.
 *
 * Purposes belong to a division, so the division has to be decided before the list means
 * anything — and the division comes from the requester's rows in the approval matrix. Most
 * people are the requester and work in one division, so both questions have one answer and
 * are stated rather than asked.
 *
 * The exception is the sales admin, and it is the case that broke on the 25 Aug call. They
 * hold `request.onBehalf` and raise for the reps, but they have no row of their own — Jorja:
 * "Kirsten cannot raise for himself, he has to put a name from Sales." The form used to
 * default the requester to whoever was signed in, so the draft was born with no approval
 * path and said so only at submit, as "rules do not allow you to submit this request".
 *
 * So when the signed-in person can raise for others and has no row themselves, the first
 * question is who it is for, and everything else follows from the answer.
 */
function purposePicker(cfg) {
  const wrap = h('div', {});
  const divisions = cfg.divisions || [];
  const mine = (cfg.my_divisions || []).filter((code) => divisions.some((d) => d.code === code));

  // Somebody who raises for other people and has no lane of their own cannot be the
  // requester, so the request has to start with a name.
  const raisesForOthers = can('request.onBehalf') && mine.length === 0;
  /** @type {{email: string, display_name: string, function: string|null}|null} */
  let requester = null;
  let requesterDivisions = [];

  // One answer: state it. Several, or none: ask.
  let division = divisions.find((d) => d.code === mine[0]) || null;
  const mustAsk = mine.length !== 1;
  /** True once the reader has picked a division themselves, so the note stops claiming
      the value was derived from their matrix row. */
  let chosen = false;

  /**
   * Who the request is for. Only shown to the people it is a real question for.
   *
   * Picking somebody sets the division from their matrix rows, which is the same rule
   * `patchDraft` applies on the server when the requester changes later.
   */
  function requesterBar() {
    const picker = combobox({
      value: requester?.display_name || '',
      ariaLabel: t('request.onBehalf'),
      placeholder: t('request.onBehalfPlaceholder'),
      // The sheet's requester column, not the whole directory — see the route.
      search: (query) => api.searchUsers({ q: query, limit: 12, scope: 'matrix-requesters' }),
      renderOption: userOption,
      optionValue: (user) => user.display_name,
      onPick: (user) => {
        requester = user;
        // The picker already carries them, so choosing a name settles the division without
        // a second request. The server decides for real at create either way.
        requesterDivisions = (user.divisions || [])
          .filter((code) => divisions.some((d) => d.code === code));
        division = divisions.find((d) => d.code === requesterDivisions[0]) || null;
        chosen = false;
        paint();
      },
    });
    picker.input.id = 'start-requester';

    return h('section', { class: 'card', style: { marginBottom: 'var(--s-4)' } },
      h('label', { class: 'label', for: 'start-requester' }, t('request.forWhom')),
      h('p', { class: 'help', style: { marginBottom: 'var(--s-2)' } }, t('request.forWhomHint')),
      picker,
      requester && requesterDivisions.length === 0
        ? h('div', { class: 'flagbox flagbox--bad', style: { marginTop: 'var(--s-3)' } },
          h('strong', {}, t('request.forWhomNoRowTitle', { name: requester.display_name })),
          h('p', {}, t('request.forWhomNoRowBody')))
        : null);
  }

  /** Where the division on screen actually came from, said plainly. */
  function divisionCaption() {
    if (chosen) return t('request.divisionAsked');
    if (requester && requesterDivisions.includes(division?.code)) {
      return t('request.divisionFromRequester', { name: requester.display_name });
    }
    return mustAsk ? t('request.divisionAsked') : t('request.divisionDerived');
  }

  function divisionBar() {
    const blocked = division ? blockedReason(division) : null;
    /*
      Only the divisions this request can actually route in.

      The chain comes from the requester's row in the approval matrix, and a row belongs to
      a division. Picking a division the requester has no row in produced a request that
      could never route — and said so only at the end, after the whole form was filled in.
      So the options the sheet does not allow are still shown, greyed and explained, and
      cannot be picked. Somebody with no row anywhere gets every option, because the failure
      is then about them and not about the choice, and the chain will say so by name.

      Where there is a real choice it is asked as one — the same large chips the purposes
      use, with the full name on each — rather than two small buttons in a corner that
      people scrolled past on the way to the purposes. Where the sheet gives one answer it
      is stated, not asked.
    */
    const allowed = requester ? requesterDivisions : mine;
    const who = requester?.display_name || null;
    const realChoice = divisions.length > 1 && (!division || allowed.length !== 1);

    const option = (item) => {
      const permitted = !allowed.length || allowed.includes(item.code);
      return h('button', {
        class: 'purpose-chip',
        type: 'button',
        disabled: !permitted,
        'aria-pressed': String(item.code === division?.code),
        title: permitted ? null : (who
          ? t('request.divisionNotTheirs', { name: who, division: item.name })
          : t('request.divisionNotYours', { division: item.name })),
        onClick: () => { division = item; chosen = true; paint(); },
      },
      h('span', { class: 'purpose-chip__name' }, item.name),
      h('span', { class: 'purpose-chip__meta' },
        permitted ? divisionLabel(item) : t('request.divisionUnavailable', { code: divisionLabel(item) })));
    };

    if (realChoice) {
      return h('section', { class: 'card card--pad-lg', style: { marginBottom: 'var(--s-4)' } },
        h('h2', { style: { fontSize: 'var(--fs-2)', marginBottom: 'var(--s-1)' } },
          t('request.divisionQuestion')),
        h('p', { class: 'help', style: { marginBottom: 'var(--s-3)' } }, t('request.divisionWhy')),
        h('div', { class: 'purpose-chips' }, ...divisions.map(option)),
        blocked && h('div', { style: { marginTop: 'var(--s-3)' } },
          pendingNote(division.pending_checkpoint, `${blocked.message} ${blocked.fix}`)));
    }

    return h('section', { class: 'card division-bar', style: { marginBottom: 'var(--s-4)' } },
      h('div', { class: 'row row--between' },
        h('div', {},
          h('div', { class: 'label' }, t('request.divisionLabel')),
          h('div', { class: 'row' },
            h('strong', { style: { fontSize: 'var(--fs-3)' } }, division.name),
            h('span', { class: 'dim small' }, divisionCaption()))),
        divisions.length > 1 && h('button', {
          class: 'btn btn--sm',
          type: 'button',
          onClick: () => { chosen = true; division = null; paint(); },
        }, t('common.edit'))),

      // A division that exists but has no rules yet says so, with its checkpoint, rather
      // than showing an empty purpose list that reads like a bug.
      blocked && h('div', { style: { marginTop: 'var(--s-3)' } },
        pendingNote(division.pending_checkpoint, `${blocked.message} ${blocked.fix}`)));
  }

  async function pick(purpose) {
    try {
      const created = await api.createRequest({
        purpose: purpose.purpose,
        division: division?.code,
        requester_email: requester?.email,
        entry_path: 'manual',
      });
      navigate(`/requests/${created.request.id}/edit`, { replace: true });
    } catch (err) {
      toastApiError(err);
    }
  }

  // Redrawn when the requester or the division changes; the page keeps its place.
  function paint() {
    keepingPlace(wrap, paintPicker);
  }

  function paintPicker() {
    clear(wrap);

    const forDivision = (cfg.purposes || []).filter(
      (purpose) => purposeInDivision(purpose, division?.code)
    );
    // Nothing else can be answered until the request has somebody to belong to.
    const ready = division && isRoutable(division)
      && (!raisesForOthers || (requester && requesterDivisions.length > 0));

    mount(wrap,
      pageHead({
        title: t('request.newTitle'),
        subtitle: t('request.purposeHint'),
      }),
      raisesForOthers ? requesterBar() : null,
      raisesForOthers && !requester ? null : divisionBar(),

      ready && h('section', { class: 'card card--pad-lg' },
        h('h2', { style: { fontSize: 'var(--fs-2)', marginBottom: 'var(--s-3)' } },
          t('request.purposeQuestion')),
        forDivision.length > 0
          ? h('div', { class: 'purpose-chips' },
            ...forDivision.map((purpose) => purposeChip(purpose, pick)))
          : h('p', { class: 'help' }, t('request.divisionNoPurposes', { name: division.name })))
    );
  }

  paint();
  return wrap;
}

// ---------------------------------------------------------------------- editor

function editor(request, cfg, query = new URLSearchParams()) {
  const template = getTemplate();
  let purposeConfig = (cfg.purposes || []).find((p) => p.purpose === request.purpose) || null;
  /*
    What the purpose asks for, read from the template.

    Not the same object as `purposeConfig`, and the difference matters: the seed row carries
    `requires_invoice` as a switch, and only the template has expanded it into the three field
    names it stands for. The row is still where the order type and sales office come from.
  */
  let requirements = purposeRequirements(template, request.purpose);
  let validation = null;
  let saving = false;
  /** Edits made since the last write. Nothing is sent while this is false. */
  let dirty = false;
  /** The save currently in flight, and a retry queued behind it. */
  let inFlight = Promise.resolve();
  let pendingFlush = null;
  /** True when the sales admin is correcting the request during their review. */

  const model = {
    purpose: request.purpose,
    header: { ...request.header },
    provenance: { ...(request.provenance || {}) },
    lines: (request.lines || []).map((line) => ({ ...line })),
    change_note: request.change_note || '',
  };

  const todoHost = h('div', { class: 'sticky-total__todo' });
  const noteHost = h('div');
  // On a phone the approval path is part of the Items step: it follows from the value.
  const chainHost = h('div', { class: 'editor__chain', dataset: { step: 'items' } });
  const totalHost = h('div', { class: 'sticky-total' });

  /*
    The screen itself, made first so the steps can find their sections from the first paint.
    Its children are mounted at the end of this function.
  */
  const wrap = h('div', { class: 'editor' });
  // Phones only (see app.css): the strip of steps under the heading, the bar along the
  // bottom, and the save note, which on a desk lives in the total bar a phone does not show.
  const stepperHost = h('div', { class: 'editor__steps' });
  const stepNav = h('div', { class: 'stepnav' });
  const phoneSaved = h('span', { class: 'editor__saved' });
  /** The form's steps as a phone shows them (stepper.js), and the one on screen. */
  let steps = [];
  let currentStep = null;
  let attachmentsStep = null;
  /*
    The FX rate the server will use, for painting a total before the server has answered.

    Every edit still goes to the server and the server's numbers still win — this is the
    number that appears in the quarter-second before they arrive, so the total moves the
    instant a quantity does rather than a beat later.
  */
  const fxRate = cfg.fx?.rate || null;
  const formHost = h('div');
  const savedNote = h('span', { class: 'dim small' });

  let grid;
  /** key -> field node, so paintDerived can refresh error states without a rebuild. */
  const fieldNodes = new Map();

  /**
   * Fields the person has actually been in.
   *
   * About *them*, not about the draft — a reloaded draft starts quiet again, which is right:
   * they are looking at it afresh, and the checklist on the right already says what is left
   * to do without painting the form red to say it.
   */
  const touched = new Set();

  /** Mark a field as visited and let it show its answer. */
  function markTouched(key) {
    if (touched.has(key)) return;
    touched.add(key);
    fieldNodes.get(key)?.applyState?.(fieldState(key));
  }

  // Built once and moved into whichever section is painted, rather than rebuilt with the
  // form — a rebuild mid-upload would drop the file being read.
  const attachments = attachmentPanel({
    requestId: request.id,
    attachments: request.attachments || [],
    invoice: request.invoice || null,
    embedded: true,
    onChange: () => { void revalidate(); },
  });

  // --- validate (no write) and save (write) --------------------------------

  const payload = () => ({
    purpose: model.purpose,
    header: model.header,
    lines: model.lines,
    provenance: model.provenance,
    // On the request root rather than in the header: it belongs to this round, not to the
    // order. A copy of the request should not carry somebody else's note about a fix.
    change_note: model.change_note,
  });

  function showSaveState() {
    if (saving) savedNote.textContent = t('request.savingDraft');
    else if (dirty) savedNote.textContent = t('request.unsavedChanges');
    else {
      savedNote.textContent = request.updated_at
        ? t('request.draftSaved', { when: relative(request.updated_at) })
        : '';
    }
    phoneSaved.textContent = savedNote.textContent;
  }

  /**
   * Ask the server whether the draft is valid, without storing it. Runs at typing rate.
   */
  async function revalidate() {
    try {
      const result = await api.validateRequest(request.id, payload());
      validation = result.validation;
      if (result.lines) model.lines = result.lines.map((line) => ({ ...line }));
      paintDerived();
    } catch (err) {
      // A failed validation must not look like a failed save; the checklist simply keeps
      // its previous answer until the next keystroke.
      console.warn('[request] validate failed', err);
    }
  }

  /**
   * Write the draft. Returns true when the request is safely stored.
   * Called on leaving the form, and before anything that depends on the stored state.
   */
  async function flush({ force = false } = {}) {
    if (!dirty && !force) return true;
    if (saving) {
      // A change arrived while a save was in flight. Dropping it would lose an edit
      // silently — the grid can produce two in one tick — so it is retried once this one
      // lands. `dirty` is still true, which is what the retry keys off.
      pendingFlush = pendingFlush || inFlight.then(() => {
        pendingFlush = null;
        return flush();
      });
      return pendingFlush;
    }
    saving = true;
    dirty = false;
    showSaveState();

    inFlight = (async () => {
      try {
        const result = await api.patchRequest(request.id, payload());
        request = result.request;
        validation = result.validation;
        // Adopt the server's normalised lines only if nothing changed while the request
        // was in flight. Otherwise the local model is the newer one, and overwriting it
        // with the response would silently undo whatever was typed in the meantime — the
        // grid can produce two edits inside one tick.
        if (!dirty) model.lines = result.request.lines.map((line) => ({ ...line }));
        paintDerived();
        return true;
      } catch (err) {
        dirty = true; // it is still unsaved, and the note must keep saying so
        toastApiError(err, t('common.errorBody'));
        return false;
      } finally {
        saving = false;
        showSaveState();
      }
    })();

    return inFlight;
  }

  const revalidateSoon = debounce(revalidate, 150);

  /** An edit happened: mark it unsaved and refresh the answer. No write. */
  function touch() {
    dirty = true;
    showSaveState();
    revalidateSoon();
  }

  /**
   * Last-ditch write when the page is going away.
   *
   * `keepalive` is what lets the request outlive the document; a normal fetch would be
   * cancelled on unload and the edits lost. There is no response to read, and nothing
   * useful to do if it fails, so this is deliberately fire-and-forget.
   */
  function flushOnUnload() {
    if (!dirty) return;
    dirty = false;
    try {
      fetch(`/api/requests/${encodeURIComponent(request.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload()),
        keepalive: true,
      });
    } catch { /* the tab is closing; there is nowhere to report this */ }
  }

  /** Kept for callers that must have the draft stored before they continue. */
  const save = { cancel: () => revalidateSoon.cancel() };

  /**
   * What is left, said once, where the button is.
   *
   * The checklist used to be a card in a column to the right, which put it out of sight
   * exactly when somebody was typing at the bottom of a long form. The field they are in
   * already shows its own message the moment they leave it; this is the count, and the next
   * thing to fix, sitting beside the button it is stopping. Clicking it goes there.
   */
  function todoSummary() {
    const blocking = (validation?.todo || []).filter((item) => item.severity !== 'warning');
    if (!validation) return h('span', { class: 'dim small' }, t('common.loading'));
    if (!blocking.length) {
      return h('span', { class: 'sticky-total__ready' },
        h('span', { 'aria-hidden': 'true' }, '✓ '), t('validation.ready'));
    }
    const first = blocking[0];
    return h('button', {
      class: 'sticky-total__next',
      type: 'button',
      onClick: () => { if (first.anchor) jumpTo(first.anchor); },
    },
    h('strong', {}, blocking.length === 1
      ? t('validation.railTitle')
      : t('validation.railTitlePlural', { n: blocking.length })),
    h('span', { class: 'sticky-total__next-item' }, todoText(first), ' →'));
  }

  function todoText(item) {
    if (item.message) return item.message;
    const vars = { ...(item.messageVars || {}) };
    if (vars.field && String(vars.field).includes('.')) vars.field = t(vars.field);
    return item.messageKey ? t(item.messageKey, vars) : t('common.error');
  }

  /** Totals painted from a local sum first, then again from the server's answer. */
  function paintTotals(totals) {
    const inrValue = h('div', { class: 'sticky-total__inr tnum' }, inr(totals.inr));
    const usdValue = h('div', { class: 'sticky-total__usd tnum' }, `≈ ${usd(totals.usd)}`);
    const slot = totalHost.querySelector('.sticky-total__figures');
    if (slot) {
      clear(slot);
      mount(slot, h('div', { class: 'sticky-total__label' }, t('request.total')), inrValue, usdValue);
    }
    const phoneTotal = stepNav.querySelector('.stepnav__total');
    if (phoneTotal) phoneTotal.textContent = inr(totals.inr);
  }

  /** What the lines add up to, before the server says. */
  function localTotals(lines) {
    const total = (lines || []).reduce((sum, line) => {
      const qty = Number(line.qty) || 0;
      const unit = Number(line.unit_price_inr) || 0;
      return sum + qty * unit;
    }, 0);
    return { inr: Math.round(total * 100) / 100, usd: fxRate ? Math.round(total * fxRate * 100) / 100 : null };
  }

  function paintDerived() {
    // Mounted once, then updated in place: rebuilding it here threw the cursor out of the
    // box on every keypress.
    const note = changeNoteCard();
    if (note && !noteHost.contains(note)) { clear(noteHost); noteHost.append(note); }
    note?.applyState?.();

    // Only when the chain itself changed. This runs on every revalidation, at typing speed,
    // and the strip sits above the form: rebuilding it each time blinked it and, whenever
    // its height moved, nudged everything below it under the reader.
    const chain = validation?.chain || null;
    const chainKey = validation ? JSON.stringify(chain) : 'loading';
    if (chainKey !== chainHost.dataset.painted) {
      chainHost.dataset.painted = chainKey;
      clear(chainHost);
      mount(chainHost, chainStrip(chain, { loading: !validation }));
    }

    /*
      The total bar, only when what it shows has changed.

      This runs on every revalidation, which is typing speed, and it holds the button. A
      button replaced between the press and the release never gets its click — on a touch
      screen the tap simply vanishes — so it is rebuilt when the total, the list of what is
      left or the verdict moves, and not otherwise. The save note inside it is one element,
      moved rather than rebuilt, and keeps itself up to date.
    */
    const totals = validation?.totals || request.totals || {};
    const totalKey = JSON.stringify([
      Boolean(validation), totals.inr, totals.usd, validation?.can_submit, validation?.todo || [],
    ]);
    if (totalKey !== totalHost.dataset.painted) {
      totalHost.dataset.painted = totalKey;
      clear(todoHost);
      todoHost.append(todoSummary());
      clear(totalHost);
      mount(totalHost,
        h('div', { class: 'sticky-total__figures' },
          h('div', { class: 'sticky-total__label' }, t('request.total')),
          h('div', { class: 'sticky-total__inr tnum' }, inr(totals.inr)),
          h('div', { class: 'sticky-total__usd tnum' }, `≈ ${usd(totals.usd)}`)),
        todoHost,
        h('div', { class: 'sticky-total__spacer' }),
        h('div', { class: 'stack stack--sm', style: { textAlign: 'right' } },
          savedNote,
          h('span', { class: 'dim small' }, t('request.totalHint'))),
        h('button', {
          class: 'btn btn--primary btn--touch',
          type: 'button',
          disabled: !validation?.can_submit,
          title: validation?.can_submit ? null : t('validation.railTitle'),
          onClick: () => void toReview(),
        }, t('request.reviewCta')));
    }

    // Inline field errors are part of the answer, not decoration — refresh them with
    // everything else, or a field filled from the master keeps claiming it is empty.
    for (const [key, node] of fieldNodes) node.applyState?.(fieldState(key));

    showSaveState();

    grid?.applyValidation(validation);
    paintSteps();
  }

  /** Validation rail anchors: "field:city", "line:2:qty", "lines", "chain". */
  function jumpTo(anchor) {
    // The purpose is not on any step: on a phone it is the pill under the heading, and the
    // answer to a problem with it is choosing another, so that is what opens.
    if (anchor === 'field:purpose' && isPhone()) { openPurposeSwitcher(); return; }
    // On a phone the thing being pointed at may be on another step: go there first.
    const target = stepForAnchor(steps, anchor, { attachmentsStep });
    if (target && target !== currentStep) goStep(target, { scroll: false });
    if (anchor.startsWith('line:')) {
      // Items are edited in a dialog, so "go to" opens the item being complained about
      // rather than hunting for a cell.
      const [, index] = anchor.split(':');
      if (grid?.focusField(Number(index))) return;
    }
    // Sent here from the checklist, which means they have just been told about it — showing
    // the field's own message now is consistent rather than sudden.
    const field = /^field:(.+)$/.exec(anchor)?.[1];
    if (field) markTouched(field);
    focusAnchor(anchor);
  }

  // --- header fields --------------------------------------------------------

  /*
    When a field is allowed to go red.

    The server answers a different question from the one the form is asking. It says "this is
    required and it is empty", which is true from the moment a draft exists and is exactly
    what the checklist needs. The form is asking "has this person got something wrong", and
    the answer to that on an untouched field is no — they have not got to it yet.

    Conflating the two paints the whole ship-to block red before anybody has typed a
    character, which is what a new request used to look like. A form that greets you with
    errors teaches you that red means nothing, and then the one real error is invisible too.

    So an empty required field stays quiet until the person has been in it, or until they
    ask to submit — at which point "you have not filled this in" is genuinely the answer to
    their question. Everything else, a value that is too long or not a date, is a real
    mistake about something they typed and shows immediately.
  */
  function fieldState(key) {
    const def = template.schema.header_fields.find((f) => f.key === key) || { key };
    const required = isRequired(def, requirements, model.header);
    const raw = model.header[key];
    const empty = raw === undefined || raw === null || String(raw).trim() === '';
    let state = validation?.fields?.[key] || {};

    /*
      Leaving a required field empty is answered now, not after the round trip.

      The form already knows the field is required — the template says so — and it can see
      the box is empty. Waiting for the server to say the same thing meant the message
      appeared a beat after the eye had moved on. The server still decides; this is the
      same answer, a quarter of a second sooner, and it is replaced by the server's when
      that arrives.
    */
    if (required && empty && touched.has(key) && state.state !== 'pending' && !def.gatedBy) {
      state = { ...state, state: 'error', messageKey: 'validation.required', labelKey: def.labelKey };
    }

    const untouchedRequired = state.state === 'error'
      && state.messageKey === 'validation.required'
      && !touched.has(key);

    return {
      ...state,
      state: untouchedRequired ? 'empty' : state.state,
      // Live, not fixed at paint: the invoice date stops being required the moment the
      // number above it reads N/A, and the label should say so while they are still typing.
      required,
      provenance: model.provenance[key],
    };
  }

  function renderField(def) {
    const node = buildField(def);
    fieldNodes.set(def.key, node);
    // Leaving a field is the moment its answer becomes worth showing: they have been in it,
    // so "this still needs filling in" is now a reply rather than an interruption.
    node.addEventListener('focusout', () => markTouched(def.key));
    return node;
  }

  function buildField(def) {
    const value = model.header[def.key];

    if (def.type === 'customer') {
      // Two customer fields now — sold-to and ship-to — so the picker works off the field it
      // was built for. The name field beside it is the same key with _customer swapped for
      // _name, which is how the template pairs them.
      const nameKey = def.key.replace(/_customer$/, '_name');
      return field(def, {
        value,
        state: fieldState(def.key),
        // Said once, here, rather than under each of the five boxes it explains. The sold-to
        // keeps the template's own hint.
        hint: def.key === 'ship_to_customer' ? t('request.shipToFromMaster') : undefined,
        control: (shared) => {
          const picker = combobox({
            value: value ? `${model.header[nameKey] || ''} (${value})` : '',
            ariaLabel: t(def.labelKey),
            placeholder: t('request.customerSearch'),
            staleAfterDays: cfg.master?.stale_after_days,
            search: (query) => api.searchCustomers({ q: query, limit: 12 }),
            renderOption: customerOption,
            optionValue: (customer) => `${customer.name} (${customer.customer_code})`,
            onInput: (text) => {
              /*
                The box no longer shows the customer that was chosen, so it is not chosen
                any more — and neither are the values choosing it filled in.

                This used to fire on an empty box only, which meant typing *over* a chosen
                customer left the form holding the old one: the box read one hospital, the
                ship-to name, address, city, state and PIN read another, and the code sent
                to customer service was the old one. Nothing about the screen said so, and
                the request validated, because the stale code was a perfectly good code.
              */
              if (hasLetGo(model.header, def.key, text)) releaseCustomer(def.key);
              touch();
            },
            onPick: (customer) => {
              applyCustomer(def.key, customer);
              touch();
            },
          });
          picker.input.id = shared.id;
          return picker;
        },
      });
    }

    if (def.type === 'user') {
      const current = model.header.requester_email;
      const currentName = request.requester_name;
      if (!can('request.onBehalf')) {
        // Requesters raise for themselves; showing a disabled picker would suggest the
        // option exists and is broken.
        return field(def, {
          value: currentName,
          state: { state: 'ok' },
          disabled: true,
          hint: t('request.onBehalfHint'),
        });
      }
      return field(def, {
        value: current,
        state: fieldState(def.key),
        control: (shared) => {
          const picker = combobox({
            value: currentName || '',
            ariaLabel: t(def.labelKey),
            // The sheet's requester column, not the whole directory — see the route.
      search: (query) => api.searchUsers({ q: query, limit: 12, scope: 'matrix-requesters' }),
            renderOption: userOption,
            optionValue: (user) => user.display_name,
            onPick: (user) => {
              model.header.requester_email = user.email;
              model.header.function = user.function || model.header.function;
              touch();
            },
          });
          picker.input.id = shared.id;
          return picker;
        },
      });
    }

    /*
      The customer's, not the requester's.

      Read-only rather than disabled: the text stays selectable, so the address can still be
      copied into a courier's form, and the box stays in the tab order for a screen reader.
      Nothing typed here could survive a save anyway — the server re-derives these from the
      master every time — so accepting keystrokes would only be a way to show something false.
    */
    if (def.provenance) {
      return field(def, { value, state: fieldState(def.key), readOnly: true });
    }

    return field(def, {
      value,
      state: fieldState(def.key),
      onInput: (next) => {
        model.header[def.key] = next;
        // Typing over a master-filled value makes it hand-entered again, and the
        // provenance mark has to go with it.
        if (model.provenance[def.key]) delete model.provenance[def.key];
        touch();
      },
    });
  }

  /**
   * Let go of a customer, and of what choosing it filled in.
   *
   * Which fields those are is decided in shared/customer-fields.js, where it can be tested without a
   * browser. What belongs here is only the part that needs one: the values are pushed into
   * the inputs already on screen rather than repainted, because this runs on a keystroke in
   * the customer box and a repaint would take the caret with it.
   */
  function releaseCustomer(key) {
    if (!isLinked(model.header, key)) return;

    model.header[key] = '';
    for (const filled of fieldsToRelease(model.header, model.provenance, key)) {
      model.header[filled] = '';
      delete model.provenance[filled];
      fieldNodes.get(filled)?.applyValue?.('');
    }
  }

  /**
   * Fill in what choosing a customer decides.
   *
   * With the mapping the server uses — shared/customer-fields.js — so what appears here the
   * moment somebody picks an account is what the next save will store. The server decides it
   * again regardless; this is only so nobody watches the address change under them after a
   * round trip.
   *
   * Into the boxes already on screen, like releaseCustomer, not by repainting the form. The
   * repaint took the whole page down and put it back while the person was looking at it: the
   * form flickered, the scroll position went with the old nodes, and they were left somewhere
   * near the top instead of beside the address they had just filled.
   */
  function applyCustomer(key, customer) {
    const filled = fieldsFromCustomer(customer, key);
    model.header[key] = customer.customer_code;
    Object.assign(model.header, filled);
    model.provenance = {
      ...model.provenance,
      ...Object.fromEntries((CUSTOMER_FIELDS[key] || []).map((field) => [field, 'MASTER'])),
    };
    for (const [filledKey, value] of Object.entries(filled)) {
      const node = fieldNodes.get(filledKey);
      node?.applyValue?.(value);
      node?.applyState?.(fieldState(filledKey));
    }
    fieldNodes.get(key)?.applyState?.(fieldState(key));
  }

  /*
    The whole form, rebuilt — only for the first paint and for a change of purpose, which
    changes which fields there are. Anything that only changes values goes into the boxes
    already on screen instead.

    Even then the page holds its place — see keepingPlace.
  */
  function paintForm() {
    keepingPlace(formHost, buildForm);
  }

  function buildForm() {
    clear(formHost);
    fieldNodes.clear();
    /*
      Fields this build does not know about are left off the form.

      The template is data and outlives the code that wrote it, so a published form can
      describe a field the app has since deleted. Validation ignores it, the review card
      omits it, no mail carries it — so offering it is inviting somebody to type into a box
      whose contents go nowhere. On 8 Sep that was a Remarks field on UAT, deleted a fortnight
      earlier, presented to a requester under its own copy key because the copy had gone too.

      The server decides which those are (it has both the template and the field set) and the
      banner below tells the person why the form looks thin.
    */
    const unknown = new Set(cfg.form?.unknown_fields || []);
    const sections = fieldsBySection(template, requirements)
      .map((section) => ({ ...section, fields: section.fields.filter((f) => !unknown.has(f.key)) }))
      .filter((section) => section.fields.length > 0);

    // Attachments belong with the justification: they are the evidence for it. They were a
    // section of their own, which put a mostly-empty upload panel at the same level as the
    // items — more prominent than the thing it supports.
    const attachmentHome = sections.find((section) => section.id === 'purpose')
      || sections[sections.length - 1];

    // The same sections are a phone's steps.
    steps = stepsFromSections(sections, { returned: request.status === 'RETURNED' });
    attachmentsStep = attachmentHome?.id || null;

    for (const section of sections) {
      formHost.append(h('section', {
        class: 'card',
        dataset: { step: section.id },
        style: { marginBottom: 'var(--s-4)' },
      },
        // Focusable so a phone can move focus here when the step changes.
        h('h2', { class: 'card__title', tabindex: '-1', style: { marginBottom: 'var(--s-3)' } },
          section.id === 'sold_to' ? t('request.sectionSoldTo')
            : section.id === 'ship_to' ? t('request.sectionShipTo')
            : section.id === 'purpose' ? t('request.sectionPurpose', { purpose: request.purpose })
              : t('request.sectionHeader')),
        h('div', { class: 'form-grid' }, ...section.fields.map(renderField)),
        section === attachmentHome && attachments));
    }

    // Line grid is rebuilt with the purpose's column set.
    const columns = visibleLineColumns(template, requirements);
    grid = lineGrid({
      columns,
      requirements,
      lines: model.lines,
      validation,
      staleAfterDays: cfg.master?.stale_after_days,
      onChange: (lines) => {
        model.lines = lines;
        // The total moves the instant the item does. The server's figure replaces it a beat
        // later; they agree, and the beat is the difference between fluid and laggy.
        paintTotals(localTotals(lines));
        // Adding, editing or removing an item is a deliberate act with an explicit
        // confirmation behind it — worth a write, and cheap: the audit trail folds a run
        // of them into one editing-session event.
        dirty = true;
        void flush();
      },
    });
    formHost.append(h('section', { class: 'card', dataset: { step: 'items' } }, grid));

    // A change of purpose can take a section away; the phone stays on a step that exists.
    if (currentStep) applyStep(currentStep, { scroll: false, force: true });
  }

  // --- steps, on a phone ------------------------------------------------------
  //
  // A desk shows every section at once and none of this changes what it sees: the classes set
  // here are only read inside the phone media query. See stepper.js for why.

  const STEP_KEY = `nvf.step.${request.id}`;
  function rememberStep(id) {
    try { localStorage.setItem(STEP_KEY, id); } catch { /* private mode: land on the first */ }
  }
  function recallStep() {
    try { return localStorage.getItem(STEP_KEY); } catch { return null; }
  }

  /** Every step but Review, which is a screen of its own. */
  const formSteps = () => steps.filter((step) => step.id !== 'review');

  /** Put a step on screen. */
  function applyStep(id, { scroll = true, force = false } = {}) {
    const list = formSteps();
    const target = list.find((step) => step.id === id)?.id || list[0]?.id;
    if (!target) return;
    const changed = target !== currentStep;
    if (!changed && !force) return;
    currentStep = target;
    for (const el of wrap.querySelectorAll('[data-step]')) {
      el.classList.toggle('is-current-step', el.dataset.step === target);
    }
    rememberStep(target);
    paintSteps();
    if (changed && scroll && isPhone()) {
      window.scrollTo({ top: 0 });
      /*
        Said, as well as shown, for anyone who cannot see the strip change — and somewhere
        for focus to be: the button that was pressed has just been redrawn. The step's own
        heading where it has one, otherwise the step itself (Fix has a banner, not a heading).
      */
      const place = wrap.querySelector(`[data-step="${target}"] h2`)
        || wrap.querySelector(`[data-step="${target}"]`);
      if (place) {
        if (!place.hasAttribute('tabindex')) place.setAttribute('tabindex', '-1');
        place.focus({ preventScroll: true });
      }
    }
  }

  /**
   * A step somebody asked for. On a phone it is a history entry of its own, so the back
   * gesture returns to the step before rather than off the form (router.js, `__onQuery`).
   */
  function goStep(id, { scroll = true } = {}) {
    if (!id) return;
    if (id === 'review') { void toReview(); return; }
    const from = currentStep;
    applyStep(id, { scroll });
    if (!isPhone() || currentStep === from) return;
    // A tap is a history entry; a move the app made itself (after a reply came back) only
    // updates the address, so the back gesture never lands on a step nobody chose.
    if (inUserAction()) {
      navigate(`/requests/${request.id}/edit?step=${encodeURIComponent(currentStep)}`);
      // The new entry says which step it came from, so the bar's Back can go back to it
      // rather than forward to it (see stepBack).
      history.replaceState({ ...(history.state || {}), nvfStep: currentStep, nvfFrom: from || null }, '');
    } else {
      replaceQuery({ step: currentStep });
    }
  }

  /*
    The bar's Back.

    When the step before is the one this entry was reached from, it is history's back — the
    same as the gesture — so the two never disagree. Pushing a new entry instead made
    A → B → C, Back, then the gesture go forward to C.
  */
  function stepBack(target) {
    if (isPhone() && target && history.state?.nvfFrom === target) history.back();
    else goStep(target);
  }

  async function toReview() {
    // Review reads the stored request and issues a token bound to it, so the draft has to
    // be written first — a token for content the server never saw is useless.
    if (!(await flush())) return;
    navigate(`/requests/${request.id}/review`);
    // Marked, so Review's own Back goes back here rather than stacking the form on top.
    history.replaceState({ ...(history.state || {}), nvfFromEdit: request.id }, '');
  }

  /**
   * The strip across the top and the bar along the bottom — each redrawn only when what it
   * shows has changed, for the same reason as the total bar: they hold buttons, and this runs
   * at typing speed.
   */
  function paintSteps() {
    if (!steps.length || !currentStep) return;
    const counts = issuesByStep(steps, validation, { attachmentsStep });
    const stripKey = JSON.stringify([steps.map((step) => step.id), currentStep, counts, Boolean(validation)]);
    if (stripKey !== stepperHost.dataset.painted) {
      stepperHost.dataset.painted = stripKey;
      clear(stepperHost);
      stepperHost.append(stepper({
        steps,
        current: currentStep,
        counts,
        known: Boolean(validation),
        onSelect: (id) => goStep(id),
      }));
    }

    const list = formSteps();
    const index = list.findIndex((step) => step.id === currentStep);
    const last = index === list.length - 1;
    const blocking = (validation?.todo || []).filter((item) => item.severity !== 'warning');
    const totals = validation?.totals || request.totals || {};

    const purposeWrong = blocking.some((item) => item.anchor === 'field:purpose');
    purposePill.classList.toggle('has-issues', purposeWrong);
    purposePillAlert.hidden = !purposeWrong;

    // The step list is in the key: the buttons' targets are read from it when they are built.
    const barKey = JSON.stringify([
      list.map((step) => step.id), index, Boolean(validation), blocking.map((item) => item.anchor), totals.inr,
    ]);
    if (barKey === stepNav.dataset.painted) return;
    stepNav.dataset.painted = barKey;
    clear(stepNav);
    mount(stepNav,
      h('button', {
        class: 'stepnav__back',
        type: 'button',
        disabled: index <= 0,
        'aria-label': t('common.back'),
        onClick: () => stepBack(list[index - 1]?.id),
      }, icon('back', { size: 22 })),
      // What is left, and the total: one tap goes to the first thing left.
      h('button', {
        class: ['stepnav__status', blocking.length > 0 && 'has-issues'],
        type: 'button',
        disabled: !blocking.length,
        onClick: () => { if (blocking[0]?.anchor) jumpTo(blocking[0].anchor); },
      },
      h('span', { class: 'stepnav__total tnum' }, inr(totals.inr)),
      h('span', { class: 'stepnav__left' },
        !validation
          ? t('common.loading')
          : blocking.length
            ? [icon('alert', { size: 13 }), ' ', tn('phone.thingsLeft', blocking.length)]
            : [icon('check', { size: 13 }), ' ', t('validation.ready')])),
      h('button', {
        class: 'btn btn--primary stepnav__next',
        type: 'button',
        onClick: () => (last ? void toReview() : goStep(list[index + 1]?.id)),
      },
      h('span', {}, last ? t('phone.stepReview') : t('common.next')),
      icon('next', { size: 18 })));
  }

  /*
    The keyboard's return key moves on, on a phone.

    There is no form element to submit and nothing to submit it to, so Enter in a box did
    nothing and the only way to the next box was to find it and tap it — past the keyboard.
    It now goes to the next box in the step, and from the last one lets the keyboard go.
  */
  wrap.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !isTouch()) return;
    const box = event.target;
    if (box.tagName !== 'INPUT' || box.readOnly || box.getAttribute('aria-expanded') === 'true') return;
    event.preventDefault();
    // The box's own section: on a phone the step on screen; on a touch screen wider than a
    // phone every section is showing, and the next box is the next one in the same section.
    const scope = box.closest('[data-step]') || wrap;
    const boxes = [...scope.querySelectorAll('input, textarea, select')]
      .filter((el) => isTextEntry(el) && el.offsetParent !== null);
    const next = boxes[boxes.indexOf(box) + 1];
    if (next) next.focus();
    else box.blur();
  });

  // --- purpose switcher (still editable while a draft) ----------------------

  // Refreshed when the purpose changes: it was built once, so after a switch it went on
  // naming the old purpose above a form laid out for the new one.
  const purposeName = h('strong', { style: { fontSize: 'var(--fs-3)' } });
  const purposeMeta = h('span', { class: 'dim small' });
  // The phone's version: the purpose, as a pill beside the heading that opens the same list.
  // A problem with the purpose itself — one outside this division, say — is marked on it,
  // since it belongs to no step (paintSteps).
  const purposePillName = h('span', {});
  const purposePillAlert = h('span', { class: 'purpose-pill__alert', hidden: true }, icon('alert', { size: 14 }));
  const purposePill = h('button', {
    class: 'purpose-pill',
    type: 'button',
    'aria-label': t('phone.changePurpose'),
    dataset: { anchor: 'field:purpose' },
    onClick: () => openPurposeSwitcher(),
  }, purposePillAlert, purposePillName, icon('edit', { size: 14 }));
  function paintPurposeBar() {
    purposeName.textContent = request.purpose;
    purposePillName.textContent = request.purpose;
    purposeMeta.textContent = purposeConfig?.config_pending
      ? t('seam.pendingCheckpoint', { id: 'H1' })
      : `${purposeConfig?.order_type} · ${purposeConfig?.sales_office} (${t('request.fromPurpose')})`;
  }
  paintPurposeBar();

  const purposeBar = h('section', { class: 'card desk-only', style: { marginBottom: 'var(--s-4)' } },
    h('div', { class: 'row row--between' },
      h('div', {},
        h('div', { class: 'label' }, t('request.purposeQuestion')),
        h('div', { class: 'row' }, purposeName, purposeMeta)),
      h('button', {
        class: 'btn btn--sm',
        type: 'button',
        dataset: { anchor: 'field:purpose' },
        onClick: () => openPurposeSwitcher(),
      }, t('common.edit'))));

  function openPurposeSwitcher() {
    const list = h('div', { class: 'purpose-chips' },
      ...(cfg.purposes || []).map((purpose) => h('button', {
        class: 'purpose-chip',
        type: 'button',
        'aria-pressed': String(purpose.purpose === model.purpose),
        onClick: async () => {
          model.purpose = purpose.purpose;
          purposeConfig = purpose;
          requirements = purposeRequirements(template, purpose.purpose);
          request.purpose = purpose.purpose;
          dirty = true;
          await flush();
          paintPurposeBar();
          paintForm();
          dialog.close();
          toast(`Purpose changed to ${purpose.purpose}`, { tone: 'ok' });
        },
      },
      h('span', { class: 'purpose-chip__name' }, purpose.purpose),
      h('span', { class: 'purpose-chip__meta' }, `${purpose.order_type} · ${purpose.sales_office}`))));

    const dialog = modal({
      title: t('request.purposeQuestion'),
      body: list,
      wide: true,
      actions: [{ label: t('common.cancel'), tone: 'ghost', onClick: ({ close }) => close() }],
    });
    return dialog;
  }

  // --- actions ---------------------------------------------------------------

  const actions = [
    h('button', {
      class: 'btn btn--ghost btn--iconic',
      type: 'button',
      'aria-label': t('request.deleteDraft'),
      onClick: async () => {
        const yes = await confirmAction({
          title: t('request.deleteDraft'),
          body: t('request.deleteDraftConfirm'),
          confirmLabel: t('request.deleteDraft'),
          tone: 'bad',
        });
        if (!yes) return;
        try {
          await api.deleteRequest(request.id);
          toast('Draft deleted', { tone: 'ok' });
          navigate('/requests');
        } catch (err) {
          toastApiError(err);
        }
      },
    }, icon('trash', { size: 18 }), h('span', { class: 'btn__text' }, t('request.deleteDraft'))),
  ];

  paintForm();

  // --- what the requester is being asked to fix, when it came back ----------

  /**
   * A returned request is a live document with a note on it, so the note goes at the top
   * where the answer to "why am I looking at this again?" belongs — not in the timeline
   * three screens away.
   */
  function returnedBanner() {
    if (request.status !== 'RETURNED' || !request.return_reason) return null;
    const by = request.returned_by;
    return banner({
      tone: 'wait',
      glyph: '↰',
      title: t('request.returnedTitle'),
      meta: [
        t('request.returnedByLine', {
          name: by?.name || '—',
          role: t(ROLE_KEY[by?.role] || 'role.reviewer'),
          when: dateTime(request.returned_at),
        }),
        request.return_count > 1 ? ' · ' + tn('request.returnCount', request.return_count) : '',
      ].join(''),
      quote: request.return_reason,
      hint: t('request.returnedFixHint', {
        ref: request.ref_no,
        next: (request.round || 1) + 1,
      }),
    });
  }

  /**
   * What you changed, in your own words.
   *
   * Directly under the banner, because it is the answer to the sentence above it. Required,
   * and the rail jumps here like any other missing field — a rule enforced only at the last
   * click is a rule people meet as a refusal rather than as a question.
   *
   * It is the first thing the reviewer and every approver read on the next round, and the app
   * computes a field diff to go with it. The two answer different questions: the diff says
   * what moved, this says why, and an approver deciding whether to re-read the whole form
   * needs the second one.
   */
  /**
   * Built once and updated in place — never rebuilt while somebody is typing in it.
   *
   * The first version was reconstructed on every revalidate, the same way the rail is, and a
   * textarea that is replaced mid-word loses the cursor. Nikita sent a request back, Constance
   * started typing what he had changed, and every keypress threw him out of the box. Same
   * discipline as `field.js`: build the node, expose `applyState`, let repaints call that.
   */
  let noteCard = null;
  function changeNoteCard() {
    if (request.status !== 'RETURNED') return null;
    if (noteCard) return noteCard;

    const errorEl = h('p', { class: 'field-error', role: 'alert', hidden: true },
      t('validation.changeNoteMissing'));

    const box = h('textarea', {
      class: 'input',
      // The card owns `change-note` — it is the scroll target the review screen links to.
      // Both carried it at first, which made the id ambiguous: `label for` resolved to the
      // section, so clicking the label focused nothing.
      id: 'change-note-field',
      rows: 3,
      maxlength: 600,
      required: true,
      value: model.change_note || '',
      placeholder: t('round.notePlaceholder'),
      'aria-describedby': 'change-note-help',
      onInput: (event) => {
        model.change_note = event.target.value;
        dirty = true;
        void revalidate();
      },
      onBlur: () => { markTouched('change_note'); void flush(); },
    });

    noteCard = h('section', {
      class: 'card',
      id: 'change-note',
      dataset: { anchor: 'field:change_note' },
      style: { marginBottom: 'var(--s-4)' },
    },
    h('label', { class: 'label', for: 'change-note-field' },
      t('round.noteTitle'),
      h('span', { class: 'label__req', 'aria-hidden': 'true' }, ' *')),
    h('p', { class: 'help', id: 'change-note-help' }, t('round.noteHint')),
    box,
    errorEl);

    noteCard.applyState = () => {
      const state = validation?.fields?.change_note || {};
      const showError = state.state === 'error' && touched.has('change_note');
      errorEl.hidden = !showError;
      box.classList.toggle('input--error', showError);
      if (showError) box.setAttribute('aria-invalid', 'true');
      else box.removeAttribute('aria-invalid');
    };
    noteCard.applyState();
    return noteCard;
  }

  /**
   * Say when the form on screen is not the form this build describes.
   *
   * The template lives in the database and a deploy does not replace it, so the two drift
   * silently. There was already a warning for it — in the boot log, and on a tab of the admin
   * screen — and on 8 Sep neither reached the people in the room: a business review ran for
   * half an hour on field rules that had been changed a week earlier and never arrived. The
   * person who needs to know is the one filling the form in.
   */
  function staleFormBanner() {
    if (!cfg.form || cfg.form.matches_code) return null;
    return h('section', { class: 'flagbox flagbox--bad', style: { marginBottom: 'var(--s-4)' } },
      h('strong', {}, t('request.staleFormTitle')),
      h('p', {}, t('request.staleFormBody', {
        when: cfg.form.published_at ? dateTime(cfg.form.published_at) : '—',
      })),
      cfg.form.unknown_fields?.length
        ? h('p', { class: 'help' }, tn('request.staleFormDropped', cfg.form.unknown_fields.length))
        : null);
  }

  mount(wrap,
    pageHead({
      // A request that already has a number is being edited, not raised — after a send-back
      // or during review the heading should say which one.
      title: request.ref_no ? t('request.editTitle', { ref: request.ref_no }) : t('request.newTitle'),
      subtitle: t('request.purposeHint'),
      // Keeps the reference visible while scrolling a long item list.
      sticky: Boolean(request.ref_no),
      actions,
      // On a phone the purpose card is a pill here, beside where the draft was last saved.
      chips: isPhone() ? [purposePill, phoneSaved] : [],
    }),
    stepperHost,
    staleFormBanner(),
    // What came back and what they changed: the first step, on a phone.
    h('div', { dataset: { step: 'changes' } }, returnedBanner(), noteHost),
    purposeBar,
    // One column. The approval path is a strip under the purpose, the checklist is a count
    // beside the button, and every field says its own piece the moment it is left.
    chainHost,
    formHost,
    totalHost,
    stepNav);

  // The back gesture between steps: the router hands a change of query to the screen.
  wrap.__onQuery = (params) => {
    applyStep(params.get('step'));
    const focus = params.get('focus');
    if (focus) jumpTo(focus);
  };

  /*
    Where a phone lands: the step in the address (coming back from review, or the back
    gesture), else the step of the one thing it was sent here to fix, else the step last
    open for this request on this device, else the first. The address is then made to say
    so, so that coming back to this entry lands here again.
  */
  const landOn = query.get('focus');
  applyStep(query.get('step')
    || (landOn && stepForAnchor(steps, landOn, { attachmentsStep }))
    || recallStep()
    || formSteps()[0]?.id, { scroll: false, force: true });
  if (isPhone()) replaceQuery({ step: currentStep });

  // First paint asks for the current answer without writing anything — opening a draft
  // should not count as editing it. Sent here to fix one thing: go to it once that is in.
  // Only while the form is still on screen: back from here before the answer arrived, and
  // opening an item dialog over whatever page they went back to would be a surprise.
  void revalidate().then(() => { if (landOn && wrap.isConnected) jumpTo(landOn); });

  // --- when to write ---------------------------------------------------------
  //
  // Every one of these is a moment the user has stopped working on the form. None of them
  // is a keystroke.

  // Focus left the form entirely — clicking the nav, the topbar, another pane.
  wrap.addEventListener('focusout', (event) => {
    if (wrap.contains(event.relatedTarget)) return;
    if (!event.relatedTarget) return; // focus went nowhere (a closing dialog); wait
    void flush();
  });

  // The tab was hidden or the app was switched away from.
  const onVisibility = () => { if (document.visibilityState === 'hidden') flushOnUnload(); };
  document.addEventListener('visibilitychange', onVisibility);
  // The page is being closed or reloaded. `pagehide` fires where `beforeunload` does not
  // (notably iOS Safari), and neither can await, hence the keepalive write.
  window.addEventListener('pagehide', flushOnUnload);

  wrap.__cleanup = () => {
    save.cancel();
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', flushOnUnload);
    // Navigating within the app: a real write, since the page is not going away.
    void flush();
  };
  return wrap;
}
