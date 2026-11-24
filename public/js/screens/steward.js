/**
 * Steward console — master data.
 *
 * The pipeline is visible on purpose: upload, stage, read the reconciliation, then apply.
 * A steward who is about to deactivate four hundred products should see that number
 * before it happens, not after. Nothing an upload proposes is written until Apply.
 *
 * Also home to the two honest admissions this release has to make: data lives in memory
 * until PostgreSQL is provisioned (hence snapshots), and the sync is manual until the
 * OneDrive watcher gets consent.
 */

import { h, clear, keepingPlace, mount } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import { date, dateTime, fileSize, truncate } from '/shared/format.js';
import { api, fileToBase64 } from '../api.js';
import { navigate } from '../router.js';
import { pageHead } from '../components/layout.js';
import { table } from '../components/table.js';
import { chip, syncChip, freshnessChip } from '../components/chip.js';
import { emptyState, loading } from '../components/empty-state.js';
import { seamNote } from '../components/seam-note.js';
import { confirmAction, confirmTyped, modal } from '../components/modal.js';
import { toast, toastApiError } from '../components/toast.js';
import { can, config, refreshConfig } from '../store.js';
import { MAX_UPLOAD_HINT } from '../constants.js';

export default async function stewardScreen(ctx) {
  if (!can('master.sync')) {
    return emptyState({
      glyph: '⊘',
      title: t('errors.forbiddenTitle'),
      body: t('errors.forbiddenBody', { region: 'IN' }),
      action: { label: t('errors.forbiddenCta'), onClick: () => navigate('/') },
    });
  }

  // A run id in the route means "show me the reconciliation for this run".
  if (ctx.params.id) return reconciliationScreen(ctx.params.id);

  const host = h('div');
  const datasetsHost = h('div', { class: 'grid grid--cards' });
  const runsHost = h('div');

  async function load() {
    const [sources, runs] = await Promise.all([api.syncSources(), api.syncRuns({ limit: 25 })]);

    // Also runs after switching a dataset's authority, halfway down the page.
    keepingPlace(host, () => {
      clear(datasetsHost);
      for (const source of sources.sources) datasetsHost.append(datasetCard(source, load));

      clear(runsHost);
      runsHost.append(runsTable(runs.runs));
    });
  }

  mount(host,
    pageHead({
      title: t('steward.title'),
      subtitle: t('steward.subtitle'),
      actions: [
        h('button', {
          class: 'btn',
          type: 'button',
          onClick: () => { window.location.href = '/api/snapshot'; },
        }, t('steward.snapshotExport')),
        h('button', {
          class: 'btn btn--ghost',
          type: 'button',
          onClick: () => openSnapshotImport(),
        }, t('steward.snapshotImport')),
      ],
    }),

    h('div', { class: 'seambar' },
      seamNote(config()?.seams?.master),
      seamNote(config()?.seams?.data)),

    h('section', { class: 'section' },
      h('div', { class: 'section__head' }, h('h2', {}, t('steward.datasets'))),
      datasetsHost),

    h('section', { class: 'section' },
      h('div', { class: 'section__head' },
        h('h2', {}, t('steward.runsTitle')),
        h('span', { class: 'section__hint' }, t('steward.deactivateNeverDelete'))),
      runsHost)
  );

  await load();
  return host;
}

// ------------------------------------------------------------------ dataset card

function datasetCard(source, reload) {
  const stats = source.stats || {};
  const isPlatform = source.authority === 'PLATFORM';

  return h('div', { class: 'card' },
    h('div', { class: 'row row--between' },
      // Named by what it feeds, not by its dataset. Two product cards reading "Products"
      // with identical counts is what they looked like before there were two catalogues.
      h('div', { class: 'card__title' },
        source.dataset === 'PRODUCT' ? t('steward.products') : t('steward.customers'),
        source.division
          ? h('span', { class: 'dim', style: { marginLeft: 'var(--s-2)' } }, source.division)
          : null),
      freshnessChip(stats.synced_at, config()?.master?.stale_after_days)),

    h('p', { class: 'card__body' },
      t('steward.recordCount', { n: stats.active ?? 0 }),
      stats.inactive ? ` · ${stats.inactive} deactivated` : '',
      stats.unclaimed ? ` · ${tn('steward.unclaimed', stats.unclaimed)}` : '',
      h('br'),
      stats.synced_at
        ? t('steward.lastSync', { when: dateTime(stats.synced_at) })
        : t('steward.neverSynced')),

    h('div', { class: 'row', style: { marginTop: 'var(--s-3)' } },
      chip({
        glyph: isPlatform ? '✎' : '⇊',
        tone: isPlatform ? 'info' : 'muted',
        label: isPlatform ? t('steward.authorityPlatform') : t('steward.authorityExcel'),
      }, { size: 'sm' })),
    h('p', { class: 'help' },
      isPlatform ? t('steward.authorityPlatformBody') : t('steward.authorityExcelBody')),

    h('div', { class: 'card__foot btn-row' },
      !isPlatform && h('button', {
        class: 'btn btn--sm btn--primary',
        type: 'button',
        onClick: () => openUpload(source, reload),
      }, t('steward.uploadTitle')),

      // Same loop as the approval matrix, same words: download what is live, change it,
      // upload it back. .xlsx first because that is the format these files arrive in, so
      // what comes out opens and saves exactly like what went in.
      h('a', {
        class: 'btn btn--sm btn--ghost',
        href: `/api/master/${source.dataset.toLowerCase()}/export.xlsx`,
        download: '',
      }, t('steward.exportSheet')),

      h('a', {
        class: 'btn btn--sm btn--ghost',
        href: `/api/master/${source.dataset.toLowerCase()}/export.csv`,
        download: '',
      }, t('steward.exportCsv')),

      can('master.manage') && h('button', {
        class: 'btn btn--sm btn--ghost',
        type: 'button',
        onClick: () => openAuthoritySwitch(source, reload),
      }, t('steward.authoritySwitch'))),

    h('details', { style: { marginTop: 'var(--s-3)' } },
      h('summary', { class: 'small dim', style: { cursor: 'pointer' } }, t('steward.mappingTitle')),
      h('p', { class: 'help' }, t('steward.mappingBody')),
      h('dl', { class: 'deflist small', style: { marginTop: 'var(--s-2)' } },
        ...Object.entries(source.mapping || {}).flatMap(([field, aliases]) => [
          h('dt', {}, field),
          h('dd', { class: 'dim' }, (Array.isArray(aliases) ? aliases : [aliases]).join(' / ')),
        ]))));
}

// ---------------------------------------------------------------------- upload

function openUpload(source, reload) {
  let file = null;
  let note = '';
  const status = h('p', { class: 'help' }, t('steward.uploadHint'));

  const body = h('div', { class: 'stack' },
    h('p', {}, `${source.name} · ${source.dataset}`),
    h('input', {
      class: 'input',
      type: 'file',
      accept: '.xlsx,.csv,.tsv,.txt',
      'aria-label': t('steward.uploadPick'),
      onChange: (event) => {
        file = event.target.files[0] || null;
        status.textContent = file
          ? `${file.name} · ${fileSize(file.size)}`
          : t('steward.uploadHint');
      },
    }),
    status,
    h('input', {
      class: 'input',
      type: 'text',
      placeholder: 'Note (optional)',
      'aria-label': 'Note',
      onInput: (event) => { note = event.target.value; },
    }),
    h('p', { class: 'help' }, MAX_UPLOAD_HINT));

  modal({
    title: t('steward.uploadTitle'),
    body,
    actions: [
      { label: t('common.cancel'), tone: 'ghost', onClick: ({ close }) => close() },
      {
        label: t('steward.uploadRun'),
        tone: 'primary',
        onClick: async ({ close }) => {
          if (!file) { status.textContent = 'Choose a file first.'; return; }
          status.textContent = t('steward.staging');
          try {
            const content = await fileToBase64(file);
            const result = await api.syncUpload({
              source_id: source.id,
              filename: file.name,
              content_base64: content,
              note,
            });
            close();
            if (result.run.status === 'FAILED') {
              toastApiError({ message: result.run.error });
              return;
            }
            // Straight to the reconciliation — the upload is only half the job.
            navigate(`/master/runs/${result.run.id}`);
          } catch (err) {
            status.textContent = err.message;
          }
          void reload;
        },
      },
    ],
  });
}

// ------------------------------------------------------------------- authority

function openAuthoritySwitch(source, reload) {
  const next = source.authority === 'PLATFORM' ? 'EXTERNAL_EXCEL' : 'PLATFORM';
  const word = next === 'PLATFORM' ? 'PLATFORM' : 'EXCEL';

  confirmTyped({
    title: t('steward.authoritySwitch'),
    body: t('steward.authoritySwitchWarn', {
      dataset: source.dataset === 'PRODUCT' ? t('steward.products') : t('steward.customers'),
    }),
    word,
    confirmLabel: t('steward.authoritySwitch'),
  }).then(async (confirmed) => {
    if (!confirmed) return;
    try {
      await api.setAuthority(source.id, next, word);
      await refreshConfig();
      toast(`Source of truth is now ${next === 'PLATFORM' ? 'this platform' : 'Excel upload'}`, { tone: 'ok' });
      reload();
    } catch (err) {
      toastApiError(err);
    }
  });
}

// -------------------------------------------------------------------- snapshot

function openSnapshotImport() {
  let file = null;
  const status = h('p', { class: 'help' }, t('steward.snapshotBody'));

  modal({
    title: t('steward.snapshotImport'),
    body: h('div', { class: 'stack' },
      h('input', {
        class: 'input',
        type: 'file',
        accept: '.json',
        'aria-label': t('steward.snapshotImport'),
        onChange: (event) => { file = event.target.files[0] || null; },
      }),
      status),
    actions: [
      { label: t('common.cancel'), tone: 'ghost', onClick: ({ close }) => close() },
      {
        label: t('steward.snapshotImport'),
        tone: 'bad',
        onClick: async ({ close }) => {
          if (!file) { status.textContent = 'Choose a snapshot file first.'; return; }
          const yes = await confirmAction({
            title: t('steward.snapshotImport'),
            body: t('steward.snapshotImportConfirm'),
            confirmLabel: t('steward.snapshotImport'),
            tone: 'bad',
          });
          if (!yes) return;
          try {
            const text = await file.text();
            const restored = await api.importSnapshot(JSON.parse(text));
            close();
            toast(t('steward.snapshotRestored', {
              n: restored.restored.requests,
              p: restored.restored.products,
              c: restored.restored.customers,
            }), { tone: 'ok' });
            setTimeout(() => window.location.reload(), 900);
          } catch (err) {
            status.textContent = err.message;
          }
        },
      },
    ],
  });
}

// ------------------------------------------------------------------ runs table

function runsTable(runs) {
  if (!runs.length) {
    return emptyState({
      glyph: '⇊',
      title: t('steward.neverSynced'),
      body: t('steward.uploadHint'),
    });
  }

  return table({
    columns: [
      {
        key: 'at',
        label: t('steward.runWhen'),
        sortable: true,
        render: (run) => h('div', {},
          h('span', {}, dateTime(run.at)),
          h('span', { class: 'table__sub' }, run.by_name || run.by || '—')),
      },
      {
        key: 'dataset',
        label: t('steward.datasets'),
        render: (run) => run.dataset === 'PRODUCT' ? t('steward.products') : t('steward.customers'),
      },
      {
        key: 'filename',
        label: t('steward.runFile'),
        render: (run) => h('div', {},
          h('span', { class: 'mono' }, truncate(run.filename, 32)),
          run.note && h('span', { class: 'table__sub' }, run.note)),
      },
      {
        key: 'stats',
        label: t('steward.runStats'),
        render: (run) => h('div', { class: 'row' },
          run.stats.added > 0 && syncChip('ADDED', {}),
          run.stats.added > 0 && h('span', { class: 'small' }, String(run.stats.added)),
          run.stats.updated > 0 && syncChip('UPDATED', {}),
          run.stats.updated > 0 && h('span', { class: 'small' }, String(run.stats.updated)),
          run.stats.deactivated > 0 && syncChip('DEACTIVATED', {}),
          run.stats.deactivated > 0 && h('span', { class: 'small' }, String(run.stats.deactivated)),
          run.stats.rejected > 0 && syncChip('REJECTED', {}),
          run.stats.rejected > 0 && h('span', { class: 'small' }, String(run.stats.rejected))),
      },
      {
        key: 'status',
        label: t('steward.runStatus'),
        render: (run) => chip({
          glyph: run.status === 'APPLIED' ? '✓' : run.status === 'STAGED' ? '◐' : run.status === 'FAILED' ? '✕' : '–',
          tone: run.status === 'APPLIED' ? 'ok' : run.status === 'STAGED' ? 'wait' : run.status === 'FAILED' ? 'bad' : 'muted',
          label: run.status === 'APPLIED' ? t('steward.applied', { when: date(run.applied_at) }) : run.status,
        }, { size: 'sm' }),
      },
    ],
    rows: runs,
    onRowClick: (run) => navigate(`/master/runs/${run.id}`),
    caption: t('steward.runsTitle'),
  });
}

// -------------------------------------------------------------- reconciliation

async function reconciliationScreen(runId) {
  const host = h('div');
  mount(host, loading());

  let run;
  try {
    run = await api.syncRun(runId);
  } catch (err) {
    clear(host);
    mount(host, emptyState({ glyph: '✕', title: t('common.error'), body: err.message }));
    return host;
  }

  // Redrawn after Apply or Discard; the page keeps its place.
  function paint() {
    keepingPlace(host, paintRun);
  }

  function paintRun() {
    clear(host);
    const staged = run.status === 'STAGED';
    const changeCount = run.stats.added + run.stats.updated + run.stats.deactivated;

    mount(host,
      pageHead({
        title: t('steward.reconcileTitle', { id: run.filename }),
        subtitle: t('steward.reconcileSubtitle'),
        chips: [chip({
          glyph: staged ? '◐' : run.status === 'APPLIED' ? '✓' : '–',
          tone: staged ? 'wait' : run.status === 'APPLIED' ? 'ok' : 'muted',
          label: run.status,
        })],
        actions: [
          h('a', { class: 'btn btn--ghost', href: '#/master' }, `← ${t('steward.title')}`),
          staged && h('button', {
            class: 'btn btn--primary',
            type: 'button',
            onClick: async () => {
              const yes = await confirmAction({
                title: t('steward.applyRun', { n: changeCount }),
                body: t('steward.applyRunConfirm'),
                consequence: `+${run.stats.added} added · ${run.stats.updated} updated · ${run.stats.deactivated} deactivated`,
                confirmLabel: t('steward.applyRun', { n: changeCount }),
              });
              if (!yes) return;
              try {
                const result = await api.syncApply(runId);
                run = result.run;
                await refreshConfig();
                toast('Master data updated', { tone: 'ok' });
                paint();
              } catch (err) {
                toastApiError(err);
              }
            },
          }, t('steward.applyRun', { n: changeCount })),
          staged && h('button', {
            class: 'btn btn--ghost',
            type: 'button',
            onClick: async () => {
              const yes = await confirmAction({
                title: t('steward.discardRun'),
                body: 'This run will be discarded. Nothing in the master list changes.',
                confirmLabel: t('steward.discardRun'),
                tone: 'bad',
              });
              if (!yes) return;
              try {
                const result = await api.syncDiscard(runId);
                run = result.run;
                paint();
              } catch (err) {
                toastApiError(err);
              }
            },
          }, t('steward.discardRun')),
        ].filter(Boolean),
      }),

      run.error && h('div', { class: 'flagbox flagbox--bad' }, run.error),

      h('div', { class: 'grid grid--tiles', style: { marginBottom: 'var(--s-5)' } },
        statTile(t('steward.statAdded'), run.stats.added, 'ok'),
        statTile(t('steward.statUpdated'), run.stats.updated, 'info'),
        statTile(t('steward.statUnchanged'), run.stats.unchanged, 'muted'),
        statTile(t('steward.statDeactivated'), run.stats.deactivated, 'wait'),
        statTile(t('steward.statRejected'), run.stats.rejected, 'bad')),

      run.unmapped_columns?.length > 0 && h('div', { class: 'seam-note', style: { marginBottom: 'var(--s-4)' } },
        h('span', { 'aria-hidden': 'true' }, 'ℹ'),
        h('div', {},
          h('strong', {}, `${run.unmapped_columns.length} columns in the file are not mapped`),
          h('div', {}, truncate(run.unmapped_columns.join(', '), 160)))),

      ...['REJECTED', 'DEACTIVATED', 'ADDED', 'UPDATED']
        .filter((outcome) => run.by_outcome[outcome]?.count > 0)
        .map((outcome) => outcomeSection(outcome, run.by_outcome[outcome], run.dataset))
    );
  }

  paint();
  return host;
}

function statTile(label, value, tone) {
  // The chip foregrounds rather than the raw accents: these sit on --surface, and the
  // plain amber does not reach 3:1 there even at 24px bold.
  const colour = tone === 'muted' ? 'var(--ink-2)' : `var(--chip-${tone}-fg)`;
  return h('div', { class: 'tile' },
    h('div', { class: 'tile__label' }, label),
    h('div', { class: 'tile__value tnum', style: { color: colour } }, String(value ?? 0)));
}

function outcomeSection(outcome, group, dataset) {
  const keyField = dataset === 'PRODUCT' ? 'product_code' : 'customer_code';

  return h('section', { class: 'section' },
    h('div', { class: 'section__head' },
      h('h2', {},
        outcome === 'REJECTED' ? t('steward.rejectedRows') : t(`steward.stat${outcome.charAt(0)}${outcome.slice(1).toLowerCase()}`)),
      h('span', { class: 'section__hint' },
        group.truncated
          ? t('steward.rowsShown', { shown: group.rows.length, total: tn('steward.rowCount', group.count) })
          : tn('steward.rowCount', group.count))),

    table({
      columns: [
        { key: 'row_no', label: t('steward.rowNo'), width: '80px', render: (row) => row.row_no ?? '—' },
        { key: 'key', label: keyField, render: (row) => h('span', { class: 'mono' }, row.key || '—') },
        {
          key: 'detail',
          label: outcome === 'REJECTED' ? t('steward.rowProblem') : t('request.description'),
          render: (row) => outcome === 'REJECTED'
            ? h('span', { style: { color: 'var(--bad)' } }, row.message)
            : h('span', {}, truncate(row.record?.description || row.record?.name || row.before?.description || row.before?.name || '—', 70)),
        },
        {
          key: 'outcome',
          label: '',
          render: (row) => syncChip(row.outcome),
        },
      ],
      rows: group.rows,
      caption: outcome,
    }));
}
