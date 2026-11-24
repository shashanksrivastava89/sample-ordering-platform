/**
 * Approval matrix console.
 *
 * Fifty rows, twelve columns, and it decides who signs what — so the risk here is not that
 * somebody cannot find the edit control, it is that they change the wrong row and nobody
 * notices until an approval email lands on the wrong desk. Everything below is arranged
 * around that.
 *
 *   - **Search covers every attribute.** One box, matched against group, sub-group, zone,
 *     requester and every person named in any level. Typing a name finds every row that
 *     person touches, which is the question actually being asked most of the time.
 *   - **Replacing a person is one operation.** Somebody leaves; their successor inherits
 *     every row. Doing that by hand is how a chain ends up half-migrated, so it is a single
 *     staged change with a count and a preview of exactly where it lands.
 *   - **A new sheet is previewed before it is staged.** The diff is per cell and in words —
 *     "Ranbir Barrqushi → Andrea Singh as sales manager on 4 rows" — because "40 rows changed"
 *     is not something a human can approve.
 *   - **Nothing here goes live on save.** It stages; publishing stays the existing single
 *     audited transaction. There is no undo for a sent email.
 *
 * The three cell states are drawn differently on purpose: a name, a deliberate blank that
 * shortens the chain, and "N/A" meaning the level does not exist for that row. Reading a
 * blank as a mistake — or as an N/A — is the misreading that matters here.
 */

import { h, clear, mount, debounce, keepingPlace } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import { api } from '../api.js';
import { chip } from './chip.js';
import { table } from './table.js';
import { modal, confirmAction } from './modal.js';
import { toast, toastError, toastApiError } from './toast.js';
import { emptyState } from './empty-state.js';
import { can } from '../store.js';

const norm = (value) => String(value ?? '').trim().toLowerCase();

/**
 * The name behind an address, for anything a person reads.
 *
 * Populated from the directory the matrix endpoint sends. The sheet identifies people by
 * address — that is the point, so two people with one name cannot be confused — but 68 rows
 * of mailboxes is not a table anybody can scan. An address with no account falls back to
 * itself rather than to a blank: an unknown person still has to be findable.
 */
let names = {};
const nameOf = (value) => names[norm(value)] || value;

/** Every searchable word in a row, so one box can match anything in it. */
function haystack(row, matrix) {
  // Both the address and the name are searchable: a steward may paste either.
  const parts = [row.sr_no, row.group, row.sub_group, row.region_zone,
    row.requester, nameOf(row.requester)];
  for (const level of matrix.levels || []) {
    const cell = row.levels?.[level.key];
    parts.push(level.title);
    if (cell?.state === 'NOT_APPLICABLE') parts.push('n/a');
    for (const person of cell?.people || []) parts.push(person, nameOf(person));
  }
  for (const column of matrix.informed || []) {
    parts.push(column.title, ...(row.informed?.[column.key] || [])
      .flatMap((person) => [person, nameOf(person)]));
  }
  return parts.filter(Boolean).join(' ').toLowerCase();
}

/**
 * How one level cell reads. The states must not look alike.
 *
 * Three of them: a name, a deliberate blank, and "N/A". There used to be a fourth — a name
 * the sheet wrote in red, meaning the business had not settled it — and it is gone. The
 * matrix is followed as written now, so a cell either names somebody who approves or says
 * this row has no such step.
 */
function cellView(cell, { known }) {
  // N/A is tested first, and that ordering is the whole point. An N/A cell carries no
  // people either, so the emptiness check below used to swallow it and every CDG field
  // application row read as a blank — "this row skips the review" instead of "this row has
  // no review step at all". Two different statements about who reads the request first.
  if (cell?.state === 'NOT_APPLICABLE') {
    return h('span', { class: 'matrixcell matrixcell--na', title: t('matrix.naHint') }, 'N/A');
  }
  if (!cell || cell.state === 'SKIPPED' || !(cell.people || []).length) {
    return h('span', { class: 'matrixcell matrixcell--blank', title: t('matrix.blankHint') },
      t('matrix.blank'));
  }
  return h('span', { class: 'matrixcell' },
    ...cell.people.map((person, index) => h('span', {
      class: ['matrixcell__person', !known(person) && 'matrixcell__person--unknown'],
      // The address in the tooltip, always: a name is what you read, an address is what you
      // check when two of them look alike.
      title: known(person) ? person : t('matrix.unknownPersonHint', { name: person }),
    }, index > 0 ? ` / ${nameOf(person)}` : nameOf(person))));
}

export function matrixConsole({ onStaged } = {}) {
  const host = h('div');
  let data = null;
  const filters = { q: '', group: '', zone: '' };
  const editable = can('admin.config');

  // Reloaded after an upload or a replace; held at its height meanwhile, not collapsed to
  // a spinner under the reader.
  function load() {
    return keepingPlace(host, loadMatrix);
  }

  async function loadMatrix() {
    clear(host);
    host.append(h('div', { class: 'loading', role: 'status' },
      h('span', { class: 'spinner', 'aria-hidden': 'true' }), t('common.loading')));
    try {
      data = await api.getMatrix();
      names = data.directory || {};
      paint();
    } catch (err) {
      clear(host);
      host.append(emptyState({ glyph: '✕', title: t('common.error'), body: err.message }));
    }
  }

  /** The copy being looked at: staged if there is one, otherwise live. */
  const working = () => data.staged || data.live;
  const knownPeople = () => new Set((data.people || []).filter((p) => p.known).map((p) => norm(p.name)));

  // --- uploading a new sheet ---------------------------------------------------

  const fileInput = h('input', {
    type: 'file',
    class: 'sr-only',
    accept: '.xlsx,.csv',
    onChange: (event) => {
      const [file] = event.target.files || [];
      event.target.value = '';
      if (file) void preview(file);
    },
  });

  function readBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error(`${file.name} could not be read.`));
      reader.onload = () => {
        const result = String(reader.result || '');
        resolve(result.slice(result.indexOf(',') + 1));
      };
      reader.readAsDataURL(file);
    });
  }

  async function preview(file) {
    let result;
    try {
      result = await api.previewMatrix({
        filename: file.name,
        content_base64: await readBase64(file),
      });
    } catch (err) {
      toastApiError(err);
      return;
    }
    showDiff(result, file);
  }

  /**
   * The diff, in words, with staging as the only action that changes anything.
   *
   * Built from small pieces rather than one nested expression: this is the screen that has
   * to be right, and a diff that renders a paren out of place renders nothing at all.
   */
  function showDiff(result, file) {
    const { diff, stats, unknown_people: unknown, warnings } = result;

    // A renamed column is a different kind of news from a row that will not parse, and
    // reading them as one list buries the one that matters.
    const aliases = warnings.filter((w) => w.code === 'HEADER_ALIAS');
    const otherWarnings = warnings.filter((w) => w.code !== 'HEADER_ALIAS');
    const nothing = diff.summary.changed + diff.summary.added + diff.summary.removed === 0;

    const counts = h('div', { class: 'row' });
    if (diff.summary.changed > 0) {
      counts.append(chip({
        glyph: '±',
        tone: 'info',
        label: t('matrix.diffChanged', { rows: diff.summary.changed, cells: diff.summary.cells }),
      }, { size: 'sm' }));
    }
    if (diff.summary.added > 0) {
      counts.append(chip({ glyph: '+', tone: 'ok', label: t('matrix.diffAdded', { n: diff.summary.added }) }, { size: 'sm' }));
    }
    if (diff.summary.removed > 0) {
      counts.append(chip({ glyph: '−', tone: 'bad', label: t('matrix.diffRemoved', { n: diff.summary.removed }) }, { size: 'sm' }));
    }

    // A level appearing or disappearing changes every row at once, so it is called out
    // above the cell list rather than counted in with it.
    const structural = (diff.levels_added.length || diff.levels_removed.length)
      ? h('div', { class: 'flagbox flagbox--wait' },
        h('strong', {}, t('matrix.diffStructural')),
        h('p', {}, [
          diff.levels_added.length ? t('matrix.levelsAdded', { list: diff.levels_added.join(', ') }) : null,
          diff.levels_removed.length ? t('matrix.levelsRemoved', { list: diff.levels_removed.join(', ') }) : null,
        ].filter(Boolean).join(' ')))
      : null;

    const cellRows = diff.changed.flatMap((entry) => entry.cells.map((cell) => h('tr',
      h('td', { class: 'strong' }, nameOf(entry.row.requester)),
      h('td', {}, cell.label),
      h('td', { class: 'dim' }, cell.from || t('matrix.blank')),
      h('td', { class: 'strong' }, cell.to || t('matrix.blank')))));

    const cellTable = cellRows.length
      ? h('div', { class: 'table-wrap', style: { maxHeight: '38vh' } },
        h('table', { class: 'table' },
          h('thead', h('tr',
            h('th', { scope: 'col' }, t('matrix.colRequester')),
            h('th', { scope: 'col' }, t('matrix.colLevel')),
            h('th', { scope: 'col' }, t('matrix.colFrom')),
            h('th', { scope: 'col' }, t('matrix.colTo')))),
          h('tbody', ...cellRows)))
      : null;

    const body = h('div', { class: 'stack' });
    mount(body,
      h('p', { class: 'help' }, t('matrix.previewOf', { file: file.name, rows: stats.rows })),

      nothing
        ? h('div', { class: 'flagbox flagbox--ok' },
          h('strong', {}, t('matrix.diffNone')),
          h('p', {}, t('matrix.diffNoneBody')))
        : h('div', { class: 'stack stack--sm' },
          counts,
          structural,
          cellTable,
          diff.added.length > 0 && h('p', { class: 'help' },
            t('matrix.addedList', { list: diff.added.map((r) => nameOf(r.requester)).join(', ') })),
          diff.removed.length > 0 && h('p', { class: 'help' },
            t('matrix.removedList', { list: diff.removed.map((r) => nameOf(r.requester)).join(', ') }))),

      // Anyone named who has no directory account cannot be routed to. Said before
      // publishing, because afterwards it is somebody else's blocked submit.
      unknown.length > 0 && h('div', { class: 'flagbox flagbox--wait' },
        h('strong', {}, t('matrix.unknownTitle', { n: unknown.length })),
        h('p', {}, t('matrix.unknownBody', { list: unknown.join(', ') }))),

      // A file that would take out a large part of the matrix. Previewing it is always
      // allowed — that is how somebody discovers they picked the wrong file — but staging
      // it takes a second, deliberate press.
      result.needs_review && h('div', { class: 'flagbox flagbox--bad' },
        h('strong', {}, t('matrix.removalsTitle', { n: diff.summary.removed })),
        h('p', {}, result.needs_review),
        h('p', { class: 'help' }, t('matrix.removalsBody'))),

      aliases.length > 0 && h('div', { class: 'flagbox' },
        h('strong', {}, t('matrix.headerAlias')),
        ...aliases.map((w) => h('p', { class: 'help' }, w.message))),

      otherWarnings.length > 0 && h('div', { class: 'flagbox flagbox--wait' },
        h('strong', {}, tn('matrix.warnings', otherWarnings.length)),
        ...otherWarnings.map((w) => h('p', {},
          w.sheet_row ? `Row ${w.sheet_row}: ${w.message}` : w.message))));


    modal({
      title: t('matrix.previewTitle'),
      body,
      wide: true,
      actions: [
        { label: t('common.cancel'), tone: 'ghost', onClick: ({ close }) => close() },
        {
          label: result.needs_review ? t('matrix.stageAnyway') : t('matrix.stageUpload'),
          tone: result.needs_review ? 'danger' : 'primary',
          // Not autofocused when it would remove most of the matrix: the default action on
          // that dialog should not be the destructive one.
          autofocus: !result.needs_review,
          onClick: async ({ close, setBusy }) => {
            setBusy?.(t('common.saving'));
            try {
              await api.previewMatrix({
                filename: file.name,
                content_base64: await readBase64(file),
                stage: true,
                // Only ever true because the reason above was read and acted on.
                confirm_removals: Boolean(result.needs_review),
              });
              toast(t('matrix.staged'), { tone: 'wait' });
              close();
              await load();
              onStaged?.();
            } catch (err) {
              setBusy?.(null);
              toastApiError(err);
            }
          },
        },
      ],
    });
  }

  // --- replacing a person ------------------------------------------------------

  function openReplace(preset = '') {
    let from = preset;
    let to = '';
    const found = h('div', { class: 'help' });

    const refresh = debounce(async () => {
      if (!from.trim()) { clear(found); return; }
      try {
        const result = await api.matrixPerson(from);
        clear(found);
        mount(found, result.occurrences.length
          ? h('span', {}, t('matrix.replaceFound', {
            n: result.occurrences.length,
            list: [...new Set(result.occurrences.map((o) => o.label))].join(', '),
          }))
          : h('span', { class: 'field-warn' }, t('matrix.replaceNotFound', { name: from })));
      } catch {
        clear(found);
      }
    }, 300);

    const people = (data.people || []).map((p) => p.name);
    const nameList = h('datalist', { id: 'matrix-people' },
      ...people.map((name) => h('option', { value: name })));

    const body = h('div', { class: 'stack' },
      h('p', { class: 'help' }, t('matrix.replaceHint')),
      h('div', { class: 'field' },
        h('label', { class: 'label', for: 'replace-from' }, t('matrix.replaceFrom')),
        h('input', {
          class: 'input', id: 'replace-from', list: 'matrix-people',
          autocomplete: 'off', value: preset,
          onInput: (event) => { from = event.target.value; refresh(); },
        }),
        found),
      h('div', { class: 'field' },
        h('label', { class: 'label', for: 'replace-to' }, t('matrix.replaceTo')),
        h('input', {
          class: 'input', id: 'replace-to', list: 'matrix-people', autocomplete: 'off',
          onInput: (event) => { to = event.target.value; },
        }),
        h('p', { class: 'help' }, t('matrix.replaceToHint'))),
      nameList);

    if (preset) refresh();

    modal({
      title: t('matrix.replaceTitle'),
      body,
      actions: [
        { label: t('common.cancel'), tone: 'ghost', onClick: ({ close }) => close() },
        {
          label: t('matrix.replaceCta'),
          tone: 'primary',
          onClick: async ({ close, setBusy }) => {
            if (!from.trim() || !to.trim()) {
              toastError(t('matrix.replaceNeedBoth'));
              return;
            }
            setBusy?.(t('common.saving'));
            try {
              const result = await api.replaceMatrixPerson({ from, to });
              close();
              toast(tn('matrix.replaced', result.replacements, {
                n: result.replacements, from, to,
              }), { tone: 'wait' });
              if (result.unknown_user) {
                toastError(t('matrix.replaceUnknownUser', { name: to }));
              }
              await load();
              onStaged?.();
            } catch (err) {
              setBusy?.(null);
              toastApiError(err);
            }
          },
        },
      ],
    });
  }

  // --- painting ----------------------------------------------------------------

  function paint() {
    clear(host);
    const matrix = working();
    const known = knownPeople();
    const isKnown = (name) => known.has(norm(name));

    const rows = (matrix.rows || []).filter((row) => {
      if (filters.group && row.group !== filters.group) return false;
      if (filters.zone && row.region_zone !== filters.zone) return false;
      if (!filters.q.trim()) return true;
      // Every word has to appear somewhere in the row, so "ranbir east" narrows.
      const hay = haystack(row, matrix);
      return filters.q.toLowerCase().split(/\s+/).filter(Boolean).every((word) => hay.includes(word));
    });

    const groups = [...new Set((matrix.rows || []).map((r) => r.group).filter(Boolean))];
    const zones = [...new Set((matrix.rows || []).map((r) => r.region_zone).filter(Boolean))];

    mount(host,
      // --- what is being looked at, and where it came from --------------------
      data.staged && h('div', { class: 'flagbox flagbox--wait', style: { marginBottom: 'var(--s-4)' } },
        h('strong', {}, t('matrix.stagedTitle')),
        h('p', {}, t('matrix.stagedBody')),
        data.diff && h('p', { class: 'small' }, t('matrix.stagedSummary', {
          rows: data.diff.summary.changed,
          cells: data.diff.summary.cells,
          added: data.diff.summary.added,
          removed: data.diff.summary.removed,
        }))),

      h('section', { class: 'card', style: { marginBottom: 'var(--s-4)' } },
        h('div', { class: 'toolbar' },
          h('div', {},
            h('h3', { class: 'card__title' }, t('matrix.sourceTitle')),
            h('p', { class: 'help' }, matrix.source?.file
              ? t('matrix.sourceFrom', { file: matrix.source.file })
              : t('matrix.sourceUnknown')),
            editable && h('p', { class: 'help' }, t('matrix.exportHint'))),
          h('span', { class: 'toolbar__spacer' }),
          // Download first, upload second, in that order on the screen as well as in the
          // sentence — the loop is "start from what is live", and an upload button on its
          // own invites people to build a sheet from somewhere else.
          h('a', {
            class: 'btn btn--sm',
            href: '/api/admin/matrix/export.xlsx',
            download: '',
          }, t('matrix.exportSheet')),
          editable && h('button', {
            class: 'btn btn--sm', type: 'button', onClick: () => fileInput.click(),
          }, t('matrix.upload')),
          editable && h('button', {
            class: 'btn btn--sm', type: 'button', onClick: () => openReplace(),
          }, t('matrix.replaceCta'))),
        fileInput,

        // The levels the sheet declares, in order, with the value each starts at. This is
        // the chain, and it is read from the sheet rather than configured here.
        h('div', { class: 'row', style: { gap: 'var(--s-2)', flexWrap: 'wrap', marginTop: 'var(--s-3)' } },
          ...(matrix.levels || []).map((level) => chip({
            glyph: level.kind === 'REVIEWER' ? '◔' : '◇',
            tone: level.kind === 'REVIEWER' ? 'info' : 'muted',
            label: `${level.code} ${level.title}${level.applies_from_usd ? ` · from $${level.applies_from_usd.toLocaleString()}` : ''}`,
          }, { size: 'sm' })),
          ...(matrix.informed || []).map((column) => chip({
            glyph: '✉', tone: 'muted', label: `${column.title} · ${t('matrix.informedTag')}`,
          }, { size: 'sm' }))),
        h('p', { class: 'help' }, t('matrix.bandNote'))),

      // --- search across everything -------------------------------------------
      h('div', { class: 'toolbar' },
        h('input', {
          class: 'input search',
          type: 'search',
          autocomplete: 'off',
          placeholder: t('matrix.searchPlaceholder'),
          'aria-label': t('matrix.searchLabel'),
          value: filters.q,
          onInput: (event) => { filters.q = event.target.value; repaintRows(); },
        }),
        h('select', {
          class: 'select', style: { maxWidth: '140px' }, 'aria-label': t('matrix.colGroup'),
          onChange: (event) => { filters.group = event.target.value; repaintRows(); },
        },
        h('option', { value: '' }, t('matrix.allGroups')),
        ...groups.map((g) => h('option', { value: g, selected: g === filters.group }, g))),
        h('select', {
          class: 'select', style: { maxWidth: '140px' }, 'aria-label': t('matrix.colZone'),
          onChange: (event) => { filters.zone = event.target.value; repaintRows(); },
        },
        h('option', { value: '' }, t('matrix.allZones')),
        ...zones.map((z) => h('option', { value: z, selected: z === filters.zone }, z))),
        h('span', { class: 'toolbar__spacer' }),
        h('span', { class: 'dim small' }, t('matrix.showing', {
          shown: rows.length, total: (matrix.rows || []).length,
        }))),

      rowsHost);

    repaintRows();
  }

  const rowsHost = h('div');

  function repaintRows() {
    const matrix = working();
    const known = knownPeople();
    const isKnown = (name) => known.has(norm(name));

    const rows = (matrix.rows || []).filter((row) => {
      if (filters.group && row.group !== filters.group) return false;
      if (filters.zone && row.region_zone !== filters.zone) return false;
      if (!filters.q.trim()) return true;
      const hay = haystack(row, matrix);
      return filters.q.toLowerCase().split(/\s+/).filter(Boolean).every((word) => hay.includes(word));
    });

    clear(rowsHost);
    if (!rows.length) {
      rowsHost.append(emptyState({
        glyph: '⌕',
        title: t('matrix.noMatch', { q: filters.q }),
        body: t('matrix.noMatchBody'),
      }));
      // Keep the count honest even when nothing matches.
      const counter = host.querySelector('.toolbar .dim.small');
      if (counter) {
        counter.textContent = t('matrix.showing', { shown: 0, total: (matrix.rows || []).length });
      }
      return;
    }

    const columns = [
      { key: 'group', label: t('matrix.colGroup'), sortable: true },
      { key: 'sub_group', label: t('matrix.colSub'), sortable: true },
      { key: 'region_zone', label: t('matrix.colZone'), sortable: true },
      {
        key: 'requester',
        label: t('matrix.colRequester'),
        sortable: true,
        render: (row) => h('button', {
          class: 'linkish',
          type: 'button',
          title: t('matrix.replaceThis', { name: nameOf(row.requester) }),
          onClick: () => openReplace(row.requester),
        }, nameOf(row.requester)),
      },
      ...(matrix.levels || []).map((level) => ({
        key: level.key,
        label: `${level.code} ${level.title}`,
        sortValue: (row) => (row.levels?.[level.key]?.people || []).join(', '),
        render: (row) => cellView(row.levels?.[level.key], { known: isKnown }),
      })),
      ...(matrix.informed || []).map((column) => ({
        key: column.key,
        label: `✉ ${column.title}`,
        sortValue: (row) => (row.informed?.[column.key] || []).join(', '),
        render: (row) => h('span', { class: 'dim small' },
          (row.informed?.[column.key] || []).join(', ') || '—'),
      })),
    ];

    rowsHost.append(table({
      columns,
      rows,
      caption: t('matrix.tableCaption'),
      showDensityToggle: true,
    }));

    const counter = host.querySelector('.toolbar .dim.small');
    if (counter) {
      counter.textContent = t('matrix.showing', { shown: rows.length, total: (matrix.rows || []).length });
    }
  }

  void load();
  return host;
}
