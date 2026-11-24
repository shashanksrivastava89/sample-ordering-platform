/**
 * Customer service has accepted the request and is punching it in SAP.
 *
 * The last mail a request generates, and it says so. Everybody who touched it gets one —
 * requester, whoever raised it, the people who approved it, the customer-service desks named
 * in the matrix — because the commonest question after an approval is "did anything actually
 * happen", and the commonest answer until now was a phone call.
 *
 * No action button. There is nothing left to do here, and offering a button that only opens a
 * read-only page would imply otherwise. A plain link, for anyone who wants the record.
 */

import { layout, reviewCardHtml, reviewCardText, escapeHtml, url } from '../render.js';
import { t } from '../../../shared/copy.js';
import { dateTime } from '../../../shared/format.js';
import { MAIL_PALETTE } from '../../../shared/status-map.js';

const FONT = 'Arial, Helvetica, sans-serif';
const P = MAIL_PALETTE;

export default {
  key: 'cs-accepted',

  subject({ model }) {
    return t('mail.subjectCsAccepted', { ref: model.ref_no });
  },

  render({ model, region, acceptedBy, acceptedAt }) {
    const when = dateTime(acceptedAt || model.accepted_at);
    const body = t('mail.csAcceptedBody', { name: acceptedBy, ref: model.ref_no, when });

    const bodyHtml = `
      <p style="margin:0 0 8px;font:400 15px ${FONT};color:${P.ink.fg};">${escapeHtml(t('mail.csAcceptedGreeting', { ref: model.ref_no }))}</p>
      <p style="margin:0 0 16px;padding:12px 14px;background:${P.ok.bg};border-radius:8px;font:400 15px ${FONT};color:${P.ok.fg};">
        ● ${escapeHtml(body)}
      </p>
      <p style="margin:0 0 20px;font:400 13px ${FONT};color:${P.muted.fg};">
        ${escapeHtml(t('mail.csAcceptedLast', { ref: model.ref_no }))}
      </p>

      ${reviewCardHtml(model)}

      <p style="margin:20px 0 0;font:400 13px ${FONT};color:${P.muted.fg};">
        <a href="${escapeHtml(url(`/#/requests/${model.id}`))}" style="color:${P.info.fg};">${escapeHtml(t('mail.viewInApp'))}</a>
      </p>`;

    return {
      html: layout({ title: this.subject({ model }), preheader: body, bodyHtml, region }),
      text: [
        t('mail.csAcceptedGreeting', { ref: model.ref_no }),
        body,
        t('mail.csAcceptedLast', { ref: model.ref_no }),
        '',
        reviewCardText(model),
      ].join('\n'),
    };
  },
};
