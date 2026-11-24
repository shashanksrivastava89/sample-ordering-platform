/**
 * Nudge after the SLA elapses (default 3 business days, configurable).
 *
 * Same buttons as the original mail — a reminder that makes you go find the first email
 * is not a reminder. The waiting time is stated plainly rather than escalated in tone.
 */

import { layout, reviewCardHtml, reviewCardText, button, escapeHtml, url } from '../render.js';
import { t } from '../../../shared/copy.js';
import { inr } from '../../../shared/format.js';
import { MAIL_PALETTE } from '../../../shared/status-map.js';

const FONT = 'Arial, Helvetica, sans-serif';
const P = MAIL_PALETTE;

export default {
  key: 'reminder',

  subject({ model, days }) {
    return t('mail.subjectReminder', { ref: model.ref_no, days });
  },

  render({ model, recipient, token, region, days }) {
    const approveUrl = url(`/a/${token}?d=approve`);
    const rejectUrl = url(`/a/${token}?d=reject`);

    const bodyHtml = `
      <p style="margin:0 0 8px;font:400 15px ${FONT};color:${P.ink.fg};">${escapeHtml(t('mail.greeting', { name: recipient.name }))}</p>
      <p style="margin:0 0 20px;padding:12px 14px;background:${P.wait.bg};border-radius:8px;font:400 15px ${FONT};color:${P.wait.fg};">
        ◐ ${escapeHtml(t('mail.reminderBody', { days }))}
      </p>

      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 20px;">
        <tr>
          <td style="padding-right:12px;">${button(approveUrl, t('approval.approve'), { tone: 'ok' })}</td>
          <td>${button(rejectUrl, t('approval.reject'), { tone: 'bad' })}</td>
        </tr>
      </table>

      ${reviewCardHtml(model)}`;

    return {
      html: layout({
        title: this.subject({ model, days }),
        preheader: t('mail.reminderBody', { days }),
        bodyHtml,
        region,
      }),
      text: [
        t('mail.greeting', { name: recipient.name }),
        t('mail.reminderBody', { days }),
        '',
        `Approve: ${approveUrl}`,
        `Reject:  ${rejectUrl}`,
        '',
        reviewCardText(model),
      ].join('\n'),
      action_url: approveUrl,
    };
  },
};
