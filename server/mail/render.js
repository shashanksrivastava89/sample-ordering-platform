/**
 * Mail rendering.
 *
 * Approvers are the users least likely to ever open the app, so the email is not a
 * notification with a link — it is the review card, rendered as HTML, with the decision
 * buttons in it. It is built from the same review model and the same status map as the
 * screen, which is what keeps the two honest.
 *
 * Constraints that shape every choice below: Outlook ignores CSS custom properties and
 * most modern layout, so colours are resolved to literal hex through MAIL_PALETTE and the
 * layout is tables with inline styles. Buttons are 44px tall because approvers act from
 * phones (checkpoint H5).
 */

import { MAIL_PALETTE, requestStatus, describeRequest } from '../../shared/status-map.js';
import { inr, usd, date, dateTime, qty } from '../../shared/format.js';
import { t, tn } from '../../shared/copy.js';
import { publicBaseUrl } from '../core/env.js';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const P = MAIL_PALETTE;
const FONT = 'Arial, Helvetica, sans-serif';

/** Absolute where the platform gives us a hostname, relative otherwise. */
export function url(pathname) {
  const base = publicBaseUrl();
  return base ? `${base}${pathname}` : pathname;
}

export function statusChip(status, label) {
  const meta = requestStatus(status);
  const tone = P[meta.tone] || P.muted;
  return `<span style="display:inline-block;padding:4px 10px;border-radius:999px;` +
    `background:${tone.bg};color:${tone.fg};font:600 12px ${FONT};white-space:nowrap;">` +
    `${escapeHtml(meta.glyph)} ${escapeHtml(label || meta.label)}</span>`;
}

/**
 * A button that is a button in Outlook.
 *
 * Almost every approver reads these in Outlook, and desktop Outlook renders mail with the
 * Word engine: `display:inline-block`, `min-height` and padding on an anchor are ignored, so
 * the earlier version collapsed to a coloured line of text with no target to speak of. A
 * table cell with `bgcolor` and its own padding is the one construction every client honours.
 * The anchor keeps its own styling for the clients that do read it, and the result is 44px
 * tall and thumb-sized everywhere, which is the point — approvers act from phones.
 */
export function button(href, label, { tone = 'ok' } = {}) {
  const colour = P[tone] || P.ok;
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="display:inline-table;">` +
    `<tr><td bgcolor="${colour.fg}" style="background:${colour.fg};border-radius:8px;padding:12px 24px;">` +
    `<a href="${escapeHtml(href)}" style="display:inline-block;color:#FFFFFF;font:700 15px/20px ${FONT};` +
    `text-decoration:none;text-align:center;">${escapeHtml(label)}</a></td></tr></table>`;
}

function labelText(labelKey) {
  return labelKey ? t(labelKey) : '';
}

function fieldRows(fields) {
  return fields
    .filter((f) => f.value !== null && f.value !== undefined && f.value !== '')
    .map((f) => {
      const value = f.type === 'date' ? date(f.value) : f.value;
      return `<tr>
        <td style="padding:4px 12px 4px 0;font:400 13px ${FONT};color:${P.muted.fg};vertical-align:top;white-space:nowrap;">${escapeHtml(labelText(f.labelKey))}</td>
        <td style="padding:4px 0;font:400 14px ${FONT};color:${P.ink.fg};vertical-align:top;">${escapeHtml(value)}</td>
      </tr>`;
    })
    .join('');
}

/**
 * The review card. This is the paper NVF's block order, because that is the order the
 * people signing it have checked for years.
 */
export function reviewCardHtml(model, { showChain = true } = {}) {
  const extraCols = model.extra_columns || [];

  const lineRows = model.lines.map((line) => {
    const typed = line.price_source === 'USER'
      ? ` <span style="color:${P.wait.fg};font-weight:700;" title="typed price">✎</span>`
      : '';
    const deactivated = line.master_status && line.master_status !== 'ACTIVE'
      ? ` <span style="color:${P.wait.fg};font-weight:700;">⚠</span>`
      : '';
    const extras = extraCols.map((col) => {
      const attr = (line.attrs || []).find((a) => a.key === col.key);
      const value = attr?.value;
      return `<td style="padding:8px 6px;font:400 13px ${FONT};color:${P.ink.fg};border-bottom:1px solid ${P.line.fg};">${escapeHtml(
        col.type === 'date' && value ? date(value) : (value ?? '—')
      )}</td>`;
    }).join('');

    return `<tr>
      <td style="padding:8px 6px;font:400 13px ${FONT};color:${P.muted.fg};border-bottom:1px solid ${P.line.fg};">${line.n}</td>
      <td style="padding:8px 6px;font:600 13px ${FONT};color:${P.ink.fg};border-bottom:1px solid ${P.line.fg};white-space:nowrap;">${escapeHtml(line.product_code)}${deactivated}</td>
      <td style="padding:8px 6px;font:400 13px ${FONT};color:${P.ink.fg};border-bottom:1px solid ${P.line.fg};">${escapeHtml(line.description)}</td>
      ${extras}
      <td align="right" style="padding:8px 6px;font:400 13px ${FONT};color:${P.ink.fg};border-bottom:1px solid ${P.line.fg};">${escapeHtml(qty(line.qty))}</td>
      <td align="right" style="padding:8px 6px;font:400 13px ${FONT};color:${P.ink.fg};border-bottom:1px solid ${P.line.fg};white-space:nowrap;">${escapeHtml(inr(line.unit_price_inr))}${typed}</td>
      <td align="right" style="padding:8px 6px;font:600 13px ${FONT};color:${P.ink.fg};border-bottom:1px solid ${P.line.fg};white-space:nowrap;">${escapeHtml(inr(line.ext_price_inr))}</td>
    </tr>`;
  }).join('');

  const extraHeads = extraCols.map((col) =>
    `<th align="left" style="padding:6px;font:700 12px ${FONT};color:${P.muted.fg};border-bottom:2px solid ${P.line.fg};">${escapeHtml(labelText(col.labelKey))}</th>`
  ).join('');

  const chainHtml = showChain && model.chain?.length ? `
    <h3 style="margin:24px 0 8px;font:700 14px ${FONT};color:${P.ink.fg};">${escapeHtml(t('review.chainTitle'))}</h3>
    <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">
      ${model.chain.map((step) => {
        const meta = step.status === 'APPROVED' ? P.ok : step.status === 'REJECTED' ? P.bad
          : step.status === 'CURRENT' ? P.wait : P.muted;
        const glyph = step.status === 'APPROVED' ? '✓' : step.status === 'REJECTED' ? '✕'
          : step.status === 'CURRENT' ? '◐' : step.status === 'SKIPPED' ? '–' : '○';
        const note = step.skipped_reason ? ` — ${step.skipped_reason}`
          : step.comment ? ` — “${step.comment}”` : '';
        const when = step.acted_at ? ` · ${date(step.acted_at)}` : '';
        return `<tr>
          <td style="padding:5px 8px 5px 0;font:700 14px ${FONT};color:${meta.fg};width:24px;">${glyph}</td>
          <td style="padding:5px 0;font:400 13px ${FONT};color:${P.ink.fg};">
            <strong>${escapeHtml(step.title)}</strong> · ${escapeHtml(step.assignee_name)}<span style="color:${P.muted.fg};">${escapeHtml(note + when)}</span>
          </td>
        </tr>`;
      }).join('')}
    </table>` : '';

  const flagsHtml = [];
  if (model.flags?.has_typed_price) {
    flagsHtml.push(`✎ ${escapeHtml(t('request.priceTyped'))}`);
  }
  if (model.flags?.has_deactivated_product) {
    flagsHtml.push(`⚠ ${escapeHtml(t('request.deactivatedProduct'))}`);
  }

  const purposeFieldsHtml = fieldRows(model.purpose_fields || []);
  const soldToHtml = fieldRows(model.sold_to || []);
  const shipToHtml = fieldRows(model.ship_to || []);

  return `
  <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border:1px solid ${P.line.fg};border-radius:10px;background:#FFFFFF;">
    <tr><td style="padding:20px;">

      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;">
        <tr>
          <td style="font:700 20px ${FONT};color:${P.ink.fg};">${escapeHtml(model.ref_no || t('app.formAbbrev'))}</td>
          <td align="right">${statusChip(model.status)}</td>
        </tr>
        <tr>
          <td colspan="2" style="padding-top:4px;font:400 14px ${FONT};color:${P.muted.fg};">
            ${escapeHtml(model.purpose)}${model.order_type ? ` · ${escapeHtml(model.order_type)}` : ''}${model.sales_office ? ` · ${escapeHtml(model.sales_office)}` : ''}
          </td>
        </tr>
      </table>

      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin-top:16px;">
        <tr>
          <td style="padding:4px 12px 4px 0;font:400 13px ${FONT};color:${P.muted.fg};white-space:nowrap;">${escapeHtml(t('detail.raisedBy', { name: '' })).trim()}</td>
          <td style="padding:4px 0;font:400 14px ${FONT};color:${P.ink.fg};">
            ${escapeHtml(model.requester.name)}${model.on_behalf ? ` <span style="color:${P.muted.fg};">(entered by ${escapeHtml(model.created_by.name)})</span>` : ''}
          </td>
        </tr>
        ${model.submitted_at ? `<tr>
          <td style="padding:4px 12px 4px 0;font:400 13px ${FONT};color:${P.muted.fg};white-space:nowrap;">${escapeHtml(t('list.columnSubmitted'))}</td>
          <td style="padding:4px 0;font:400 14px ${FONT};color:${P.ink.fg};">${escapeHtml(dateTime(model.submitted_at))}</td>
        </tr>` : ''}
        ${model.resubmitted_at ? `<tr>
          <td style="padding:4px 12px 4px 0;font:400 13px ${FONT};color:${P.muted.fg};white-space:nowrap;">${escapeHtml(t('detail.updatedOn'))}</td>
          <td style="padding:4px 0;font:700 14px ${FONT};color:${P.ink.fg};">${escapeHtml(dateTime(model.resubmitted_at))}</td>
        </tr>` : ''}
        ${soldToHtml}
        ${shipToHtml}
        ${purposeFieldsHtml}
      </table>

      ${model.justification ? `<div style="margin:16px 0 0;padding:10px 12px;background:${P.muted.bg};border-radius:6px;">
        <div style="font:700 12px ${FONT};color:${P.muted.fg};text-transform:uppercase;letter-spacing:.04em;">${escapeHtml(t('fields.justification'))}</div>
        <div style="margin-top:4px;font:400 13px ${FONT};color:${P.ink.fg};">${escapeHtml(model.justification)}</div>
      </div>` : ''}

      <h3 style="margin:24px 0 8px;font:700 14px ${FONT};color:${P.ink.fg};">${escapeHtml(t('detail.lines'))}</h3>
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">
        <tr>
          <th align="left" style="padding:6px;font:700 12px ${FONT};color:${P.muted.fg};border-bottom:2px solid ${P.line.fg};">#</th>
          <th align="left" style="padding:6px;font:700 12px ${FONT};color:${P.muted.fg};border-bottom:2px solid ${P.line.fg};">${escapeHtml(t('request.productCode'))}</th>
          <th align="left" style="padding:6px;font:700 12px ${FONT};color:${P.muted.fg};border-bottom:2px solid ${P.line.fg};">${escapeHtml(t('request.description'))}</th>
          ${extraHeads}
          <th align="right" style="padding:6px;font:700 12px ${FONT};color:${P.muted.fg};border-bottom:2px solid ${P.line.fg};">${escapeHtml(t('request.quantity'))}</th>
          <th align="right" style="padding:6px;font:700 12px ${FONT};color:${P.muted.fg};border-bottom:2px solid ${P.line.fg};">${escapeHtml(t('request.unitPrice'))}</th>
          <th align="right" style="padding:6px;font:700 12px ${FONT};color:${P.muted.fg};border-bottom:2px solid ${P.line.fg};">${escapeHtml(t('request.extPrice'))}</th>
        </tr>
        ${lineRows}
      </table>

      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin-top:12px;">
        <tr>
          <td style="font:400 13px ${FONT};color:${P.muted.fg};">${escapeHtml(tn('request.lineCount', model.totals.line_count))}</td>
          <td align="right" style="font:700 18px ${FONT};color:${P.ink.fg};white-space:nowrap;">
            ${escapeHtml(inr(model.totals.inr))}
            <span style="font:400 13px ${FONT};color:${P.muted.fg};">≈ ${escapeHtml(usd(model.totals.usd))}</span>
          </td>
        </tr>
      </table>

      ${flagsHtml.length ? `<p style="margin:12px 0 0;padding:10px 12px;background:${P.wait.bg};border-radius:6px;font:400 13px ${FONT};color:${P.wait.fg};">${flagsHtml.join('<br>')}</p>` : ''}

      ${model.attachments?.length ? `<p style="margin:12px 0 0;font:400 13px ${FONT};color:${P.muted.fg};">📎 ${model.attachments.map((a) => escapeHtml(a.filename)).join(', ')}</p>` : ''}

      ${chainHtml}

    </td></tr>
  </table>`;
}

/** Outer shell: preheader, brand bar, body, footer. */
export function layout({ title, preheader, bodyHtml, region = 'India' }) {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background:#F7F8F7;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader || '')}</div>
<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:#F7F8F7;">
  <tr><td align="center" style="padding:24px 12px;">
    <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;max-width:680px;">
      <tr><td style="padding-bottom:16px;font:700 15px ${FONT};color:${P.brand.fg};">
        ${escapeHtml(t('app.name'))} <span style="color:${P.muted.fg};font-weight:400;">· ${escapeHtml(region)}</span>
      </td></tr>
      <tr><td>${bodyHtml}</td></tr>
      <tr><td style="padding-top:20px;font:400 12px ${FONT};color:${P.muted.fg};">
        ${escapeHtml(t('mail.footer', { app: t('app.longName'), region }))}<br>
        ${escapeHtml(t('mail.footerAuto'))}
      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>`;
}

/** Plain-text alternative. Not decoration — some approvers read on locked-down clients. */
export function reviewCardText(model) {
  const lines = model.lines.map(
    (l) => `  ${l.n}. ${l.product_code}  ${l.description}  ×${qty(l.qty)}  ${inr(l.unit_price_inr)}  = ${inr(l.ext_price_inr)}`
  ).join('\n');
  const chain = (model.chain || []).map(
    (s) => `  ${s.status === 'APPROVED' ? '[x]' : s.status === 'CURRENT' ? '[>]' : '[ ]'} ${s.title}: ${s.assignee_name}`
  ).join('\n');
  /*
    The addresses, which the plain-text part did not carry until now.

    It is a fallback, but the message it falls back for is the hand-off to customer service —
    the one where somebody reads the mail and places the order in SAP. Sending them the items
    and the total without saying who is billed or where it ships makes the fallback useless
    exactly when it is being used.
  */
  const block = (title, fields) => {
    const rows = (fields || []).filter((f) => f.value !== null && f.value !== '');
    if (!rows.length) return [];
    return ['', `${title}:`, ...rows.map((f) => `  ${t(f.labelKey)}: ${f.value}`)];
  };

  return [
    `${model.ref_no || t('app.formAbbrev')} — ${describeRequest(model).label}`,
    `${model.purpose}${model.order_type ? ` · ${model.order_type}` : ''}`,
    `Requested by ${model.requester.name}`,
    ...block(t('request.sectionSoldTo'), model.sold_to),
    ...block(t('request.sectionShipTo'), model.ship_to),
    '',
    'Items:',
    lines,
    '',
    `Total: ${inr(model.totals.inr)} (approx ${usd(model.totals.usd)})`,
    '',
    'Approval path:',
    chain,
  ].join('\n');
}
