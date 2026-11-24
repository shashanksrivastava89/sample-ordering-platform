/** Confirmation to the requester: it went in, and here is who has it. */

import { layout, reviewCardHtml, reviewCardText, escapeHtml, url } from '../render.js';
import { t } from '../../../shared/copy.js';
import { inr } from '../../../shared/format.js';
import { MAIL_PALETTE } from '../../../shared/status-map.js';

const FONT = 'Arial, Helvetica, sans-serif';
const P = MAIL_PALETTE;

/**
 * Sent at release, not at submit.
 *
 * "Your request is now with Feargal" has to be true when it is read, and during the hold it
 * would not be — the request is with nobody, on purpose.
 */
function bodyText({ model, nextApprover }) {
  const round = model.round?.number || 1;
  return round > 1
    ? t('mail.submittedBodyAgain', { ref: model.ref_no, name: nextApprover || '—', n: round })
    : t('mail.submittedBody', { ref: model.ref_no, name: nextApprover || '—' });
}

export default {
  key: 'submitted',

  subject({ model }) {
    return t('mail.subjectSubmitted', { ref: model.ref_no });
  },

  render({ model, recipient, region, nextApprover }) {
    const bodyHtml = `
      <p style="margin:0 0 8px;font:400 15px ${FONT};color:${P.ink.fg};">${escapeHtml(t('mail.greeting', { name: recipient.name }))}</p>
      <p style="margin:0 0 20px;font:400 15px ${FONT};color:${P.ink.fg};">
        ${escapeHtml(bodyText({ model, nextApprover }))}
      </p>
      ${reviewCardHtml(model)}
      <p style="margin:20px 0 0;font:400 13px ${FONT};color:${P.muted.fg};">
        <a href="${escapeHtml(url(`/#/requests/${model.id}`))}" style="color:${P.info.fg};">${escapeHtml(t('mail.viewInApp'))}</a>
      </p>`;

    return {
      html: layout({
        title: this.subject({ model }),
        preheader: `${model.ref_no} · ${inr(model.totals.inr)}`,
        bodyHtml,
        region,
      }),
      text: [
        t('mail.greeting', { name: recipient.name }),
        bodyText({ model, nextApprover }),
        '',
        reviewCardText(model),
      ].join('\n'),
    };
  },
};
