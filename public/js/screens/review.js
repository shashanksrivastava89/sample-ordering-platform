/**
 * Review before submitting.
 *
 * "This is exactly what approvers will see" is meant literally — the card on this screen
 * and the card in the approval email are rendered from the same model. The submit button
 * carries the consequence with it ("Submitting will route to: L1 Ranbir Barrqushi → L2 Feargal
 * Sharma"), and it is gated by a confirmation token bound to the content shown here, so
 * a draft that changed in another tab cannot be submitted from a stale review.
 */

import { h } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import { inr } from '/shared/format.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { config, template as getTemplate } from '../store.js';
import { purposeRequirements } from '../template-view.js';
import { stepper, requestSteps, issuesByStep } from '../components/stepper.js';
import { icon } from '../components/icons.js';
import { pageHead } from '../components/layout.js';
import { reviewCard } from '../components/review-card.js';
import { chainConsequence } from '../components/chain.js';
import { toast, toastApiError } from '../components/toast.js';
import { modal } from '../components/modal.js';
import { emptyState } from '../components/empty-state.js';
import { roundCard } from '../components/round-card.js';

export default async function reviewScreen(ctx) {
  const { id } = ctx.params;
  const { model, validation, confirmation_token: token, ref_preview: refPreview } =
    await api.reviewRequest(id);

  const blocking = (validation.todo || []).filter((item) => item.severity !== 'warning');

  /**
   * Built per call, not cloned.
   *
   * This screen shows the same control at the top and at the bottom of a long card, and it
   * used to render the second one with cloneNode(true). That copies the element and not its
   * listeners — h() binds with addEventListener — so the button a reader actually reaches,
   * after scrolling past everything, was the dead one.
   */
  const backButton = () => h('button', {
    class: 'btn',
    type: 'button',
    onClick: backToEdit,
  }, `← ${t('review.backToEdit')}`);

  /*
    Back to the form: history's back when that is where this page was opened from, so the
    button and the back gesture agree — pushing the form again made the gesture return here.
    Otherwise (a link, a reload) the form is opened fresh.
  */
  function backToEdit() {
    if (history.state?.nvfFromEdit === id) history.back();
    else navigate(`/requests/${id}/edit`);
  }

  const printButton = h('button', {
    class: 'btn btn--ghost desk-only',
    type: 'button',
    onClick: () => window.print(),
  }, t('common.print'));

  // Round 2 and beyond is a different act with a different cost, and the button says so.
  const again = (model?.round?.number || 1) > 1 || model?.status === 'RETURNED';
  const submitLabel = again ? t('request.resubmit') : t('review.submit');

  let submitting = false;
  const submitButton = h('button', {
    class: 'btn btn--primary btn--touch',
    type: 'button',
    disabled: !validation.can_submit || submitting,
    onClick: submit,
  }, submitLabel);
  // The same button in the phone's bottom bar. Both are always in the same state.
  const phoneSubmitLabel = h('span', {}, submitLabel);
  const phoneSubmit = h('button', {
    class: 'btn btn--primary stepnav__next',
    type: 'button',
    disabled: !validation.can_submit,
    onClick: submit,
  }, phoneSubmitLabel, icon('check', { size: 18 }));

  function showSubmitting(on) {
    for (const button of [submitButton, phoneSubmit]) button.disabled = on || !validation.can_submit;
    submitButton.textContent = on ? t('review.submitting') : submitLabel;
    phoneSubmitLabel.textContent = on ? t('review.submitting') : submitLabel;
  }

  async function submit() {
    if (submitting) return;
    submitting = true;
    showSubmitting(true);
    try {
      const result = await api.submitRequest(id, token);
      showSubmitted(result);
    } catch (err) {
      submitting = false;
      showSubmitting(false);
      if (err.status === 409) {
        // The draft moved under us. Reloading the review is the honest recovery.
        toastApiError(err);
        navigate(`/requests/${id}/edit`);
        return;
      }
      toastApiError(err);
    }
  }

  function showSubmitted(result) {
    const request = result.request;
    const first = (request.steps || []).find((s) => s.status === 'CURRENT');
    modal({
      title: t('review.submittedTitle'),
      body: h('div', { class: 'stack' },
        h('p', {}, t('review.submittedBody', {
          ref: request.ref_no,
          name: first?.assignee_name || '—',
        })),
        h('p', { class: 'help' }, t('seam.mailDev'))),
      actions: [
        {
          label: t('review.newAnother'),
          tone: 'ghost',
          onClick: ({ close }) => { close(); navigate('/new'); },
        },
        {
          label: t('review.viewRequest'),
          tone: 'primary',
          autofocus: true,
          onClick: ({ close }) => { close(); navigate(`/requests/${request.id}`); },
        },
      ],
      onClose: () => navigate(`/requests/${request.id}`),
    });
    window.dispatchEvent(new CustomEvent('nvf:counts-changed'));
    toast(t('review.toastSubmitted', { ref: request.ref_no }), { tone: 'ok' });
  }

  const consequence = validation.can_submit
    ? h('div', { class: 'consequence' },
      again
        ? h('div', {},
          h('strong', {}, t('round.routesToAgain', { n: (model.round?.number || 1) + 1 })),
          h('div', { style: { marginTop: 'var(--s-1)' } },
            chainConsequence(validation.chain?.steps || [])))
        : h('strong', {}, chainConsequence(validation.chain?.steps || [])))
    : h('div', { class: 'flagbox flagbox--bad' },
      h('strong', {}, blocking.length === 1
        ? t('validation.railTitle')
        : t('validation.railTitlePlural', { n: blocking.length })),
      // Listed here, where the button is, rather than in a column of their own.
      h('ul', { class: 'stack stack--sm', style: { marginTop: 'var(--s-2)' } },
        ...blocking.map((item) => h('li', {},
          // The form opens at the thing to fix — on a phone, at its step — once it has
          // loaded, rather than scrolling to it on a timer and hoping it had.
          h('a', {
            href: `#/requests/${id}/edit?focus=${encodeURIComponent(item.anchor || '')}`,
          }, itemText(item)),
          /*
            And what to do about it, where the rule knows.

            Most items need no more than their own message — a required field is answered by
            filling it in. A few are not the requester's to fix at all: an order above the
            top band of the approval matrix has no agreed path, and the sentence that says
            so also says that splitting the order is not a workaround. That sentence was
            written months ago and rendered nowhere, so the wall was hit on 8 Sep with no
            indication of who could take it down.
          */
          item.fix && h('p', { class: 'help' }, item.fix)))),
      h('p', { class: 'help' }, t('review.fixFirst')));

  if (!model) {
    return emptyState({ title: t('errors.notFoundTitle'), body: t('errors.notFoundBody') });
  }

  /*
    On a phone this is the last step of the strip the form shows, so the map somebody has
    been following does not change at the final screen. The other steps go back to the form
    at that step, and the bar along the bottom holds the way back and the button.
  */
  const template = getTemplate();
  const steps = requestSteps({
    template,
    requirements: purposeRequirements(template, model.purpose),
    returned: model.status === 'RETURNED',
    unknown: config()?.form?.unknown_fields || [],
  });
  const sectionIds = steps.map((step) => step.id).filter((stepId) => !['changes', 'items', 'review'].includes(stepId));
  const counts = issuesByStep(steps, validation, {
    attachmentsStep: sectionIds.includes('purpose') ? 'purpose' : sectionIds[sectionIds.length - 1],
  });
  const stepStrip = h('div', { class: 'editor__steps' }, stepper({
    steps,
    current: 'review',
    counts,
    onSelect: (stepId) => {
      if (stepId !== 'review') navigate(`/requests/${id}/edit?step=${encodeURIComponent(stepId)}`);
    },
  }));

  const phoneBar = h('div', { class: 'stepnav' },
    h('button', {
      class: 'stepnav__back',
      type: 'button',
      'aria-label': t('review.backToEdit'),
      onClick: backToEdit,
    }, icon('back', { size: 22 })),
    // What is left goes to the first of it, the same as on the form.
    h('button', {
      class: ['stepnav__status', blocking.length > 0 && 'has-issues'],
      type: 'button',
      disabled: !blocking.length,
      onClick: () => navigate(`/requests/${id}/edit?focus=${encodeURIComponent(blocking[0]?.anchor || '')}`),
    },
      h('span', { class: 'stepnav__total tnum' }, inr(model.totals?.inr)),
      h('span', { class: 'stepnav__left' },
        blocking.length
          ? [icon('alert', { size: 13 }), ' ', tn('phone.thingsLeft', blocking.length)]
          : [icon('check', { size: 13 }), ' ', t('validation.ready')])),
    phoneSubmit);

  // One column. The card carries the approval path itself, and what is left to fix — if
  // anything is — sits with the button it is stopping rather than in a column of its own.
  return h('div', { class: 'editor editor--review' },
    pageHead({
      title: again ? t('round.reviewTitleAgain') : t('review.title'),
      subtitle: again ? t('round.reviewSubtitleAgain') : t('review.subtitle'),
      actions: [h('span', { class: 'desk-only' }, backButton()), printButton],
    }),
    stepStrip,

    h('div', { class: 'stack stack--lg' },
      // What the approvers will read before the form, above the form.
      roundCard({
        round: { ...(model.round || {}), number: (model.round?.number || 1) + (again ? 1 : 0) },
        thread: model.thread,
        requester: model.owner?.name || model.requester?.name,
        when: new Date().toISOString(),
        actions: [
          h('button', {
            class: 'btn btn--sm btn--ghost',
            type: 'button',
            // `#change-note` after a hash route is part of the route, and matched nothing.
            onClick: () => navigate(`/requests/${id}/edit?focus=${encodeURIComponent('field:change_note')}`),
          }, t('round.editNote')),
        ],
      }),
      reviewCard({ ...model, ref_no: model.ref_no || refPreview }),
      h('div', { class: 'card' },
        consequence,
        // On a phone these are in the bar along the bottom.
        h('div', { class: 'btn-row desk-only' }, submitButton, backButton()))),
    phoneBar);
}

/** The text of one outstanding item, resolved the same way the editor resolves it. */
function itemText(item) {
  if (item.message) return item.message;
  const vars = { ...(item.messageVars || {}) };
  if (vars.field && String(vars.field).includes('.')) vars.field = t(vars.field);
  return item.messageKey ? t(item.messageKey, vars) : t('common.error');
}
