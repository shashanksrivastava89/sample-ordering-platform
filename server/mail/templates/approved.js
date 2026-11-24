/** Full approval, to the requester. Short: the news is the whole message. */

import { layout, reviewCardHtml, reviewCardText, escapeHtml, url } from '../render.js';
import { t } from '../../../shared/copy.js';
import { MAIL_PALETTE } from '../../../shared/status-map.js';

const FONT = 'Arial, Helvetica, sans-serif';
const P = MAIL_PALETTE;

export default {
  key: 'approved',

  subject({ model }) {
    return t('mail.subjectApproved', { ref: model.ref_no });
  },

  render({ model, recipient, region }) {
    const bodyHtml = `
      <p style="margin:0 0 8px;font:400 15px ${FONT};color:${P.ink.fg};">${escapeHtml(t('mail.greeting', { name: recipient.name }))}</p>
      <p style="margin:0 0 20px;padding:12px 14px;background:${P.ok.bg};border-radius:8px;font:400 15px ${FONT};color:${P.ok.fg};">
        ✓ ${escapeHtml(t('mail.approvedBody'))}
      </p>
      ${reviewCardHtml(model)}
      <p style="margin:20px 0 0;font:400 13px ${FONT};color:${P.muted.fg};">
        <a href="${escapeHtml(url(`/#/requests/${model.id}`))}" style="color:${P.info.fg};">${escapeHtml(t('mail.viewInApp'))}</a>
      </p>`;

    return {
      html: layout({ title: this.subject({ model }), preheader: t('mail.approvedBody'), bodyHtml, region }),
      text: [
        t('mail.greeting', { name: recipient.name }),
        t('mail.approvedBody'),
        '',
        reviewCardText(model),
      ].join('\n'),
    };
  },
};
