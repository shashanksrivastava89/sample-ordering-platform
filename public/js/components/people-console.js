/**
 * People, and the approval lanes they sit in — one screen, one question.
 *
 * Adding an account and putting somebody into the approval matrix used to be two jobs in two
 * places, and doing only the first is the commonest way a request becomes unroutable: the
 * account exists, the sheet still names whoever left, and nobody finds out until a request is
 * stuck with a person who cannot act.
 *
 * So the screen asks for an address and lets the answer decide what it offers. Not found is
 * a useful answer here, not a dead end — it is how somebody gets added. Found with no lanes
 * means an account that cannot raise or approve anything yet. Found with lanes shows all of
 * them, because "which of Tiarna's two paths am I looking at" is the question a steward
 * actually has.
 *
 * Lane edits stage. The matrix decides who signs off what; nothing changes it without the
 * same review a sheet upload gets.
 */

import { h, clear, keepingPlace, mount } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import { dateTime } from '/shared/format.js';
import { api } from '../api.js';
import { chip } from './chip.js';
import { toast, toastApiError } from './toast.js';
import { modal } from './modal.js';
import { emptyState } from './empty-state.js';

const ROLES = [
  'REQUESTER', 'DELEGATE', 'APPROVER', 'SALES_ADMIN', 'CSR',
  'DATA_STEWARD', 'SUPER_APPROVER', 'REGION_ADMIN', 'PLATFORM_ADMIN',
];

const norm = (value) => String(value || '').trim().toLowerCase();
const isAddress = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(norm(value));

export function peopleConsole({ onStaged } = {}) {
  const host = h('div');
  const results = h('div');
  let found = null;

  const input = h('input', {
    class: 'input',
    type: 'search',
    id: 'people-search',
    placeholder: t('people.searchPlaceholder'),
    autocomplete: 'off',
    onKeyDown: (event) => { if (event.key === 'Enter') void search(); },
  });

  // Also runs after every lane saved; the lane cards stay at their height meanwhile.
  function search() {
    return keepingPlace(results, lookUp);
  }

  async function lookUp() {
    const email = norm(input.value);
    clear(results);
    if (!email) return;
    if (!isAddress(email)) {
      // The matrix identifies people by address, so searching by name would find a person
      // and still leave the question of which account they are.
      mount(results, h('div', { class: 'flagbox flagbox--wait' },
        h('strong', {}, t('people.needAddress')),
        h('p', {}, t('people.needAddressBody'))));
      return;
    }

    mount(results, h('div', { class: 'loading', role: 'status' },
      h('span', { class: 'spinner', 'aria-hidden': 'true' }), t('common.loading')));
    try {
      found = await api.person(email);
    } catch (err) {
      clear(results);
      toastApiError(err);
      return;
    }
    paint();
  }

  // --- adding somebody who is not there yet ---------------------------------

  function addPersonForm(email) {
    const name = h('input', { class: 'input', id: 'new-person-name', autocomplete: 'off' });
    const fn = h('input', { class: 'input', id: 'new-person-function', autocomplete: 'off' });
    const picked = new Set(['REQUESTER']);

    const roleBoxes = ROLES.map((role) => {
      const box = h('input', {
        type: 'checkbox',
        id: `role-${role}`,
        checked: picked.has(role),
        onChange: (event) => {
          if (event.target.checked) picked.add(role);
          else picked.delete(role);
        },
      });
      return h('label', { class: 'checkline', for: `role-${role}` }, box, ' ', role);
    });

    return h('div', { class: 'card' },
      h('h3', { class: 'card__title' }, t('people.addTitle', { email })),
      h('p', { class: 'help' }, t('people.addBody')),

      h('div', { class: 'field' },
        h('label', { class: 'label', for: 'new-person-name' }, t('people.name')), name),
      h('div', { class: 'field' },
        h('label', { class: 'label', for: 'new-person-function' }, t('fields.functionName')), fn),

      h('fieldset', { class: 'field' },
        h('legend', { class: 'label' }, t('people.roles')),
        h('p', { class: 'help' }, t('people.rolesHint')),
        h('div', { class: 'checkgrid' }, ...roleBoxes)),

      h('button', {
        class: 'btn btn--primary',
        type: 'button',
        onClick: async (event) => {
          if (!name.value.trim()) { toast(t('people.nameNeeded'), { tone: 'bad' }); return; }
          event.target.disabled = true;
          try {
            await api.addPerson({
              email,
              display_name: name.value.trim(),
              function: fn.value.trim() || null,
              roles: [...picked],
            });
            toast(t('people.added', { name: name.value.trim() }), { tone: 'ok' });
            await search();
            // They have access now, so they come off the list of people turned away.
            void paintTurnedAway();
          } catch (err) {
            event.target.disabled = false;
            toastApiError(err);
          }
        },
      }, t('people.addCta')));
  }

  // --- lanes ----------------------------------------------------------------

  /** One lane, as a row of cells that can be edited in place. */
  function laneCard(lane) {
    const draft = JSON.parse(JSON.stringify(lane));
    const nameOf = (email) => found.directory?.[norm(email)] || email;

    const cellField = (level) => {
      const cell = draft.levels?.[level.key] || { state: 'SKIPPED', people: [], notation: 'BLANK' };
      const box = h('input', {
        class: 'input input--sm',
        value: (cell.people || []).join(', '),
        placeholder: t('people.lanePlaceholder'),
        autocomplete: 'off',
        onChange: (event) => {
          const people = event.target.value.split(',').map((x) => norm(x)).filter(Boolean);
          // An empty cell and "N/A" mean the same thing to the routing — the level is
          // skipped — so an emptied box becomes a deliberate blank, not a missing value.
          draft.levels[level.key] = people.length
            ? { state: 'NAMED', people }
            : { state: 'SKIPPED', people: [], notation: 'BLANK' };
        },
      });
      return h('div', { class: 'field field--third' },
        h('label', { class: 'label' }, level.title,
          level.band?.label ? h('span', { class: 'label__opt' }, ` ${level.band.label}`) : null),
        box,
        (cell.people || []).length
          ? h('p', { class: 'help' }, (cell.people || []).map(nameOf).join(', '))
          : h('p', { class: 'help' }, t('people.laneSkipped')));
    };

    const context = (key, label, values) => {
      const box = h('input', {
        class: 'input input--sm',
        value: draft[key] || '',
        list: values.length ? `list-${key}` : null,
        autocomplete: 'off',
        onChange: (event) => { draft[key] = event.target.value.trim() || null; },
      });
      return h('div', { class: 'field field--third' },
        h('label', { class: 'label' }, label),
        box,
        values.length
          ? h('datalist', { id: `list-${key}` }, ...values.map((v) => h('option', { value: v })))
          : null);
    };

    return h('section', { class: 'card', style: { marginBottom: 'var(--s-3)' } },
      h('div', { class: 'toolbar' },
        h('h3', { class: 'card__title' }, t('people.laneTitle', { n: (lane.lane ?? 0) + 1 })),
        h('span', { class: 'toolbar__spacer' }),
        h('button', {
          class: 'btn btn--sm',
          type: 'button',
          onClick: () => void applyLane('update', lane.lane, draft),
        }, t('people.laneSave')),
        h('button', {
          class: 'btn btn--sm btn--ghost',
          type: 'button',
          onClick: () => confirmDelete(lane),
        }, t('people.laneDelete'))),

      h('div', { class: 'grid' },
        context('group', t('matrix.colGroup'), found.groups || []),
        context('sub_group', t('matrix.colSub'), found.sub_groups || []),
        context('region_zone', t('matrix.colZone'), found.zones || [])),

      h('div', { class: 'grid' }, ...(found.levels || []).map(cellField)));
  }

  function confirmDelete(lane) {
    modal({
      title: t('people.laneDeleteTitle', { n: (lane.lane ?? 0) + 1 }),
      body: h('div', {},
        h('p', {}, t('people.laneDeleteBody')),
        (found.lanes || []).length === 1
          ? h('div', { class: 'flagbox flagbox--bad' },
            h('strong', {}, t('people.laneLastTitle')),
            h('p', {}, t('people.laneLastBody')))
          : null),
      actions: [
        { label: t('common.cancel'), tone: 'ghost', onClick: ({ close }) => close() },
        {
          label: t('people.laneDelete'),
          tone: 'danger',
          onClick: async ({ close }) => { close(); await applyLane('delete', lane.lane); },
        },
      ],
    });
  }

  async function applyLane(action, lane, row) {
    try {
      const result = await api.personLane(found.email, { action, lane, row });
      toast(result.summary, { tone: 'wait' });
      onStaged?.();
      await search();
    } catch (err) {
      toastApiError(err);
    }
  }

  // --- painting -------------------------------------------------------------

  function paint() {
    clear(results);
    if (!found) return;

    if (!found.found) {
      mount(results, addPersonForm(found.email));
      return;
    }

    const user = found.user;
    const roles = [...new Set((user.roles || []).map((r) => r.role))];

    mount(results,
      h('section', { class: 'card', style: { marginBottom: 'var(--s-4)' } },
        h('div', { class: 'toolbar' },
          h('div', {},
            h('h3', { class: 'card__title' }, user.display_name),
            h('p', { class: 'help mono' }, user.email)),
          h('span', { class: 'toolbar__spacer' }),
          ...roles.map((role) => chip({ glyph: '◆', tone: 'muted', label: role }, { size: 'sm' }))),

        /*
          Only when it is actually a problem.

          A requester having no approver role is the normal case, not a warning — most people
          in the sheet only raise requests. It matters when the matrix already names them as
          somebody's approver, because then there is a row that cannot route.
        */
        found.can_approve === false && found.approves_on?.length
          ? h('div', { class: 'flagbox flagbox--bad' },
            h('strong', {}, t('people.cannotApproveTitle')),
            h('p', {}, t('people.cannotApproveBody', { n: found.approves_on.length })))
          : null,

        found.approves_on?.length
          ? h('p', { class: 'help' },
            t('people.approvesOn', { n: found.approves_on.length }))
          : null),

      // Their own lanes: how their requests get approved.
      h('div', { class: 'toolbar', style: { marginBottom: 'var(--s-3)' } },
        h('h3', { class: 'card__title' }, t('people.lanesTitle')),
        h('span', { class: 'toolbar__spacer' }),
        h('button', {
          class: 'btn btn--sm btn--primary',
          type: 'button',
          onClick: () => void applyLane('add'),
        }, t('people.laneAdd'))),

      (found.lanes || []).length
        ? h('div', {}, ...found.lanes.map(laneCard))
        : emptyState({
          glyph: '◇',
          title: t('people.noLanesTitle'),
          body: t('people.noLanesBody'),
        }));
  }

  // --- people who signed in and were turned away --------------------------------

  /*
    Everybody signed in with a Acme account the app does not know, by the address their
    account actually has. Usually that is somebody the approval matrix names under a
    differently spelt address, so the fix starts from here: look the real address up, add
    the person, and correct the matrix to say the same thing. Drawn only when there is
    somebody on it, and quietly left out if it cannot be read.
  */
  const turnedAwayHost = h('div');

  async function paintTurnedAway() {
    let data;
    try {
      data = await api.turnedAway();
    } catch {
      return;
    }
    clear(turnedAwayHost);
    if (!data.people?.length) return;
    mount(turnedAwayHost, h('section', { class: 'card turned-away', 'aria-labelledby': 'turned-away-title' },
      h('h3', { class: 'card__title', id: 'turned-away-title' },
        tn('people.turnedAwayTitle', data.people.length)),
      h('p', { class: 'help' }, t('people.turnedAwayBody', { days: data.window_days })),
      h('ul', { class: 'turned-away__list' },
        ...data.people.map((person) => h('li', { class: 'turned-away__row' },
          h('div', { class: 'turned-away__who' },
            h('span', { class: 'strong' }, person.display_name),
            h('span', { class: 'table__sub' }, person.email)),
          h('span', { class: 'turned-away__when' }, t('people.turnedAwayWhen', { when: dateTime(person.at) })),
          h('button', {
            class: 'btn btn--sm',
            type: 'button',
            onClick: () => {
              input.value = person.email;
              void search();
            },
          }, t('people.turnedAwayCta')))))));
  }

  mount(host,
    h('p', { class: 'help', style: { marginBottom: 'var(--s-3)' } }, t('people.intro')),
    turnedAwayHost,
    h('div', { class: 'toolbar', style: { marginBottom: 'var(--s-4)' } },
      h('label', { class: 'sr-only', for: 'people-search' }, t('people.searchLabel')),
      input,
      h('button', { class: 'btn btn--sm', type: 'button', onClick: () => void search() },
        t('people.searchCta'))),
    results);

  void paintTurnedAway();

  return host;
}
