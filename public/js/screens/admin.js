/**
 * Admin console — staged, then published.
 *
 * Edits collect in a staging area and take effect only on Publish. The approval matrix is
 * why: a half-edited matrix routes requests to the wrong people, and once approval mail
 * has gone out there is no taking it back.
 *
 * Feature flags are the exception — a single boolean has nothing to stage — and locked
 * flags say what they are blocked on rather than sitting greyed out with no explanation.
 */

import { h, clear, mount, debounce, keepingPlace } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import { date, dateTime } from '/shared/format.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { pageHead } from '../components/layout.js';
import { table } from '../components/table.js';
import { matrixConsole } from '../components/matrix-console.js';
import { peopleConsole } from '../components/people-console.js';
import { chip } from '../components/chip.js';
import { emptyState } from '../components/empty-state.js';
import { simpleField } from '../components/field.js';
import { confirmAction } from '../components/modal.js';
import { toast, toastApiError } from '../components/toast.js';
import { can, refreshConfig } from '../store.js';

const TABS = [
  { id: 'purposes', labelKey: 'admin.tabPurposes' },
  { id: 'matrix', labelKey: 'admin.tabMatrix' },
  { id: 'people', labelKey: 'admin.tabPeople' },
  { id: 'fx', labelKey: 'admin.tabFx' },
  { id: 'flags', labelKey: 'admin.tabFlags' },
  { id: 'users', labelKey: 'admin.tabUsers' },
  { id: 'templates', labelKey: 'admin.tabTemplates' },
  // The record of what everybody did. The platform admin's, not every region admin's: see
  // the route in server/routes/admin.js.
  { id: 'audit', labelKey: 'admin.tabAudit', capability: 'admin.platform' },
];

export default async function adminScreen() {
  if (!can('admin.config')) {
    return emptyState({
      glyph: '⊘',
      title: t('errors.forbiddenTitle'),
      body: t('errors.forbiddenBody', { region: 'IN' }),
      action: { label: t('errors.forbiddenCta'), onClick: () => navigate('/') },
    });
  }

  const host = h('div');
  const panel = h('div');
  const stagedBar = h('div');
  let data = await api.admin();
  let active = 'purposes';

  async function reload() {
    data = await api.admin();
    paintStaged();
    paintPanel();
  }

  /*
    The banner only, for the consoles.

    They stage things from inside themselves and already redraw what they show. Handing
    them `reload` meant every lane saved in People threw the whole console away and built a
    fresh one — the search box emptied and the person being edited vanished — and the
    console's own refresh then ran on the copy that was no longer on the page.
  */
  async function refreshStaged() {
    data = await api.admin();
    paintStaged();
  }

  function paintStaged() {
    clear(stagedBar);
    const staged = data.staged;
    if (!staged || !Object.keys(staged.sections || {}).length) {
      mount(stagedBar, h('p', { class: 'help' }, t('admin.noStaged')));
      return;
    }
    mount(stagedBar, h('div', { class: 'flagbox flagbox--wait' },
      h('strong', {}, t('admin.staged')),
      h('p', {}, staged.changes.map((c) => `${c.section} (${c.summary})`).join(' · ')),
      h('div', { class: 'btn-row', style: { marginTop: 'var(--s-3)' } },
        h('button', {
          class: 'btn btn--primary',
          type: 'button',
          onClick: async () => {
            const yes = await confirmAction({
              title: t('admin.publish'),
              body: t('admin.publishConfirm', { n: staged.changes.length }),
              consequence: staged.changes.map((c) => c.section).join(', '),
              confirmLabel: t('admin.publish'),
            });
            if (!yes) return;
            try {
              const result = await api.publishAdmin();
              await refreshConfig();
              toast(t('admin.published', { when: date(result.at), name: result.by }), { tone: 'ok' });
              reload();
            } catch (err) {
              toastApiError(err);
            }
          },
        }, t('admin.publish')),
        h('button', {
          class: 'btn btn--ghost',
          type: 'button',
          onClick: async () => {
            await api.discardStaged();
            toast('Staged changes discarded');
            reload();
          },
        }, t('admin.discardStaged')))));
  }

  async function stage(section, value) {
    try {
      await api.stageAdmin(section, value);
      toast(`${section} staged — publish to make it live`, { tone: 'wait' });
      reload();
    } catch (err) {
      toastApiError(err);
    }
  }

  function paintPanel() {
    // A tab switch or a save redraws the panel; the page keeps its place.
    keepingPlace(panel, () => {
      clear(panel);
      panel.append(PANELS[active]({ data, stage, reload, refreshStaged }));
    });
  }

  mount(host,
    pageHead({ title: t('admin.title'), subtitle: t('admin.subtitle') }),
    stagedBar,
    h('div', { class: 'tabs', role: 'tablist' },
      ...TABS.filter((tab) => !tab.capability || can(tab.capability)).map((tab) => h('button', {
        class: 'tab',
        type: 'button',
        role: 'tab',
        'aria-selected': String(tab.id === active),
        onClick: (event) => {
          active = tab.id;
          for (const el of event.target.parentElement.children) {
            el.setAttribute('aria-selected', String(el === event.target));
          }
          paintPanel();
        },
      }, t(tab.labelKey)))),
    panel
  );

  paintStaged();
  paintPanel();
  return host;
}

// ------------------------------------------------------------------- panels

const PANELS = {
  audit: () => auditPanel(),
  purposes: ({ data, stage }) => {
    const rows = data.live.purposes.map((purpose) => ({ ...purpose }));

    /**
     * Which value decides the approval band.
     *
     * One switch for the whole region, not one per purpose. It used to be per purpose, and
     * that was a mistake: the basis decides the USD band, the band decides the approvers, so
     * a per-purpose basis was a way for the purpose to change who signs off. The approval
     * matrix is the only thing allowed to do that.
     *
     * Everything sits on list price until finance answers (Jorja, 25 Aug: "uniformity for
     * all type of NVF requests"), and this is how that changes without a release.
     */
    const basisPicker = () => h('select', {
      class: 'select select--sm',
      'aria-label': t('admin.approvalBasis'),
      onChange: (event) => stage('region', {
        ...(data.live.region || {}),
        approval_basis: event.target.value,
      }),
    },
    h('option', {
      value: 'LIST_PRICE',
      selected: (data.live.region?.approval_basis || 'LIST_PRICE') === 'LIST_PRICE',
    }, t('admin.basisListPrice')),
    h('option', {
      value: 'STANDARD_COST',
      selected: data.live.region?.approval_basis === 'STANDARD_COST',
    }, t('admin.basisStandardCost')));

    return h('div', {},
      h('div', { class: 'card', style: { marginBottom: 'var(--s-4)' } },
        h('div', { class: 'row row--between' },
          h('div', {},
            h('div', { class: 'label' }, t('admin.approvalBasis')),
            h('p', { class: 'help' }, t('admin.approvalBasisHint'))),
          basisPicker())),
      table({
        columns: [
          { key: 'purpose', label: 'Purpose', sortable: true, render: (row) => h('div', {},
            h('span', { class: 'strong' }, row.purpose),
            row.note && h('span', { class: 'table__sub' }, row.note)) },
          { key: 'divisions', label: 'Divisions', render: (row) =>
            h('span', { class: 'small' }, (row.divisions || ['LSG']).join(', ')) },
          { key: 'order_type', label: 'Order type', render: (row) => row.order_type === 'TBC'
            ? chip({ glyph: '⚠', tone: 'wait', label: 'TBC' }, { size: 'sm' })
            : h('span', { class: 'mono' }, row.order_type) },
          { key: 'sales_office', label: 'Sales office' },
          { key: 'requires_invoice', label: 'Invoice fields', render: (row) => (row.requires_invoice
            ? chip({ glyph: '✓', tone: 'ok', label: t('common.yes') }, { size: 'sm' })
            : h('span', { class: 'dim' }, '—')) },
          { key: 'required_fields', label: 'Also required', render: (row) =>
            h('span', { class: 'small dim' }, (row.required_fields || []).join(', ') || '—') },
        ],
        rows,
        caption: t('admin.tabPurposes'),
      }));
  },

  /**
   * The approval matrix.
   *
   * Lifted into its own component: it is the system of record for who approves what, it
   * arrives as a spreadsheet that changes often, and the operations it needs — upload and
   * diff, search everything, replace a person everywhere — are nothing like the small
   * staged-section editors the other tabs use.
   */
  // `refreshStaged` is handed down so the console can refresh the page-level staged banner
  // after it stages something. Two staged indicators disagreeing is worse than one.
  matrix: ({ refreshStaged }) => matrixConsole({ onStaged: refreshStaged }),

  /**
   * People and their lanes.
   *
   * Next to the matrix rather than folded into "Users and roles" on purpose: adding an
   * account and giving somebody an approval path are the same job, and splitting them is how
   * an account ends up existing with no way to route anything to it.
   */
  people: ({ refreshStaged }) => peopleConsole({ onStaged: refreshStaged }),

  fx: ({ data, stage }) => {
    const fx = data.live.fx || {};
    const draft = { rate: fx.rate, effective_date: fx.effective_date, source: fx.source };
    const isPlaceholder = String(fx.source || '').toUpperCase().includes('PLACEHOLDER');

    return h('div', {},
      isPlaceholder && h('div', { class: 'flagbox flagbox--wait', style: { marginBottom: 'var(--s-4)' } },
        h('strong', {}, t('admin.fxPlaceholderWarn'))),

      h('div', { class: 'card' },
        h('div', { class: 'form-grid' },
          simpleField({
            key: 'rate', label: t('admin.fxRate'), type: 'number', step: '0.00001',
            value: fx.rate, width: 'third',
            help: `1 INR = ${fx.rate} USD`,
            onInput: (v) => { draft.rate = Number(v); },
          }),
          simpleField({
            key: 'effective', label: t('admin.fxEffective'), type: 'date',
            value: fx.effective_date, width: 'third',
            onInput: (v) => { draft.effective_date = v; },
          }),
          simpleField({
            key: 'source', label: t('admin.fxSource'), value: fx.source, width: 'third',
            onInput: (v) => { draft.source = v; },
          })),
        h('button', {
          class: 'btn btn--primary',
          type: 'button',
          onClick: () => stage('fx', draft),
        }, t('common.save'))));
  },

  flags: ({ data, reload }) => h('div', { class: 'stack' },
    ...data.live.flags.map((flag) => h('div', { class: 'card' },
      h('div', { class: 'row row--between' },
        h('div', {},
          h('div', { class: 'card__title' }, flag.label),
          h('p', { class: 'card__body' }, flag.description)),
        h('div', { class: 'row' },
          flag.locked
            ? chip({ glyph: '⊘', tone: 'muted', label: t('admin.flagLocked') }, { size: 'sm' })
            : h('button', {
              class: ['btn', 'btn--sm', flag.value === true && 'btn--ok'],
              type: 'button',
              'aria-pressed': String(flag.value === true),
              onClick: async () => {
                try {
                  await api.setFlag(flag.key, !flag.value);
                  await refreshConfig();
                  toast(`${flag.label} ${!flag.value ? 'on' : 'off'}`, { tone: 'ok' });
                  reload();
                } catch (err) {
                  toastApiError(err);
                }
              },
            }, flag.value === true ? t('admin.flagOn') : t('admin.flagOff')))),
      // A locked flag says exactly what it is waiting on, so nobody has to ask.
      flag.locked && h('p', { class: 'help' }, flag.locked_reason)))),

  users: ({ data }) => table({
    columns: [
      { key: 'display_name', label: 'Name', sortable: true, render: (row) => h('div', {},
        h('span', { class: 'strong' }, row.display_name),
        h('span', { class: 'table__sub' }, row.email)) },
      { key: 'function', label: 'Function', sortable: true },
      { key: 'roles', label: 'Roles', render: (row) => h('div', { class: 'row' },
        ...(row.roles || []).map((r) => chip({ glyph: '·', tone: 'muted', label: r.role }, { size: 'sm' }))) },
      { key: 'theme_pref', label: 'Theme', render: (row) => h('span', { class: 'small dim' }, row.theme_pref) },
    ],
    rows: data.live.users,
    caption: t('admin.tabUsers'),
    showDensityToggle: true,
  }),

  templates: ({ data, reload }) => h('div', {},
    /*
      Whether this environment is serving the form this build describes.

      The template lives in the database and a deploy does not replace it, so the two can
      drift silently — and did, until the 8 Sep review was half spent on field rules that had
      been changed a week earlier and never reached UAT. Stated here, with the button that
      fixes it.
    */
    data.form && h('section', {
      class: ['flagbox', data.form.matches_code ? 'flagbox--ok' : 'flagbox--bad'],
      style: { marginBottom: 'var(--s-4)' },
    },
    h('strong', {}, data.form.matches_code
      ? t('admin.formCurrent', { n: data.form.version })
      : t('admin.formStale', { n: data.form.version })),
    h('p', {}, data.form.matches_code
      ? t('admin.formCurrentBody', {
        when: data.form.published_at ? dateTime(data.form.published_at) : '—',
      })
      : t('admin.formStaleBody', {
        when: data.form.published_at ? dateTime(data.form.published_at) : '—',
      })),
    !data.form.matches_code && h('p', { class: 'help' }, t('admin.formRepublishHint')),
    h('button', {
      class: ['btn', 'btn--sm', !data.form.matches_code && 'btn--primary'],
      type: 'button',
      onClick: async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          const { form } = await api.republishForm();
          toast(t('admin.formRepublished', { n: form.version }), { tone: 'ok' });
          await reload();
        } catch (err) {
          toast(err.message, { tone: 'bad' });
          button.disabled = false;
        }
      },
    }, t('admin.formRepublish'))),

    h('p', { class: 'help', style: { marginBottom: 'var(--s-3)' } },
      'Submitted requests keep the template version they were created against, so a form change never rewrites what an approver already agreed to.'),
    table({
      columns: [
        { key: 'version', label: 'Version', sortable: true, render: (row) => t('admin.templateVersion', { n: row.version }) },
        { key: 'status', label: t('admin.templateStatus'), render: (row) => chip({
          glyph: row.status === 'PUBLISHED' ? '✓' : '○',
          tone: row.status === 'PUBLISHED' ? 'ok' : 'muted',
          label: row.status,
        }, { size: 'sm' }) },
        { key: 'published_at', label: 'Published', render: (row) => row.published_at ? dateTime(row.published_at) : '—' },
        { key: 'fields', label: 'Fields', render: (row) =>
          h('span', { class: 'small dim' },
            `${row.schema.header_fields.length} header · ${row.schema.line_columns.length} line columns`) },
      ],
      rows: data.live.templates,
      caption: t('admin.tabTemplates'),
    })),
};

// ------------------------------------------------------------------- audit trail

/**
 * Everything that happened, for the person who has to answer for it.
 *
 * Euan's framing on 23 Sep: when an auditor asks how a request was approved, the evidence
 * should be in the system rather than in somebody's inbox. So the whole regional trail is
 * here, newest first, filterable by the things an auditor actually asks about — which request,
 * whose action, what kind, when — and the same filter downloads as a CSV. Narrowed to one NVF
 * number, that file is the request's evidence pack: every step and every notification it sent.
 */
function auditPanel() {
  const PAGE = 100;
  const filters = { ref: '', actor: '', action: '', from: '', to: '' };
  let offset = 0;

  const host = h('div', { class: 'stack' });
  const summary = h('p', { class: 'help', 'aria-live': 'polite' });
  const results = h('div');
  const pager = h('div', { class: 'row' });
  const actionSelect = h('select', {
    class: 'select',
    'aria-label': t('admin.auditAction'),
    onChange: (event) => { filters.action = event.target.value; offset = 0; load(); },
  }, h('option', { value: '' }, t('admin.auditActionAll')));

  const csv = h('a', { class: 'btn btn--sm', href: api.adminAuditCsvUrl({}), download: 'nvf-audit.csv' },
    t('admin.auditCsv'));
  const syncCsv = () => {
    csv.href = api.adminAuditCsvUrl(filters);
    csv.setAttribute('download', filters.ref ? `nvf-audit-${filters.ref}.csv` : 'nvf-audit.csv');
  };

  const typed = (key, labelKey, placeholderKey) => {
    const apply = debounce(() => { offset = 0; load(); }, 300);
    return h('label', { class: 'audit-filter' },
      h('span', { class: 'label' }, t(labelKey)),
      h('input', {
        class: 'input',
        type: 'search',
        placeholder: t(placeholderKey),
        onInput: (event) => { filters[key] = event.target.value.trim(); apply(); },
      }));
  };
  const day = (key, labelKey) => h('label', { class: 'audit-filter' },
    h('span', { class: 'label' }, t(labelKey)),
    h('input', {
      class: 'input',
      type: 'date',
      onChange: (event) => { filters[key] = event.target.value; offset = 0; load(); },
    }));

  let actionsPainted = false;
  function paintActions(actions) {
    if (actionsPainted || !actions?.length) return;
    actionsPainted = true;
    for (const action of actions) actionSelect.append(h('option', { value: action.code }, action.label));
  }

  // Every filter change and page turn reloads the table; it keeps its height meanwhile, so
  // the pager the reader just pressed is still under their finger.
  function load() {
    return keepingPlace(results, loadPage);
  }

  async function loadPage() {
    syncCsv();
    clear(results);
    results.append(h('p', { class: 'dim small' }, t('common.loading')));
    let data;
    try {
      data = await api.adminAudit({ ...filters, limit: PAGE, offset });
    } catch (err) {
      clear(results);
      toastApiError(err);
      return;
    }
    paintActions(data.actions);

    clear(summary);
    summary.append(data.total
      ? t('admin.auditShowing', {
        from: offset + 1, to: offset + data.events.length, total: data.total,
      })
      : t('admin.auditNone'));

    clear(results);
    results.append(table({
      caption: t('admin.tabAudit'),
      rows: data.events,
      empty: { glyph: '⌕', title: t('admin.auditNone'), body: t('admin.auditNoneBody') },
      columns: [
        { key: 'at', label: t('admin.auditColWhen'), render: (row) => h('span', { class: 'nowrap' }, dateTime(row.at)) },
        { key: 'label', label: t('admin.auditColWhat') },
        {
          key: 'ref_no',
          label: t('admin.auditColRequest'),
          render: (row) => (row.request_id
            ? h('a', { href: `#/requests/${row.request_id}` }, row.ref_no || t('admin.auditDraft'))
            : h('span', { class: 'dim' }, row.entity ? String(row.entity).toLowerCase() : '—')),
        },
        { key: 'actor', label: t('admin.auditColWho'), render: (row) => row.actor_name || row.actor || '—' },
        { key: 'detail', label: t('admin.auditColDetail'), render: (row) => row.detail || '' },
      ],
    }));

    clear(pager);
    if (offset > 0) {
      pager.append(h('button', {
        class: 'btn btn--sm', type: 'button',
        onClick: () => { offset = Math.max(0, offset - PAGE); load(); },
      }, t('admin.auditNewer')));
    }
    if (offset + data.events.length < data.total) {
      pager.append(h('button', {
        class: 'btn btn--sm', type: 'button',
        onClick: () => { offset += PAGE; load(); },
      }, t('admin.auditOlder')));
    }
  }

  mount(host,
    h('p', { class: 'help' }, t('admin.auditIntro')),
    h('div', { class: 'audit-filters' },
      typed('ref', 'admin.auditRef', 'admin.auditRefPlaceholder'),
      typed('actor', 'admin.auditActor', 'admin.auditActorPlaceholder'),
      h('label', { class: 'audit-filter' }, h('span', { class: 'label' }, t('admin.auditAction')), actionSelect),
      day('from', 'admin.auditFrom'),
      day('to', 'admin.auditTo'),
      h('div', { class: 'audit-filter audit-filter--end' }, csv)),
    summary,
    results,
    pager);

  load();
  return host;
}
