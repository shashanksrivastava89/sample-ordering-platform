/**
 * Decision view — the in-app twin of the email confirm page.
 *
 * Same summary, same consequence text, same comment rule, same service call. An approver
 * who works in the app and one who works from their inbox are doing the identical thing,
 * and the audit trail records which route they took without treating either as lesser.
 *
 * Buttons are touch-sized here too: approvers reach this from a phone as often as a desk.
 *
 * One comment box, three answers. Pass it on, send it back, reject: each of them is a
 * sentence to the same person about the same request, so they share one place to write it
 * and one confirmation step. Asking again in a dialog — which is what send-back used to do
 * — reads as though the app was not listening the first time.
 *
 * Two audiences, one screen. The sales admin reviewing first gets every line open, an edit
 * button, and a third option — send it back — because their job is to fix requests, not
 * only to judge them. Everyone after them is confirming a decision someone has already
 * checked, so their view leads with the summary and says who checked it. The screen reads
 * `step.review_depth` for that; it does not guess from the role.
 */

import { h, clear, mount } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import { dateTime, inr } from '/shared/format.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { pageHead } from '../components/layout.js';
import { reviewCard } from '../components/review-card.js';
import { roundCard } from '../components/round-card.js';
import { statusChip, chip } from '../components/chip.js';
import { emptyState } from '../components/empty-state.js';
import { toast, toastApiError } from '../components/toast.js';
import { modal } from '../components/modal.js';
import { icon } from '../components/icons.js';
import { me, can } from '../store.js';

export default async function decisionScreen(ctx) {
  const { id } = ctx.params;
  const detail = await api.getRequest(id);
  const request = detail.request;
  const step = detail.current_step;

  if (!step) {
    return emptyState({
      glyph: '✓',
      title: t('approval.alreadyActioned', { status: request.status.toLowerCase() }),
      body: t('list.emptyInboxBody'),
      action: { label: t('review.viewRequest'), onClick: () => navigate(`/requests/${id}`) },
    });
  }

  const isMine = step.assignee_email.toLowerCase() === me().user.email.toLowerCase();
  const isAdmin = can('admin.config');

  if (!isMine && !isAdmin) {
    return emptyState({
      glyph: '⊘',
      title: t('approval.notYours', { name: step.assignee_name }),
      body: t('approval.notYoursBody', {
        name: step.assignee_name,
        you: me().user.display_name,
      }),
      action: { label: t('review.viewRequest'), onClick: () => navigate(`/requests/${id}`) },
    });
  }

  const remaining = (request.steps || []).filter((s) => s.seq > step.seq && s.status === 'PENDING');
  const isLast = remaining.length === 0;

  /** The detailed first pass, versus the confirmations that follow it. */
  const isReview = step.review_depth === 'full' || step.source === 'SALES_ADMIN';
  const canSendBack = detail.can_return;
  const round = detail.model?.round || {};
  const nextRound = (round.number || 1) + 1;
  // Who a send-back goes to: whoever filled the form in, which is not always the requester.
  const owner = detail.model?.owner?.name || request.requester_name;
  /*
    Somebody who approved an earlier round is being asked again.

    Worth saying out loud. Without it the request reads as a duplicate — the same reference,
    the same name, the same amount — and the natural response to a duplicate is to ignore it.
  */
  const approvedEarlier = (detail.timeline?.rounds || []).some((r) =>
    (r.steps || []).some((st) =>
      st.status === 'APPROVED'
      && String(st.assignee_email || '').toLowerCase() === String(me()?.user?.email || '').toLowerCase()));
  /** Who already read this in detail, for the skim view to name. */
  const reviewer = (request.steps || []).find(
    (s) => s.source === 'SALES_ADMIN' && s.status === 'APPROVED'
  );

  const host = h('div');
  let comment = '';
  let busy = false;

  const commentError = h('p', { class: 'field-error', role: 'alert', hidden: true },
    t('approval.commentMissing'));

  const commentBox = h('textarea', {
    class: 'textarea',
    id: 'decision-comment',
    rows: 3,
    'aria-describedby': 'decision-comment-help',
    onInput: (event) => {
      comment = event.target.value;
      if (comment.trim()) {
        commentError.hidden = true;
        commentBox.removeAttribute('aria-invalid');
      }
    },
  });

  /**
   * The three answers, described rather than branched on at every call site.
   *
   * `needsComment` is the only real difference in the rules: passing something on can be
   * silent, but telling someone no — or telling them to change it — without saying why is
   * the thing this whole screen exists to prevent.
   */
  const ACTIONS = {
    approve: {
      tone: 'ok',
      needsComment: false,
      label: () => (isReview ? t('approval.reviewPassOn') : `✓ ${t('approval.approve')}`),
      busyLabel: () => t('approval.approving'),
      consequence: () => (isReview
        ? (isLast
          ? t('approval.reviewPassOnLast', { ref: request.ref_no })
          : t('approval.reviewPassOnConsequence', { ref: request.ref_no, next: remaining[0].assignee_name }))
        : (isLast
          ? t('approval.approveConsequenceLast')
          : t('approval.approveConsequence', { next: remaining[0].assignee_name }))),
      run: (text) => api.decideStep(id, step.seq, 'approve', text),
      done: () => t('approval.doneApproved'),
    },
    sendBack: {
      tone: 'wait',
      needsComment: true,
      label: () => `↰ ${t('approval.sendBack')}`,
      busyLabel: () => t('approval.sendingBack'),
      consequence: () => t('approval.sendBackConsequence', {
        ref: request.ref_no, requester: owner, next: nextRound,
      }),
      missing: () => t('approval.sendBackMissing', { requester: owner }),
      run: (text) => api.returnRequest(id, text),
      done: () => t('approval.sendBackDone', { requester: owner, next: nextRound }),
    },
    reject: {
      tone: 'bad',
      needsComment: true,
      label: () => `✕ ${t('approval.reject')}`,
      busyLabel: () => t('approval.rejecting'),
      consequence: () => t('approval.rejectConsequence', { requester: request.requester_name }),
      missing: () => t('approval.commentMissing'),
      run: (text) => api.decideStep(id, step.seq, 'reject', text),
      done: () => t('approval.doneRejected', { requester: request.requester_name }),
    },
  };

  /**
   * Confirm, then act. The confirmation quotes back what was written rather than asking
   * for it again — its job is "is this what you meant?", not a second form.
   */
  function decide(kind) {
    if (busy) return;
    const action = ACTIONS[kind];
    const text = comment.trim();

    if (action.needsComment && !text) {
      commentError.textContent = action.missing();
      commentError.hidden = false;
      commentBox.setAttribute('aria-invalid', 'true');
      commentBox.focus();
      commentBox.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }

    modal({
      title: action.label().replace(/^[✓✕↰]\s*/, ''),
      body: h('div', { class: 'stack' },
        h('p', { class: 'consequence' }, action.consequence()),
        text
          ? h('div', {},
            h('div', { class: 'label' }, t('approval.confirmComment')),
            h('blockquote', { class: 'quote' }, text))
          : h('p', { class: 'help' }, t('approval.confirmNoComment'))),
      actions: [
        { label: t('common.cancel'), tone: 'ghost', onClick: ({ close }) => close() },
        {
          label: action.label().replace(/^[✓✕↰]\s*/, ''),
          tone: action.tone,
          autofocus: true,
          onClick: async ({ close, setBusy }) => {
            busy = true;
            setBusy?.(action.busyLabel());
            for (const button of buttons) button.disabled = true;
            try {
              await action.run(text);
              window.dispatchEvent(new CustomEvent('nvf:counts-changed'));
              toast(action.done(), { tone: action.tone });
              close();
              navigate('/inbox');
            } catch (err) {
              busy = false;
              setBusy?.(null);
              for (const button of buttons) button.disabled = false;
              toastApiError(err);
            }
          },
        },
      ],
    });
  }

  const approveButton = h('button', {
    class: 'btn btn--ok btn--touch',
    type: 'button',
    onClick: () => decide('approve'),
  }, ACTIONS.approve.label());

  const sendBackButton = canSendBack && h('button', {
    class: 'btn btn--wait btn--touch',
    type: 'button',
    onClick: () => decide('sendBack'),
  }, ACTIONS.sendBack.label());

  /*
    Rejecting is not the reviewer's question.

    Their pass is about whether the form is right; whether the company should give this away
    belongs to the approvers, and the state machine refuses a reviewer's rejection outright.
    Rendering a button the server will refuse is worse than not rendering it.
  */
  const rejectButton = isReview ? null : h('button', {
    class: 'btn btn--bad btn--touch',
    type: 'button',
    onClick: () => decide('reject'),
  }, ACTIONS.reject.label());

  const buttons = [approveButton, sendBackButton, rejectButton].filter(Boolean);

  /*
    On a phone the decision comes first and the request under it — the same order as the page
    an approver opens from the email, which is where most of them decide on a phone. Reading
    the request then means scrolling away from the buttons, so once they are out of sight a
    small pill offers the way back to them.
  */
  const decisionCard = h('section', { class: 'card', id: 'decision' },
    // What is being decided, in one line, for a phone — where the request itself is below
    // rather than beside. The email page opens the same way.
    h('div', { class: 'decision__summary phone-only' },
      h('div', { class: 'decision__value tnum' }, inr(detail.model?.totals?.inr ?? request.totals?.inr)),
      h('div', { class: 'dim small' }, [
        request.purpose,
        request.requester_name,
        tn('request.lineCount', (request.lines || []).length),
      ].filter(Boolean).join(' · '))),
    h('p', { class: 'consequence' }, ACTIONS.approve.consequence()),

    // One box, three answers. The hint says which of them require it rather than
    // making the reader discover that by being refused.
    h('label', { class: 'label', for: 'decision-comment' }, t('approval.comment')),
    h('p', { class: 'help', id: 'decision-comment-help' },
      isReview ? t('approval.commentHintReviewer') : t('approval.commentHintApprover')),
    commentBox,
    commentError,

    h('div', { class: 'btn-row btn-row--stack', style: { marginTop: 'var(--s-4)' } },
      approveButton,
      // The reviewer's usual answer to a problem, so it sits with the other two
      // rather than being hidden behind a menu.
      sendBackButton,
      rejectButton));

  const backToDecision = h('button', {
    class: 'jump-pill',
    type: 'button',
    hidden: true,
    onClick: () => {
      decisionCard.scrollIntoView({ block: 'start', behavior: 'smooth' });
      commentBox.focus({ preventScroll: true });
    },
  }, icon('up', { size: 16 }), t('phone.decide'));

  // Shown once the whole card is above the top of the screen, and only then.
  const placePill = () => {
    backToDecision.hidden = !decisionCard.isConnected || decisionCard.getBoundingClientRect().bottom > 0;
  };
  const watcher = typeof IntersectionObserver === 'function' ? new IntersectionObserver(placePill) : null;
  watcher?.observe(decisionCard);
  window.addEventListener('scroll', placePill, { passive: true });
  host.__cleanup = () => {
    watcher?.disconnect();
    window.removeEventListener('scroll', placePill);
  };

  clear(host);
  mount(host,
    pageHead({
      // Name the choice rather than the ceremony: "Your decision on X" told the reader
      // nothing they could act on.
      title: isReview
        ? t('approval.reviewTitleClear', { ref: request.ref_no })
        : t('approval.decisionTitleClear', { ref: request.ref_no }),
      subtitle: `${step.title} · ${t('review.chainStep', { seq: step.seq })}`,
      sticky: true,
      chips: [
        statusChip(request, {
          waitingOn: step.assignee_name,
          waitingDays: step.assigned_at
            ? Math.floor((Date.now() - new Date(step.assigned_at)) / 86400000)
            : null,
        }),
        (round.number || 1) > 1
          && chip({ glyph: '↻', tone: 'info', label: t('round.chip', { n: round.number }) }),
      ].filter(Boolean),
      actions: [h('a', { class: 'btn btn--ghost', href: `#/requests/${id}` }, t('review.viewRequest'))],
    }),

    !isMine && isAdmin && h('div', { class: 'flagbox flagbox--wait', style: { marginBottom: 'var(--s-4)' } },
      h('strong', {}, t('approval.notYours', { name: step.assignee_name })),
      h('p', {}, t('approval.actingAsAdmin'))),

    // What kind of read this is, said before the request itself.
    isReview
      ? h('section', { class: 'flagbox flagbox--info', style: { marginBottom: 'var(--s-4)' } },
        h('strong', {}, t('approval.reviewLead')),
        h('p', {}, t('approval.reviewLeadBody')))
      : reviewer && h('p', { class: 'help', style: { marginBottom: 'var(--s-3)' } },
        h('span', { 'aria-hidden': 'true' }, '✓ '),
        t('approval.skimHint', { name: reviewer.assignee_name })),

    h('div', { class: 'grid grid--split' },
      h('div', { class: 'stack' },
        // What changed since this person last read it, above the form. On a phone the form
        // is eight hundred pixels of scrolling, and the answer is at the top of it.
        roundCard({ round, thread: detail.model?.thread }),
        approvedEarlier && round.previous
          ? h('p', { class: 'help' }, t('round.youApproved', {
            prev: round.previous.round,
            when: dateTime(round.previous.ended_at),
            n: round.number,
          }))
          : null,
        reviewCard(detail.model, { showHeader: false })),

      // Sticky: this column is the reason the page exists, and the card beside it is long
      // enough that the buttons would otherwise be off screen by the time they are wanted.
      h('div', { class: 'stack side-sticky decision__act' },
        decisionCard,

        step.reminded_at && h('div', { class: 'card' },
          h('p', { class: 'small dim' },
            t('approval.reminderSent', { when: dateTime(step.reminded_at) }))))),

    backToDecision
  );

  return host;
}
