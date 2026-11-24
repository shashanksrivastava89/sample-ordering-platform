/**
 * Sent to an approver when the requester withdraws a request that was sitting with them.
 *
 * Without this, an approver keeps a dead item in their inbox and eventually clicks a link
 * that refuses to work. Telling them it was withdrawn costs one mail and saves that.
 */

import { layout, escapeHtml, url, statusChip } from '../render.js';
import { t } from '../../../shared/copy.js';
import { inr } from '../../../shared/format.js';
import { MAIL_PALETTE } from '../../../shared/status-map.js';

const FONT = 'Arial, Helvetica, sans-serif';
const P = MAIL_PALETTE;

export default {
  key: 'recalled',

  subject({ model }) {
    return t('mail.subjectRecalled', { ref: model.ref_no });
  },

  render({ model, recipient, region, recalledBy }) {
    const bodyHtml = `
      <p style="margin:0 0 8px;font:400 15px ${FONT};color:${P.ink.fg};">${escapeHtml(t('mail.greeting', { name: recipient.name }))}</p>
      <p style="margin:0 0 16px;font:400 15px ${FONT};color:${P.ink.fg};">
        ${escapeHtml(recalledBy)} withdrew ${escapeHtml(model.ref_no)}. No decision is needed from you.
      </p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border:1px solid ${P.line.fg};border-radius:10px;background:#FFFFFF;">
        <tr><td style="padding:16px 20px;">
          <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;">
            <tr>
              <td style="font:700 16px ${FONT};color:${P.ink.fg};">${escapeHtml(model.ref_no)}</td>
              <td align="right">${statusChip('RECALLED')}</td>
            </tr>
            <tr><td colspan="2" style="padding-top:4px;font:400 14px ${FONT};color:${P.muted.fg};">
              ${escapeHtml(model.purpose)} · ${escapeHtml(inr(model.totals.inr))} · ${escapeHtml(model.requester.name)}
            </td></tr>
          </table>
        </td></tr>
      </table>
      <p style="margin:20px 0 0;font:400 13px ${FONT};color:${P.muted.fg};">
        <a href="${escapeHtml(url(`/#/requests/${model.id}`))}" style="color:${P.info.fg};">${escapeHtml(t('mail.viewInApp'))}</a>
      </p>`;

    return {
      html: layout({ title: this.subject({ model }), preheader: `${model.ref_no} withdrawn`, bodyHtml, region }),
      text: `${t('mail.greeting', { name: recipient.name })}\n${recalledBy} withdrew ${model.ref_no}. No decision is needed from you.`,
    };
  },
};
