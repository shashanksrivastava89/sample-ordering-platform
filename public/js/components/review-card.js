/**
 * Review card — the paper NVF, on screen.
 *
 * Rendered from the same review model the mail templates use, in the same block order as
 * the form the approvers have been signing for years. It appears in three places: before
 * submit, on the tracker, and on the printed page. One layout, three contexts, no drift.
 */

import { h } from '../dom.js';
import { t } from '/shared/copy.js';
import { inr, usd, date, dateTime, fileSize } from '/shared/format.js';
import { statusChip, chip, badgeChip } from './chip.js';
import { chainView } from './chain.js';
import { lineTable } from './line-grid.js';

function defList(entries) {
  const rows = entries.filter((entry) => entry.value !== null && entry.value !== undefined && entry.value !== '');
  if (!rows.length) return null;
  return h('dl', { class: 'deflist' },
    ...rows.flatMap((entry) => [
      h('dt', {}, entry.label),
      h('dd', {},
        entry.value,
        entry.provenance === 'MASTER' && h('span', { class: 'provenance' },
          h('span', { 'aria-hidden': 'true' }, '✓'), ' master')),
    ]));
}

/**
 * @param {object} model the review model from the server
 * @param {object} [options]
 *   showChain, showFlags, and showHeader — screens that already carry the reference and
 *   status in their page header pass showHeader:false so it is not printed twice.
 */
export function reviewCard(model, { showChain = true, showFlags = true, showHeader = true } = {}) {
  const block = (fields) => defList((fields || []).map((f) => ({
    label: t(f.labelKey),
    value: f.type === 'date' ? date(f.value) : f.value,
    provenance: f.provenance,
  })));

  const soldTo = block(model.sold_to);
  const shipTo = block(model.ship_to);

  const purposeFields = defList((model.purpose_fields || []).map((f) => ({
    label: t(f.labelKey),
    value: f.type === 'date' ? date(f.value) : f.value,
  })));

  const flags = [];
  if (model.flags?.has_typed_price) {
    flags.push(h('p', {}, h('span', { 'aria-hidden': 'true' }, '✎ '), t('request.priceTyped')));
  }
  if (model.flags?.has_deactivated_product) {
    flags.push(h('p', {}, h('span', { 'aria-hidden': 'true' }, '⚠ '), t('request.deactivatedProduct')));
  }

  return h('article', { class: 'review' },

    showHeader && h('header', { class: 'review__head' },
      h('div', {},
        h('div', { class: 'review__ref' }, model.ref_no || t('app.formAbbrev')),
        h('div', { class: 'review__sub' },
          model.purpose,
          model.order_type && ` · ${model.order_type}`,
          model.sales_office && ` · ${model.sales_office}`)),
      h('div', { class: 'row' }, statusChip(model))),

    h('section', { class: 'card' },
      defList([
        {
          label: t('list.columnRequester'),
          value: model.on_behalf
            ? `${model.requester.name} (${t('detail.raisedBy', { name: model.created_by.name })})`
            : model.requester.name,
        },
        { label: t('fields.functionName'), value: model.requester.function },
        { label: t('list.columnSubmitted'), value: model.submitted_at ? dateTime(model.submitted_at) : null },
        // Only when it has been round again. An approver asked twice should see at a glance
        // that this is not the version they read last week.
        { label: t('detail.updatedOn'), value: model.resubmitted_at ? dateTime(model.resubmitted_at) : null },
      ]),
      // Who is billed, then where it goes. Separate headings because an approver checking
      // one is not checking the other, and on many requests they are different accounts.
      soldTo && h('div', { style: { marginTop: 'var(--s-4)' } },
        h('h3', { class: 'card__title' }, t('request.sectionSoldTo')),
        soldTo),
      shipTo && h('div', { style: { marginTop: 'var(--s-4)' } },
        h('h3', { class: 'card__title' }, t('request.sectionShipTo')),
        shipTo),
      purposeFields && h('div', { style: { marginTop: 'var(--s-4)' } },
        h('h3', { class: 'card__title' }, t('request.sectionHeader')),
        purposeFields),
      // The reason for the whole request, in the requester's own words. Its own block rather
      // than a row in the field list above: it is a paragraph, and a paragraph squeezed into
      // the value column of a two-column list is a paragraph nobody reads.
      model.justification && h('div', { style: { marginTop: 'var(--s-4)' } },
        h('h3', { class: 'card__title' }, t('fields.justification')),
        h('p', {}, model.justification))),

    h('section', {},
      h('h3', { class: 'card__title', style: { marginBottom: 'var(--s-2)' } }, t('detail.lines')),
      lineTable(model),
      h('div', { class: 'row row--between', style: { marginTop: 'var(--s-3)' } },
        h('span', { class: 'dim small' },
          model.totals.fx_rate_used
            ? `FX ${model.totals.fx_rate_used} · ${date(model.totals.fx_date)}`
            : t('common.notSet')),
        h('div', { style: { textAlign: 'right' } },
          h('div', { class: 'sticky-total__inr' }, inr(model.totals.inr)),
          h('div', { class: 'sticky-total__usd' }, `≈ ${usd(model.totals.usd)}`)))),

    showFlags && flags.length > 0 && h('div', { class: 'flagbox flagbox--wait' }, ...flags),

    model.attachments?.length > 0 && h('section', { dataset: { anchor: 'attachments' }, id: 'attachments' },
      h('h3', { class: 'card__title' }, t('detail.attachments')),
      h('ul', { class: 'stack stack--sm' }, ...model.attachments.map((attachment) => h('li', { class: 'row' },
        h('span', { 'aria-hidden': 'true' }, '📎'),
        h('a', { href: `/api/requests/${model.id}/attachments/${attachment.id}` }, attachment.filename),
        h('span', { class: 'dim small' }, fileSize(attachment.size)))))),

    showChain && model.chain?.length > 0 && h('section', { class: 'card review__chain' },
      h('h3', { class: 'card__title' }, t('review.chainTitle')),
      chainView(model.chain, {
        band: model.band,
        totalInr: model.totals.inr,
        totalUsd: model.totals.usd,
      })),
);
}

/** Compact summary used in list cards and the decision view header. */
export function reviewSummary(model) {
  return h('div', { class: 'row row--between' },
    h('div', {},
      h('div', { class: 'strong' }, model.ref_no || t('app.formAbbrev')),
      h('div', { class: 'dim small' }, `${model.purpose} · ${model.requester.name}`)),
    h('div', { style: { textAlign: 'right' } },
      h('div', { class: 'strong tnum' }, inr(model.totals.inr)),
      h('div', { class: 'dim small tnum' }, `≈ ${usd(model.totals.usd)}`)));
}

/** Entry-path marker, for adoption telemetry made visible. */
export function entryPathChip(entryPath) {
  if (!entryPath || entryPath === 'manual') return null;
  return entryPath === 'assistant' || entryPath === 'inline_assist'
    ? badgeChip('AI_SUGGESTION', { label: entryPath === 'assistant' ? 'via assistant' : 'inline assist' })
    : chip({ glyph: '·', tone: 'muted', label: entryPath }, { size: 'sm' });
}
