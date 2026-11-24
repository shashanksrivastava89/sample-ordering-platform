/**
 * Rejection, to the requester.
 *
 * The reason is the message — it is placed above the card, not buried in the chain — and
 * the resubmit link is right there, because the next thing this person will do is fix it.
 */

import { layout, reviewCardHtml, reviewCardText, button, escapeHtml, url } from '../render.js';
import { t } from '../../../shared/copy.js';
import { MAIL_PALETTE } from '../../../shared/status-map.js';

const FONT = 'Arial, Helvetica, sans-serif';
const P = MAIL_PALETTE;

export default {
  key: 'rejected',

  subject({ model }) {
    return t('mail.subjectRejected', { ref: model.ref_no });
  },

  render({ model, recipient, region, rejectedBy, reason }) {
    const copyUrl = url(`/#/requests/${model.id}?action=copy`);

    const bodyHtml = `
      <p style="margin:0 0 8px;font:400 15px ${FONT};color:${P.ink.fg};">${escapeHtml(t('mail.greeting', { name: recipient.name }))}</p>
      <p style="margin:0 0 12px;font:400 15px ${FONT};color:${P.ink.fg};">
        ${escapeHtml(t('mail.rejectedBody', { name: rejectedBy }))}
      </p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:0 0 20px;">
        <tr><td style="padding:14px 16px;background:${P.bad.bg};border-radius:8px;">
          <div style="font:700 12px ${FONT};color:${P.bad.fg};text-transform:uppercase;letter-spacing:.04em;">${escapeHtml(t('mail.rejectedReason'))}</div>
          <div style="margin-top:6px;font:400 15px ${FONT};color:${P.ink.fg};">${escapeHtml(reason || '—')}</div>
        </td></tr>
      </table>

      <p style="margin:0 0 20px;">${button(copyUrl, t('request.copyRequest'), { tone: 'info' })}</p>

      ${reviewCardHtml(model)}`;

    return {
      html: layout({
        title: this.subject({ model }),
        preheader: reason || t('mail.rejectedBody', { name: rejectedBy }),
        bodyHtml,
        region,
      }),
      text: [
        t('mail.greeting', { name: recipient.name }),
        t('mail.rejectedBody', { name: rejectedBy }),
        `${t('mail.rejectedReason')}: ${reason || '—'}`,
        '',
        `${t('request.copyRequest')}: ${copyUrl}`,
        '',
        reviewCardText(model),
      ].join('\n'),
    };
  },
};
