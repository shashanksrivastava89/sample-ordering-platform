/**
 * Sent back for edits, to the requester.
 *
 * Deliberately not shaped like the rejection. A rejection ends a request and offers a copy
 * link; this one is a request for work on a live document, so the reviewer's note leads,
 * the tone is amber rather than red, and the button opens the request for editing rather
 * than starting a new one. Someone skimming their inbox on a phone should be able to tell
 * these two apart from the subject line alone.
 */

import { layout, reviewCardHtml, reviewCardText, button, escapeHtml, url } from '../render.js';
import { t } from '../../../shared/copy.js';
import { MAIL_PALETTE } from '../../../shared/status-map.js';

const FONT = 'Arial, Helvetica, sans-serif';
const P = MAIL_PALETTE;

/** Who sent it back, in their own terms. Anyone in the chain can now, so it is never assumed. */
const ROLE_KEY = { REVIEWER: 'role.reviewer', APPROVER: 'role.approver', CS: 'role.cs' };

export default {
  key: 'returned',

  subject({ model }) {
    return t('mail.subjectReturned', { ref: model.ref_no });
  },

  render({ model, recipient, region, returnedBy, returnedByRole, reason }) {
    const role = t(ROLE_KEY[returnedByRole] || 'role.reviewer');
    const editUrl = url(`/#/requests/${model.id}/edit`);

    const bodyHtml = `
      <p style="margin:0 0 8px;font:400 15px ${FONT};color:${P.ink.fg};">${escapeHtml(t('mail.greeting', { name: recipient.name }))}</p>
      <p style="margin:0 0 12px;font:400 15px ${FONT};color:${P.ink.fg};">
        ${escapeHtml(t('mail.returnedBody', { name: returnedBy, role, ref: model.ref_no }))}
      </p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:0 0 20px;">
        <tr><td style="padding:14px 16px;background:${P.wait.bg};border-radius:8px;">
          <div style="font:700 12px ${FONT};color:${P.wait.fg};text-transform:uppercase;letter-spacing:.04em;">${escapeHtml(t('mail.returnedReason'))}</div>
          <div style="margin-top:6px;font:400 15px ${FONT};color:${P.ink.fg};">${escapeHtml(reason || '—')}</div>
        </td></tr>
      </table>

      <p style="margin:0 0 8px;">${button(editUrl, t('mail.returnedCta'), { tone: 'wait' })}</p>
      <p style="margin:0 0 20px;font:400 13px ${FONT};color:${P.muted.fg};">
        ${escapeHtml(t('mail.returnedKeepsRef', { ref: model.ref_no }))}
      </p>

      ${reviewCardHtml(model)}`;

    return {
      html: layout({
        title: this.subject({ model }),
        preheader: reason || t('mail.returnedBody', { name: returnedBy, role, ref: model.ref_no }),
        bodyHtml,
        region,
      }),
      text: [
        t('mail.greeting', { name: recipient.name }),
        t('mail.returnedBody', { name: returnedBy, role, ref: model.ref_no }),
        `${t('mail.returnedReason')}: ${reason || '—'}`,
        '',
        `${t('mail.returnedCta')}: ${editUrl}`,
        t('mail.returnedKeepsRef', { ref: model.ref_no }),
        '',
        reviewCardText(model),
      ].join('\n'),
    };
  },
};
