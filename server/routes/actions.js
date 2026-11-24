/**
 * Email action pages — /a/:token
 *
 * The approver's whole journey: a link in their inbox, one page showing what they are
 * deciding, and a decision. Server-rendered rather than SPA, because it has to work in
 * whatever browser the mail app opens, on a phone, on the first paint, with no framework
 * boot and no client routing.
 *
 * Easy Auth still authenticates the person before this route runs. The token proves which
 * step the link refers to; the signed-in identity proves who is acting. A valid token
 * clicked by the wrong person is refused by name, not silently accepted.
 */

import { Router } from 'express';
import { context } from './context.js';
import { wrap } from '../core/errors.js';
import { resolveActionToken, TOKEN_STATE } from '../core/tokens.js';
import { decideStep, returnToRequester, candidatesOf, csAccept } from '../core/requests.js';
import { owners } from '../core/participants.js';
import { buildReviewModel } from '../core/review.js';
import { reviewCardHtml, escapeHtml } from '../mail/render.js';
import { t, tn } from '../../shared/copy.js';
import { requestStatus } from '../../shared/status-map.js';
import { inr, dateTime } from '../../shared/format.js';

/** Minimal shell. Theme boot matches the SPA's so a phone in dark mode stays dark. */
function page({ title, body, tone = 'info' }) {
  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="/ds/styles.css"><link rel="stylesheet" href="/css/tokens.css">
<link rel="stylesheet" href="/css/action.css">
<script>
  // Same rule as the app: stored preference wins, otherwise follow the system.
  (function () {
    try {
      var pref = localStorage.getItem('nvf.theme');
      var dark = pref === 'dark' || (pref !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
      document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    } catch (e) { /* private mode — keep the light default */ }
  })();
</script>
</head>
<body class="action-page" data-tone="${escapeHtml(tone)}">
<main class="action-shell">
${body}
</main>
</body>
</html>`;
}

function noticePage({ title, message, detail, tone = 'info', requestId }) {
  const link = requestId
    ? `<p class="action-links"><a href="/#/requests/${escapeHtml(requestId)}">${escapeHtml(t('mail.viewInApp'))}</a></p>`
    : `<p class="action-links"><a href="/">${escapeHtml(t('errors.notFoundCta'))}</a></p>`;
  return page({
    title,
    tone,
    body: `
      <div class="action-card action-notice" data-tone="${escapeHtml(tone)}">
        <h1>${escapeHtml(title)}</h1>
        <p>${escapeHtml(message)}</p>
        ${detail ? `<p class="action-detail">${escapeHtml(detail)}</p>` : ''}
        ${link}
      </div>`,
  });
}

/**
 * The decision page: what it is, what happens if you say yes, and the ways to answer.
 *
 * Three answers now where there were two, and which three depends on where in the chain this
 * step sits. A reviewer is being asked whether the form is right, so they can pass it on or
 * send it back; rejecting is a decision about whether the company should give this away and
 * belongs to the approvers. An approver gets all three.
 *
 * Round two and beyond leads with what changed. Somebody opening this from their phone for
 * the second time on the same reference needs that before the form, not after it.
 */
function confirmPage({ model, step, token, preselect, isLast, nextName, isReview }) {
  const approveLabel = isReview ? t('approval.reviewPassOn') : t('approval.approve');
  const consequence = isReview
    ? (isLast
      ? t('approval.reviewPassOnLast', { ref: model.ref_no })
      : t('approval.reviewPassOnConsequence', { ref: model.ref_no, next: nextName || '—' }))
    : (isLast
      ? t('approval.approveConsequenceLast')
      : t('approval.approveConsequence', { next: nextName || '—' }));

  const round = model.round || {};
  const roundHtml = round.number > 1 ? roundBlock(model) : '';
  // Name the choice, the same way the in-app page does. "Your decision on X" describes the
  // ceremony rather than the question, and this page is often the only one somebody sees.
  const title = isReview
    ? t('approval.reviewTitleClear', { ref: model.ref_no })
    : t('approval.decisionTitleClear', { ref: model.ref_no });

  return page({
    title,
    body: `
      <form class="action-card" method="post" action="/a/${escapeHtml(token)}" id="decide">
        <header class="action-head">
          <div>
            <div class="action-eyebrow">${escapeHtml(step.title)} · ${escapeHtml(t('review.chainStep', { seq: step.seq }))}${round.number > 1 ? ` · ${escapeHtml(t('round.chip', { n: round.number }))}` : ''}</div>
            <h1>${escapeHtml(title)}</h1>
          </div>
          <div class="action-total">
            <strong>${escapeHtml(inr(model.totals.inr))}</strong>
            <span>${escapeHtml(model.purpose)}</span>
          </div>
        </header>

        ${roundHtml}

        <p class="action-consequence">${escapeHtml(consequence)}</p>
        <p class="action-consequence">${escapeHtml(t('approval.sendBackConsequence', {
          ref: model.ref_no,
          requester: model.owner.name,
          next: (round.number || 1) + 1,
        }))}</p>
        ${isReview ? '' : `<p class="action-consequence action-consequence--reject">${escapeHtml(t('approval.rejectConsequence', { requester: model.requester.name }))}</p>`}

        <label class="action-label" for="comment">${escapeHtml(t('approval.comment'))}</label>
        <p class="action-help" id="comment-help">${escapeHtml(isReview ? t('approval.commentHintReviewer') : t('approval.commentHintApprover'))}</p>
        <textarea id="comment" name="comment" rows="3" aria-describedby="comment-help"></textarea>
        <p class="action-error" id="comment-error" role="alert" hidden>${escapeHtml(t('approval.sendBackMissing', { requester: model.owner.name }))}</p>

        <div class="action-buttons">
          <button type="submit" name="decision" value="approve" class="btn btn--ok"${preselect === 'approve' ? ' autofocus' : ''}>
            ✓ ${escapeHtml(approveLabel)}
          </button>
          <button type="submit" name="decision" value="return" class="btn btn--wait"${preselect === 'return' ? ' autofocus' : ''}>
            ↰ ${escapeHtml(t('approval.sendBack'))}
          </button>
          ${isReview ? '' : `<button type="submit" name="decision" value="reject" class="btn btn--bad"${preselect === 'reject' ? ' autofocus' : ''}>
            ✕ ${escapeHtml(t('approval.reject'))}
          </button>`}
        </div>

        <div class="action-review">${reviewCardHtml(model)}</div>
      </form>

      <script>
        // Rejecting and sending back both need a reason. Enforced on the server too — this
        // only saves a round trip and keeps the message next to the field.
        document.getElementById('decide').addEventListener('submit', function (event) {
          var decision = event.submitter && event.submitter.value;
          var comment = document.getElementById('comment');
          var error = document.getElementById('comment-error');
          if ((decision === 'reject' || decision === 'return') && !comment.value.trim()) {
            event.preventDefault();
            error.hidden = false;
            comment.setAttribute('aria-invalid', 'true');
            comment.focus();
          }
        });
      </script>`,
  });
}

/** What changed since the round this person last read. Capped — the app has the full list. */
function roundBlock(model) {
  const round = model.round;
  const rows = (round.changes || []).slice(0, MAX_DIFF_ROWS).map((change) => `
    <tr>
      <td>${escapeHtml(labelFor(change))}</td>
      <td class="action-diff__before">${escapeHtml(change.before ?? t('round.diffEmpty'))}</td>
      <td class="action-diff__after">${escapeHtml(change.after ?? t('round.diffEmpty'))}</td>
    </tr>`).join('');
  const more = (round.changes || []).length - MAX_DIFF_ROWS;

  return `
    <section class="action-round">
      <h2>${escapeHtml(t('round.resubmittedTitle'))}</h2>
      ${round.change_note ? `<blockquote>${escapeHtml(round.change_note)}</blockquote>` : ''}
      ${rows ? `<table class="action-diff">
        <tr><th>${escapeHtml(t('round.diffWhat'))}</th><th>${escapeHtml(t('round.diffBefore'))}</th><th>${escapeHtml(t('round.diffAfter'))}</th></tr>
        ${rows}
      </table>` : `<p class="action-help">${escapeHtml(t('round.diffNone'))}</p>`}
      ${more > 0 ? `<p class="action-help">${escapeHtml(t('mail.resubmittedMore', { n: more }))}</p>` : ''}
      ${round.previous ? `<p class="action-help">${escapeHtml(t('mail.resubmittedPrevious', {
        prev: round.previous.round,
        name: round.previous.returned_by?.name || '',
        role: t(ROLE_KEY[round.previous.returned_by?.role] || 'role.reviewer'),
        reason: round.previous.reason || '',
      }))}</p>` : ''}
    </section>`;
}

const MAX_DIFF_ROWS = 12;
const ROLE_KEY = { REVIEWER: 'role.reviewer', APPROVER: 'role.approver', CS: 'role.cs' };

function labelFor(change) {
  return change.labelVars ? t(change.labelKey, change.labelVars) : t(change.labelKey);
}

/**
 * Customer service's page: fine to process, or send it back.
 *
 * The same two answers the queue offers, on the page a mail link lands on, because that is
 * where Nikita's team will be. The consequence of each is said above the buttons — accepting
 * ends the request and mails the named people, sending back starts the whole chain again —
 * and the reason box serves the second answer only.
 */
function csConfirmPage({ model, token, preselect, people, error }) {
  const nextRound = (model.round?.number || 1) + 1;
  return page({
    title: t('cs.acceptTitle', { ref: model.ref_no }),
    body: `
      <form class="action-card" method="post" action="/a/${escapeHtml(token)}" id="decide">
        <header class="action-head">
          <div>
            <div class="action-eyebrow">${escapeHtml(t('cs.title'))}</div>
            <h1>${escapeHtml(t('cs.emailTitle', { ref: model.ref_no }))}</h1>
          </div>
          <div class="action-total">
            <strong>${escapeHtml(inr(model.totals.inr))}</strong>
            <span>${escapeHtml(model.purpose)}</span>
          </div>
        </header>

        <p class="action-consequence">${escapeHtml(t('cs.acceptConsequence', { ref: model.ref_no }))}</p>
        <p class="action-help">${escapeHtml(t('cs.acceptTells'))} ${escapeHtml(people.map((p) => p.name).join(', '))}.</p>
        <p class="action-consequence">${escapeHtml(t('cs.sendBackConsequence', {
          ref: model.ref_no, requester: model.owner.name, next: nextRound,
        }))}</p>

        <label class="action-label" for="comment">${escapeHtml(t('cs.sendBackReason'))}</label>
        <p class="action-help" id="comment-help">${escapeHtml(t('cs.sendBackReasonHint', { requester: model.owner.name }))}</p>
        <textarea id="comment" name="comment" rows="3" aria-describedby="comment-help"${error ? ' aria-invalid="true"' : ''}></textarea>
        <p class="action-error" id="comment-error" role="alert"${error ? '' : ' hidden'}>${escapeHtml(t('cs.sendBackTooShort'))}</p>

        <div class="action-buttons">
          <button type="submit" name="decision" value="accept" class="btn btn--ok"${preselect === 'accept' ? ' autofocus' : ''}>
            ✓ ${escapeHtml(t('cs.accept'))}
          </button>
          <button type="submit" name="decision" value="return" class="btn btn--wait"${preselect === 'return' ? ' autofocus' : ''}>
            ↰ ${escapeHtml(t('cs.sendBack'))}
          </button>
        </div>

        <div class="action-review">${reviewCardHtml(model)}</div>
      </form>

      <script>
        document.getElementById('decide').addEventListener('submit', function (event) {
          var decision = event.submitter && event.submitter.value;
          var comment = document.getElementById('comment');
          var error = document.getElementById('comment-error');
          if (decision === 'return' && comment.value.trim().length < 10) {
            event.preventDefault();
            error.hidden = false;
            comment.setAttribute('aria-invalid', 'true');
            comment.focus();
          }
        });
      </script>`,
  });
}

/** What a decided step did, in the words the page uses. */
const DONE_KEY = {
  APPROVED: 'approval.stateApproved',
  REJECTED: 'approval.stateRejected',
  RETURNED: 'approval.stateReturned',
};

export function actionRoutes({ requireUser }) {
  const router = Router();

  /** Shared resolution: token state, then identity. */
  function resolve(req) {
    const ctx = context(req);
    const resolved = resolveActionToken(ctx.store, req.params.token);
    return { ctx, ...resolved };
  }

  function refusal(ctx, state, request, step, cs = false) {
    // A customer-service link on a request that is no longer approved: one answer was given.
    if (cs && state === TOKEN_STATE.ACTED) {
      return noticePage({
        title: t('cs.alreadyHandled'),
        message: t('cs.alreadyHandledBody', { status: requestStatus(request.status).label }),
        tone: request.status === 'CS_ACCEPTED' ? 'ok' : 'wait',
        requestId: request?.id,
      });
    }
    switch (state) {
      case TOKEN_STATE.UNKNOWN:
        return noticePage({
          title: t('approval.expired'),
          message: t('approval.expiredBody'),
          tone: 'muted',
        });
      case TOKEN_STATE.EXPIRED:
        return noticePage({
          title: t('approval.expired'),
          message: t('approval.expiredBody'),
          tone: 'wait',
          requestId: request?.id,
        });
      case TOKEN_STATE.ACTED:
        return noticePage({
          title: t('approval.alreadyActioned', {
            status: t(DONE_KEY[step.status] || 'approval.stateOther'),
          }),
          message: t('approval.alreadyActionedBody', {
            name: step.acted_by_name || step.assignee_name,
            when: step.acted_at ? dateTime(step.acted_at) : '',
          }),
          tone: step.status === 'REJECTED' ? 'bad' : 'ok',
          requestId: request?.id,
        });
      case TOKEN_STATE.CHANGED:
        return noticePage({
          title: t('approval.changed'),
          message: t('approval.changedBody'),
          tone: 'wait',
          requestId: request?.id,
        });
      default:
        return null;
    }
  }

  router.get('/a/:token', requireUser, wrap((req, res) => {
    const { ctx, state, request, step, cs } = resolve(req);

    const refused = refusal(ctx, state, request, step, cs);
    if (refused) return res.status(state === TOKEN_STATE.UNKNOWN ? 404 : 409).send(refused);

    if (cs) {
      // Anyone in customer service may act, the same as in the queue. The token says which
      // request; the capability says who.
      if (!ctx.capabilities.includes('request.cs')) {
        return res.status(403).send(noticePage({
          title: t('cs.notYours'),
          message: t('cs.notYoursBody', { you: ctx.user.display_name }),
          tone: 'bad',
          requestId: request.id,
        }));
      }
      return res.send(csConfirmPage({
        model: buildReviewModel(ctx.store, request),
        token: req.params.token,
        preselect: req.query.d === 'return' ? 'return' : 'accept',
        people: owners(ctx.store, request),
      }));
    }

    const mine = candidatesOf(step).some(
      (c) => String(c.email).toLowerCase() === ctx.user.email.toLowerCase()
    );
    if (!mine) {
      return res.status(403).send(noticePage({
        title: t('approval.notYours', { name: step.assignee_name }),
        message: t('approval.notYoursBody', { name: step.assignee_name, you: ctx.user.display_name }),
        tone: 'bad',
        requestId: request.id,
      }));
    }

    const model = buildReviewModel(ctx.store, request);
    const remaining = (request.steps || []).filter((s) => s.seq > step.seq && s.status === 'PENDING');
    // A reviewer is asked whether the form is right; rejecting is the approvers' question.
    const isReview = step.source === 'SALES_ADMIN';

    res.send(confirmPage({
      model,
      step,
      token: req.params.token,
      preselect: ['reject', 'return'].includes(req.query.d) ? req.query.d : 'approve',
      isLast: remaining.length === 0,
      nextName: remaining[0]?.assignee_name,
      isReview,
    }));
  }));

  router.post('/a/:token', requireUser, wrap(async (req, res) => {
    const { ctx, state, request, step, cs } = resolve(req);

    const refused = refusal(ctx, state, request, step, cs);
    if (refused) return res.status(409).send(refused);

    if (cs) {
      if (!ctx.capabilities.includes('request.cs')) {
        return res.status(403).send(noticePage({
          title: t('cs.notYours'),
          message: t('cs.notYoursBody', { you: ctx.user.display_name }),
          tone: 'bad',
          requestId: request.id,
        }));
      }
      const decision = req.body?.decision === 'return' ? 'return' : 'accept';
      const comment = String(req.body?.comment || '').trim();
      const ownerName = request.created_by_name || request.requester_name;

      if (decision === 'return') {
        if (comment.length < 10) {
          return res.status(400).send(csConfirmPage({
            model: buildReviewModel(ctx.store, request),
            token: req.params.token,
            preselect: 'return',
            people: owners(ctx.store, request),
            error: true,
          }));
        }
        const { request: returned } = await returnToRequester(
          ctx.store, ctx.providers, ctx.user, ctx.roles, request.id, comment
        );
        return res.send(noticePage({
          title: t('cs.sendBackDone', { ref: returned.ref_no, requester: ownerName }),
          message: t('cs.sendBackConsequence', {
            ref: returned.ref_no, requester: ownerName, next: (returned.round || 1) + 1,
          }),
          tone: 'wait',
          requestId: request.id,
        }));
      }

      // The same service call the queue makes — identical audit, identical mail to everyone.
      const { notified } = await csAccept(ctx.store, ctx.providers, ctx.user, ctx.roles, request.id);
      return res.send(noticePage({
        title: tn('cs.acceptDone', notified.length, { ref: request.ref_no }),
        message: t('cs.acceptedBody'),
        tone: 'ok',
        requestId: request.id,
      }));
    }

    const mine = candidatesOf(step).some(
      (c) => String(c.email).toLowerCase() === ctx.user.email.toLowerCase()
    );
    if (!mine) {
      return res.status(403).send(noticePage({
        title: t('approval.notYours', { name: step.assignee_name }),
        message: t('approval.notYoursBody', { name: step.assignee_name, you: ctx.user.display_name }),
        tone: 'bad',
        requestId: request.id,
      }));
    }

    const isReview = step.source === 'SALES_ADMIN';
    const asked = req.body?.decision;
    const decision = ['reject', 'return'].includes(asked) ? asked : 'approve';
    const comment = req.body?.comment;

    if ((decision === 'reject' || decision === 'return') && !String(comment || '').trim()) {
      const model = buildReviewModel(ctx.store, request);
      const remaining = (request.steps || []).filter((s) => s.seq > step.seq && s.status === 'PENDING');
      return res.status(400).send(confirmPage({
        model, step, token: req.params.token, preselect: decision,
        isLast: remaining.length === 0, nextName: remaining[0]?.assignee_name, isReview,
      }));
    }

    const requesterName = request.requester_name;
    // A send-back goes to whoever filled the form in, which is not always the requester.
    const ownerName = request.created_by_name || requesterName;

    /*
      Sending back, from the mail.

      The same service call the app makes, which is what "approvals work entirely from email"
      has to mean — including the expensive part. It goes back to the requester, and when they
      resubmit it walks the whole chain again, this person included. The page said so above
      the buttons rather than leaving it to be discovered afterwards.
    */
    if (decision === 'return') {
      const { request: returned } = await returnToRequester(
        ctx.store, ctx.providers, ctx.user, ctx.roles, request.id, comment
      );
      return res.send(noticePage({
        title: t('approval.sendBackDone', {
          requester: ownerName,
          next: (returned.round || 1) + 1,
        }),
        message: t('approval.sendBackConsequence', {
          ref: returned.ref_no,
          requester: ownerName,
          next: (returned.round || 1) + 1,
        }),
        tone: 'wait',
        requestId: request.id,
      }));
    }

    // The same service call the in-app decision view makes — identical validation,
    // identical state machine, identical audit, identical downstream mail.
    const result = await decideStep(
      ctx.store, ctx.providers, ctx.user, ctx.roles,
      request.id, step.seq, decision, comment, { viaToken: true }
    );

    res.send(noticePage({
      title: decision === 'reject'
        ? t('approval.doneRejected', { requester: requesterName })
        : t('approval.doneApproved'),
      message: result.outcome === 'ROUTED'
        ? t('approval.approveConsequence', { next: result.next.assignee_name })
        : result.outcome === 'APPROVED'
          ? t('approval.approveConsequenceLast')
          : t('approval.rejectConsequence', { requester: requesterName }),
      tone: decision === 'reject' ? 'bad' : 'ok',
      requestId: request.id,
    }));
  }));

  return router;
}
