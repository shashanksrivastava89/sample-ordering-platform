/**
 * Sent to the current approver on submit and at each subsequent step.
 *
 * The whole review card is in the body and the decision buttons are in the body, because
 * the target reader is someone who will never open the app. "Open the app" is offered
 * last, as an alternative, not as the primary action.
 */

import { layout, reviewCardHtml, reviewCardText, button, escapeHtml, url } from '../render.js';
import { t } from '../../../shared/copy.js';
import { inr, fileSize, date } from '../../../shared/format.js';
import { MAIL_PALETTE } from '../../../shared/status-map.js';

const FONT = 'Arial, Helvetica, sans-serif';
const P = MAIL_PALETTE;

export default {
  key: 'approval-needed',

  /**
   * A resubmission says so in the subject line.
   *
   * An approver scanning an inbox has to know before opening it that this is the same
   * reference coming round again — otherwise it reads as a duplicate and gets left.
   */
  subject({ model, step }) {
    const vars = {
      ref: model.ref_no,
      total: inr(model.totals.inr),
      purpose: model.purpose,
    };
    const isReview = step?.source === 'SALES_ADMIN';
    if ((model.round?.number || 1) > 1) {
      return t(isReview ? 'mail.subjectResubmittedReview' : 'mail.subjectResubmitted', vars);
    }
    // A reviewer is being asked to review, not to approve. The copy for this had existed
    // since the review step did and had never been wired to anything.
    return t(isReview ? 'mail.subjectReview' : 'mail.subjectApproval', vars);
  },

  render({ model, recipient, token, region, step, attachments = [], omitted = [] }) {
    const approveUrl = url(`/a/${token}?d=approve`);
    const rejectUrl = url(`/a/${token}?d=reject`);
    const returnUrl = url(`/a/${token}?d=return`);
    const reviewUrl = url(`/#/requests/${model.id}/decide`);
    const isReview = step?.source === 'SALES_ADMIN';
    const round = model.round || {};
    const again = (round.number || 1) > 1;
    // Somebody who signed an earlier round is being asked again, and should be told that
    // rather than left to notice it. Their decision on this round is a fresh one.
    const approvedBefore = again
      ? (model.chain || []).some((s) => s.assignee_email === recipient.email && s.status === 'APPROVED')
      : false;

    // The files are attached to this message; naming them in the body means an approver
    // knows what they are looking for before they scroll, and a client that strips
    // attachments still leaves a record of what was sent.
    const attachmentHtml = attachments.length === 0 && omitted.length === 0 ? '' : `
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:0 0 20px;">
        <tr><td style="padding:12px 16px;background:${P.muted.bg};border-radius:8px;">
          <div style="font:700 12px ${FONT};color:${P.muted.fg};text-transform:uppercase;letter-spacing:.04em;">${escapeHtml(t('mail.attachmentsTitle'))}</div>
          ${attachments.map((a) => `<div style="margin-top:6px;font:400 14px ${FONT};color:${P.ink.fg};">${escapeHtml(a.filename)} <span style="color:${P.muted.fg};">(${escapeHtml(fileSize(a.size))})</span></div>`).join('')}
          ${omitted.length ? `
          ${omitted.map((a) => `<div style="margin-top:6px;font:400 14px ${FONT};color:${P.ink.fg};">${escapeHtml(a.filename)} <span style="color:${P.muted.fg};">(${escapeHtml(fileSize(a.size))})</span></div>`).join('')}
          <div style="margin-top:8px;font:400 13px ${FONT};color:${P.wait.fg};">
            ${escapeHtml(t('mail.attachmentsTooLarge'))}
            <a href="${escapeHtml(url(`/#/requests/${model.id}`))}" style="color:${P.info.fg};">${escapeHtml(t('mail.viewInApp'))}</a>
          </div>` : ''}
        </td></tr>
      </table>`;

    const bodyHtml = `
      <p style="margin:0 0 8px;font:400 15px ${FONT};color:${P.ink.fg};">${escapeHtml(t('mail.greeting', { name: recipient.name }))}</p>
      <p style="margin:0 0 20px;font:400 15px ${FONT};color:${P.ink.fg};">
        ${escapeHtml(again
          ? t('mail.resubmittedBody', { requester: model.requester.name, ref: model.ref_no, n: round.number })
          : isReview
            ? t('mail.reviewBody', { requester: model.requester.name })
            : t('mail.approvalBody', { requester: model.requester.name }))}
        ${escapeHtml(again ? '' : isReview ? t('mail.reviewAction') : t('mail.approvalAction'))}
      </p>

      ${again ? roundHtml(model, round, approvedBefore) : ''}

      ${isReview ? `
      <p style="margin:0 0 8px;">${button(reviewUrl, t('mail.reviewCta'), { tone: 'info' })}</p>
      <p style="margin:0 0 14px;font:400 13px ${FONT};color:${P.muted.fg};">${escapeHtml(t('mail.reviewCtaHint'))}</p>
      <p style="margin:0 0 8px;font:400 13px ${FONT};color:${P.muted.fg};">${escapeHtml(t('mail.reviewOrDecide'))}</p>
      ` : ''}

      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 20px;">
        <tr>
          <td style="padding-right:12px;">${button(approveUrl, isReview ? t('approval.reviewPassOn') : t('approval.approve'), { tone: 'ok' })}</td>
          <td style="padding-right:12px;">${button(returnUrl, t('approval.sendBack'), { tone: 'wait' })}</td>
          ${isReview ? '' : `<td>${button(rejectUrl, t('approval.reject'), { tone: 'bad' })}</td>`}
        </tr>
      </table>

      ${attachmentHtml}

      ${reviewCardHtml(model)}

      <p style="margin:20px 0 0;font:400 13px ${FONT};color:${P.muted.fg};">
        <a href="${escapeHtml(url(`/#/requests/${model.id}`))}" style="color:${P.info.fg};">${escapeHtml(t('mail.viewInApp'))}</a>
      </p>`;

    return {
      html: layout({
        title: this.subject({ model }),
        preheader: `${model.purpose} · ${inr(model.totals.inr)} · ${model.requester.name}`,
        bodyHtml,
        region,
      }),
      text: [
        t('mail.greeting', { name: recipient.name }),
        again
          ? t('mail.resubmittedBody', { requester: model.requester.name, ref: model.ref_no, n: round.number })
          : isReview
            ? t('mail.reviewBody', { requester: model.requester.name })
            : t('mail.approvalBody', { requester: model.requester.name }),
        ...(again ? threadText(model.thread || []) : []),
        ...(again ? roundText(round) : []),
        '',
        ...(isReview ? [`${t('mail.reviewCta')}: ${reviewUrl}`, '', t('mail.reviewOrDecide')] : []),
        `${isReview ? t('approval.reviewPassOn') : t('approval.approve')}: ${approveUrl}`,
        `${t('approval.sendBack')}: ${returnUrl}`,
        ...(isReview ? [] : [`${t('approval.reject')}: ${rejectUrl}`]),
        '',
        ...(attachments.length || omitted.length
          ? [
            `${t('mail.attachmentsTitle')}: ${[...attachments, ...omitted].map((a) => a.filename).join(', ')}`,
            ...(omitted.length ? [t('mail.attachmentsTooLarge')] : []),
            '',
          ]
          : []),
        reviewCardText(model),
      ].join('\n'),
      action_url: approveUrl,
    };
  },
};

/** How many diff rows a mail carries before it stops being a mail and becomes a report. */
const MAX_DIFF_ROWS = 12;

const ROLE_KEY = {
  REVIEWER: 'role.reviewer', APPROVER: 'role.approver', CS: 'role.cs',
  REQUESTER: 'role.requester', CREATOR: 'role.raisedBy',
};

const diffLabel = (change) => (change.labelVars ? t(change.labelKey, change.labelVars) : t(change.labelKey));

const diffValue = (value, type) => {
  if (value === null || value === undefined || value === '') return t('round.diffEmpty');
  if (type === 'inr') return inr(value);
  if (type === 'date') return date(value);
  return String(value);
};

/**
 * What changed, above the form.
 *
 * The note first, in the requester's own words, then the computed diff. They answer
 * different questions — the note says where to look, the diff says they have been told
 * everything — and an approver reading this on a phone needs both before the form, not
 * after eight hundred pixels of it.
 */
function roundHtml(model, round, approvedBefore) {
  const changes = round.changes || [];
  const shown = changes.slice(0, MAX_DIFF_ROWS);
  const more = changes.length - shown.length;

  const rows = shown.map((change) => `
    <tr>
      <td style="padding:6px 10px 6px 0;font:400 13px ${FONT};color:${P.muted.fg};vertical-align:top;">${escapeHtml(diffLabel(change))}</td>
      <td style="padding:6px 10px 6px 0;font:400 13px ${FONT};color:${P.muted.fg};text-decoration:line-through;vertical-align:top;">${escapeHtml(diffValue(change.before, change.type))}</td>
      <td style="padding:6px 0;font:700 13px ${FONT};color:${P.ink.fg};vertical-align:top;">${escapeHtml(diffValue(change.after, change.type))}</td>
    </tr>`).join('');

  return `
    <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:0 0 20px;">
      <tr><td style="padding:14px 16px;background:${P.info.bg};border-radius:8px;">
        <div style="font:700 12px ${FONT};color:${P.info.fg};text-transform:uppercase;letter-spacing:.04em;">${escapeHtml(t('round.resubmittedTitle'))}</div>

        ${approvedBefore && round.previous ? `<p style="margin:8px 0 0;font:400 13px ${FONT};color:${P.ink.fg};">${escapeHtml(t('mail.resubmittedYouApproved', { prev: round.previous.round, when: date(round.previous.ended_at) }))}</p>` : ''}

        ${threadHtml(model.thread || [])}

        ${rows ? `
        <div style="margin-top:12px;font:700 12px ${FONT};color:${P.muted.fg};">${escapeHtml(t('mail.resubmittedDiff'))}</div>
        <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin-top:4px;">${rows}</table>` : `
        <p style="margin:10px 0 0;font:400 13px ${FONT};color:${P.muted.fg};">${escapeHtml(t('round.diffNone'))}</p>`}

        ${more > 0 ? `<p style="margin:8px 0 0;font:400 13px ${FONT};color:${P.muted.fg};">${escapeHtml(t('mail.resubmittedMore', { n: more }))}</p>` : ''}

      </td></tr>
    </table>`;
}

/**
 * The conversation, as a column of messages.
 *
 * Who said what, in what capacity, in order. A table per message rather than a blockquote,
 * because Outlook does not indent blockquotes and the whole point is that each message
 * reads as somebody speaking.
 */
function threadHtml(thread) {
  if (!thread.length) return '';
  return thread.map((item) => {
    const sentBack = item.kind === 'sent_back';
    const tone = sentBack ? P.wait : P.ink;
    const verb = sentBack
      ? t('round.threadSentBack', { n: item.round })
      : t('round.threadNote', { n: item.round });
    return `
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin-top:10px;">
        <tr>
          <td style="width:4px;background:${sentBack ? P.wait.fg : P.info.fg};border-radius:2px;"></td>
          <td style="padding:6px 10px;">
            <div style="font:700 13px ${FONT};color:${P.ink.fg};">${escapeHtml(item.by || '—')}
              <span style="font:400 12px ${FONT};color:${P.muted.fg};"> · ${escapeHtml(t(ROLE_KEY[item.role] || 'role.reviewer'))} · ${escapeHtml(verb)}${item.at ? ` · ${escapeHtml(date(item.at))}` : ''}</span>
            </div>
            <div style="margin-top:2px;font:400 14px ${FONT};color:${tone.fg === P.wait.fg ? P.ink.fg : tone.fg};">${escapeHtml(item.text || '—')}</div>
          </td>
        </tr>
      </table>`;
  }).join('');
}

function threadText(thread) {
  return thread.flatMap((item) => [
    '',
    `${item.by || '—'} (${t(ROLE_KEY[item.role] || 'role.reviewer')}) — ${item.kind === 'sent_back'
      ? t('round.threadSentBack', { n: item.round })
      : t('round.threadNote', { n: item.round })}${item.at ? ` · ${date(item.at)}` : ''}:`,
    `  ${item.text || '—'}`,
  ]);
}

function roundText(round) {
  const lines = [];
  const changes = round.changes || [];
  if (changes.length) {
    lines.push('', `${t('mail.resubmittedDiff')}:`);
    for (const change of changes.slice(0, MAX_DIFF_ROWS)) {
      lines.push(`  ${diffLabel(change)}: ${diffValue(change.before, change.type)} → ${diffValue(change.after, change.type)}`);
    }
    if (changes.length > MAX_DIFF_ROWS) {
      lines.push(`  ${t('mail.resubmittedMore', { n: changes.length - MAX_DIFF_ROWS })}`);
    }
  }
  return lines;
}
