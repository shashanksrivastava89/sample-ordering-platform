/**
 * Reports — tiles and three breakdowns.
 *
 * Deliberately small. The questions this has to answer are "how much is moving", "where
 * is it stuck" and "what mix of purposes", and a CSV covers everything else. Bars are
 * drawn with two divs rather than a charting library — no build step, and nothing to
 * theme separately.
 */

import { h } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import { inr } from '/shared/format.js';
import { api } from '../api.js';
import { pageHead } from '../components/layout.js';
import { emptyState } from '../components/empty-state.js';
import { statusChipFor } from '../components/chip.js';
import { REQUEST_STATUS, requestStatus } from '/shared/status-map.js';

function tile(label, value, sub) {
  return h('div', { class: 'tile' },
    h('div', { class: 'tile__label' }, label),
    h('div', { class: 'tile__value tnum' }, value),
    sub && h('div', { class: 'tile__sub' }, sub));
}

function bars(entries, { max, tone = 'muted', renderLabel } = {}) {
  const ceiling = max || Math.max(1, ...entries.map((entry) => entry.count));
  return h('div', { class: 'bars' },
    ...entries.map((entry) => h('div', { class: 'bar-row' },
      renderLabel ? renderLabel(entry) : h('span', { class: 'truncate' }, entry.label),
      h('div', { class: 'bar-track' },
        h('div', {
          class: `bar-fill bar-fill--${entry.tone || tone}`,
          style: { width: `${Math.round((entry.count / ceiling) * 100)}%` },
        })),
      h('span', { class: 'tnum nowrap' },
        String(entry.count),
        entry.value ? h('span', { class: 'dim small' }, ` · ${inr(entry.value, { decimals: 0 })}`) : null))));
}

export default async function reportsScreen() {
  const summary = await api.reportSummary();

  if (!summary.total) {
    return h('div', {},
      pageHead({ title: t('reports.title'), subtitle: t('reports.subtitle') }),
      emptyState({ glyph: '▤', title: t('reports.noData'), body: t('reports.noDataBody') }));
  }

  const statusEntries = Object.entries(summary.by_status)
    .filter(([, stats]) => stats.count > 0)
    .map(([code, stats]) => ({
      code,
      label: REQUEST_STATUS[code]?.label || code,
      count: stats.count,
      value: stats.value_inr,
      // One source. The local copy drifted the moment a status was added or removed.
      tone: requestStatus(code).tone,
    }))
    .sort((a, b) => b.count - a.count);

  const purposeEntries = Object.entries(summary.by_purpose)
    .map(([purpose, stats]) => ({ label: purpose, count: stats.count, value: stats.value_inr }))
    .sort((a, b) => b.count - a.count);

  const zoneEntries = Object.entries(summary.by_zone)
    .map(([zone, stats]) => ({ label: zone, count: stats.count, value: stats.value_inr }))
    .sort((a, b) => b.count - a.count);

  // Adoption telemetry, shown plainly: how requests are being entered today, which is the
  // baseline the assistant will eventually be measured against.
  const entryEntries = Object.entries(summary.by_entry_path || {})
    .map(([path, count]) => ({
      label: path === 'manual' ? 'Typed by hand' : path === 'inline_assist' ? 'Inline assist' : 'Assistant',
      count,
      tone: path === 'manual' ? 'muted' : 'ai',
    }))
    .sort((a, b) => b.count - a.count);

  return h('div', {},
    pageHead({
      title: t('reports.title'),
      subtitle: `${t('reports.subtitle')} ${summary.scope === 'mine' ? '(your requests)' : ''}`,
      actions: [
        h('a', {
          class: 'btn',
          href: '/api/exports/requests.csv',
          download: 'nvf-requests.csv',
        }, t('reports.exportCsv')),
      ],
    }),

    h('div', { class: 'grid grid--tiles', style: { marginBottom: 'var(--s-6)' } },
      tile(t('reports.tileTotal'), String(summary.total)),
      tile(t('reports.tileOpen'), String(summary.open), 'submitted or in approval'),
      tile(t('reports.tileValue'), inr(summary.approved_value_inr, { decimals: 0 }), 'approved and beyond'),
      tile(
        t('reports.tileCycle'),
        summary.median_cycle_days === null ? '—' : tn('reports.cycleDays', summary.median_cycle_days),
        'submit to full approval'
      )),

    h('div', { class: 'grid', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' } },
      h('section', { class: 'card' },
        h('h2', { class: 'card__title', style: { marginBottom: 'var(--s-3)' } }, t('reports.byStatus')),
        bars(statusEntries, {
          renderLabel: (entry) => h('span', {}, statusChipFor(entry.code, { size: 'sm' })),
        })),

      h('section', { class: 'card' },
        h('h2', { class: 'card__title', style: { marginBottom: 'var(--s-3)' } }, t('reports.byPurpose')),
        bars(purposeEntries, { tone: 'muted' })),

      h('section', { class: 'card' },
        h('h2', { class: 'card__title', style: { marginBottom: 'var(--s-3)' } }, t('reports.byZone')),
        bars(zoneEntries, { tone: 'info' })),

      entryEntries.length > 0 && h('section', { class: 'card' },
        h('h2', { class: 'card__title', style: { marginBottom: 'var(--s-3)' } }, 'How requests were entered'),
        bars(entryEntries),
        h('p', { class: 'help' },
          `${tn('list.resultCount', summary.total)} in scope. This is the adoption baseline for when the assistant ships.`))));
}
