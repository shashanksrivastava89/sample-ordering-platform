/**
 * Hand-off to customer service once every approval is in.
 *
 * Full detail, because CS transcribes this into SAP, and their two answers as buttons —
 * fine to process, or send it back — because they work from Outlook and will seldom open
 * the app. The reminder to keep the NVF reference in the PO field is repeated here
 * deliberately: that convention is what will let the SAP closure verifier match orders back
 * to requests when the integration lands (checkpoint H4).
 */

import { layout, reviewCardHtml, reviewCardText, button, escapeHtml, url } from '../render.js';
import { t, tn } from '../../../shared/copy.js';
import { inr } from '../../../shared/format.js';
import { MAIL_PALETTE } from '../../../shared/status-map.js';

const FONT = 'Arial, Helvetica, sans-serif';
const P = MAIL_PALETTE;

export default {
  key: 'handoff',

  subject({ model }) {
    return t('mail.subjectHandoff', { ref: model.ref_no, purpose: model.purpose });
  },

  render({ model, region, token, attachments = [], omitted = [] }) {
    const queueUrl = url('/#/cs');
    const printUrl = url(`/#/requests/${model.id}?print=1`);
    const acceptUrl = token ? url(`/a/${token}?d=accept`) : null;
    const returnUrl = token ? url(`/a/${token}?d=return`) : null;

    const bodyHtml = `
      <p style="margin:0 0 8px;font:400 15px ${FONT};color:${P.ink.fg};">${escapeHtml(t('mail.handoffGreeting'))}</p>
      <p style="margin:0 0 12px;font:400 15px ${FONT};color:${P.ink.fg};">
        ${escapeHtml(t('mail.handoffBody'))} ${escapeHtml(t('mail.handoffAction'))}
      </p>
      <p style="margin:0 0 20px;padding:12px 14px;background:${P.info.bg};border-radius:8px;font:600 14px ${FONT};color:${P.info.fg};">
        ⌗ ${escapeHtml(t('mail.handoffHint'))} — <strong>${escapeHtml(model.ref_no)}</strong>
      </p>

      ${acceptUrl ? `
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 12px;">
        <tr>
          <td style="padding-right:12px;">${button(acceptUrl, t('cs.accept'), { tone: 'ok' })}</td>
          <td>${button(returnUrl, t('cs.sendBack'), { tone: 'wait' })}</td>
        </tr>
      </table>` : ''}
      ${attachments.length ? `<p style="margin:0 0 12px;font:400 14px ${FONT};color:${P.ink.fg};">
        📎 ${escapeHtml(tn('mail.handoffFiles', attachments.length))}
        ${escapeHtml(attachments.map((a) => a.filename).join(', '))}
      </p>` : ''}
      ${omitted.length ? `<p style="margin:0 0 12px;font:400 14px ${FONT};color:${P.wait.fg};">
        ${escapeHtml(omitted.map((a) => a.filename).join(', '))} —
        ${escapeHtml(t('mail.attachmentsTooLarge'))}
      </p>` : ''}
      <p style="margin:0 0 20px;font:400 13px ${FONT};color:${P.muted.fg};">
        <a href="${escapeHtml(queueUrl)}" style="color:${P.info.fg};">${escapeHtml(t('mail.handoffCta'))}</a>
        &nbsp;·&nbsp;
        <a href="${escapeHtml(printUrl)}" style="color:${P.info.fg};">${escapeHtml(t('mail.printableCopy'))}</a>
      </p>

      ${reviewCardHtml(model)}`;

    return {
      html: layout({
        title: this.subject({ model }),
        preheader: `${model.ref_no} · ${inr(model.totals.inr)} · ${model.purpose}`,
        bodyHtml,
        region,
      }),
      text: [
        t('mail.handoffGreeting'),
        t('mail.handoffBody'),
        ...(attachments.length
          ? [`${tn('mail.handoffFiles', attachments.length)} ${attachments.map((a) => a.filename).join(', ')}`]
          : []),
        ...(omitted.length
          ? [`${omitted.map((a) => a.filename).join(', ')} — ${t('mail.attachmentsTooLarge')}`]
          : []),
        `${t('mail.handoffHint')} — ${model.ref_no}`,
        '',
        ...(acceptUrl ? [`${t('cs.accept')}: ${acceptUrl}`, `${t('cs.sendBack')}: ${returnUrl}`, ''] : []),
        reviewCardText(model),
      ].join('\n'),
      action_url: acceptUrl,
    };
  },
};
