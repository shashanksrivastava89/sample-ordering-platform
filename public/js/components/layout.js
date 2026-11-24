/**
 * App shell — the left rail and the main column, as in "Sample Ordering v6.dc.html".
 *
 * The rail is the product spine: brand, region, destinations, and the persona switcher
 * pinned to the bottom. The main column carries a sticky bar with search, master-data
 * freshness, the theme toggle and who you are.
 *
 * Navigation is role-aware — someone who never approves anything does not get an
 * Approvals item that is always empty — and every item carries a thin-line icon so the
 * area hue is never the only cue.
 */

import { h, clear } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import { initials } from '/shared/format.js';
import { date } from '/shared/format.js';
import { me, can, hasRole, subscribe, config } from '../store.js';
import { getMode, cycle, onChange as onThemeChange } from '../theme.js';
import { currentPath, onRouteChange, navigate } from '../router.js';
import { DESTINATIONS, iconForPath, hueVar } from '../zones.js';
import { chip } from './chip.js';
import { modal } from './modal.js';
import { api } from '../api.js';
import { toastError } from './toast.js';
import { holdBack } from '../phone.js';
import { SIGN_OUT_URL } from '../sign-in.js';

/** Thin-line SVG at the design system stroke weight. */
export function icon(paths, { size = 16, stroke = 'currentColor', width = 1.6 } = {}) {
  const svg = h('svg', {
    viewBox: '0 0 24 24', width: String(size), height: String(size),
    fill: 'none', stroke, 'stroke-width': String(width),
    'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    'aria-hidden': 'true', class: 'rail-nav__icon',
  });
  for (const d of [].concat(paths || [])) {
    svg.append(h('path', { d }));
  }
  return svg;
}

/**
 * Rail presentation, layered onto the shared destination table.
 *
 * zones.js owns hrefs, icons, areas and route matching; this adds only what needs the
 * session — the label, the count and whether the item is worth showing at all.
 */
const RAIL_PRESENTATION = {
  home: { labelKey: 'nav.home' },
  new: { labelKey: 'nav.newRequest', when: () => can('request.create') },
  // Only for people who raise requests. Customer service holds no request of their own and
  // a "My requests" that is always empty is a menu item that teaches people to skip menus.
  requests: { labelKey: 'nav.myRequests', count: (c) => c.mine, when: (c) => can('request.create') || c.mine > 0 },
  inbox: {
    labelKey: 'nav.inbox',
    count: (c) => c.inbox,
    // Shown to anyone who is an approver *or* currently holds something — a delegate can
    // end up with an inbox without carrying the APPROVER role.
    when: (c) => hasRole('APPROVER') || c.inbox > 0 || can('admin.config'),
  },
  cs: { labelKey: 'nav.csQueue', count: (c) => c.cs, when: () => can('request.cs') },
  master: { labelKey: 'nav.steward', when: () => can('master.sync') },
  admin: { labelKey: 'nav.admin', when: () => can('admin.config') },
  reports: { labelKey: 'nav.reports' },
  outbox: { labelKey: 'nav.outbox', when: () => me()?.dev_mode },
};

function railItems() {
  const counts = me()?.counts || {};
  return DESTINATIONS
    .map((dest) => {
      const presentation = RAIL_PRESENTATION[dest.key];
      if (!presentation) return null;
      return {
        ...dest,
        label: t(presentation.labelKey),
        count: presentation.count?.(counts) || null,
        visible: presentation.when ? presentation.when(counts) : true,
      };
    })
    .filter((item) => item && item.visible);
}

const isActive = (item) => item.match.test(currentPath());

// ---------------------------------------------------------------- left rail

function leftRail() {
  const items = h('nav', { class: 'rail-nav__items', 'aria-label': 'Main' });
  const foot = h('div', { class: 'rail-nav__foot' });

  function paintItems() {
    clear(items);
    for (const item of railItems()) {
      const active = isActive(item);
      items.append(h('a', {
        class: 'rail-nav__link',
        href: `#${item.href}`,
        'aria-current': active ? 'page' : null,
        // Each destination advertises its own hue, so the active item is tinted by where
        // it goes rather than by where you happen to be.
        style: {
          '--item-hue': hueVar(item.area),
          '--item-surface': hueVar(item.area, '-surface'),
        },
      },
      icon(item.icon, { size: 16, stroke: active ? 'currentColor' : 'var(--ink-muted)' }),
      h('span', { class: 'rail-nav__label' }, item.label),
      item.count ? h('span', { class: 'rail-nav__count' }, String(item.count)) : null));
    }
  }

  function paintFoot() {
    clear(foot);
    const state = me();
    // The switcher is a stand-in for sign-in. Once Microsoft signs people in it would be a
    // control that does nothing (the server refuses it), so the rail says who is signed in.
    if (!state?.dev_mode || state?.identity?.platform) {
      foot.append(
        h('div', { class: 'rail-nav__foot-label' }, t('nav.signedInAs')),
        h('div', {}, state?.user?.display_name || ''),
        h('div', { class: 'rail-nav__hint' }, state?.roles?.join(' · ') || ''),
        state?.identity?.platform
          ? h('a', { class: 'rail-nav__signout', href: SIGN_OUT_URL }, t('nav.signOut'))
          : null
      );
      return;
    }
    foot.append(
      h('div', { class: 'rail-nav__foot-label' }, t('nav.viewingAs')),
      h('button', {
        class: 'btn btn--sm',
        type: 'button',
        style: { width: '100%', justifyContent: 'space-between' },
        onClick: openPersonaPicker,
      },
      h('span', { class: 'nowrap', style: { overflow: 'hidden', textOverflow: 'ellipsis' } },
        state.user.email),
      h('span', { class: 'dim' }, '⌄')),
      h('div', { class: 'rail-nav__hint' }, t('nav.viewingAsHint'))
    );
  }

  paintItems();
  paintFoot();
  onRouteChange(paintItems);
  subscribe(() => { paintItems(); paintFoot(); });

  const region = config()?.region;

  return h('aside', { class: 'rail-nav', id: 'rail-nav' },
    h('div', { class: 'rail-nav__brand' },
      h('a', { href: '#/', onClick: (e) => { e.preventDefault(); navigate('/'); } },
        h('img', { class: 'rail-nav__logo', src: '/ds/assets/acme-logo.svg', alt: 'Acme' })),
      h('div', { class: 'rail-nav__wordmark' }, t('app.name'))),

    h('div', { class: 'rail-nav__region' },
      h('div', { class: 'rail-nav__region-pill' },
        h('span', { class: 'rail-nav__dot' }),
        h('strong', {}, region?.name || t('app.region')),
        h('span', { class: 'dim' }, `${region?.currency || 'INR'} · English`))),

    items,

    // The AI seam — but only when there is something to say.
    //
    // v6 puts a note here, and while the assistant was being built it explained why no
    // assistant was visible. Off, it explains the absence of a feature nobody has been
    // shown: permanent furniture describing a thing that is not there. The seam is still
    // reported honestly where that matters — Admin › Feature flags, and the seam bar on
    // screens the model would touch — which is the difference between hiding a broken
    // adapter and not advertising an absent one.
    //
    // It comes back if the assistant is ever switched on and cannot serve, because then a
    // user *has* been shown something that does not work.
    assistantNote(),

    foot);
}

/**
 * The assistant's state, when a reader would otherwise be confused by it.
 *
 * Off is not confusing: there is no assistant UI to wonder about. Enabled but unhealthy is,
 * so that is the case this speaks up for.
 */
function assistantNote() {
  const model = config()?.seams?.model;
  if (!model) return null;
  if (model.state === 'off' || model.enabled === false) return null;
  if (model.healthy !== false) return null;
  return h('p', { class: 'rail-nav__note' }, model.reason || t('seam.aiOffBody'));
}

/**
 * Become anybody the sheet names.
 *
 * This used to show the first eight people per role, which left most of the approval matrix
 * unreachable: you could not become a CDG requester and walk a CDG request through its own
 * chain, and that chain is the only way to test one. Now it is the whole directory with a
 * search box over it.
 *
 * Led by the address rather than the name. Display names are derived from the address by the
 * matrix importer, so they are a guess — a good one for "Jairaj Ware", a poor one for
 * "L Stacey Joshi" — and the address is what the sheet, the routing and eventually Entra
 * all agree on. What the matrix names each person as is the line that actually decides who
 * to pick: "Requester · CDG" or "Sales manager on 7 rows".
 */
async function openPersonaPicker() {
  let personas;
  try {
    personas = await api.devPersonas();
  } catch (err) {
    toastError(err.message);
    return;
  }

  const list = h('div', { class: 'persona-list' });
  const count = h('p', { class: 'help' });

  const become = async (email) => {
    try {
      await api.devImpersonate(email);
      window.location.reload();
    } catch (err) {
      toastError(err.message);
    }
  };

  /** Everything about a person, flattened, so one box searches all of it. */
  const haystack = (person) => [
    person.email,
    person.display_name,
    person.function,
    ...(person.roles || []),
    ...(person.divisions || []),
    ...(person.matrix || []).map((m) => m.role),
  ].filter(Boolean).join(' ').toLowerCase();

  function paint(query) {
    const q = String(query || '').trim().toLowerCase();
    const shown = personas.people.filter((p) => !q || haystack(p).includes(q));

    clear(list);
    clear(count);
    count.append(tn('nav.viewingAsCount', shown.length));

    if (!shown.length) {
      list.append(h('p', { class: 'help' }, t('nav.viewingAsNone')));
      return;
    }

    for (const person of shown) {
      const current = person.email === personas.current;
      list.append(h('button', {
        class: ['persona', current && 'persona--current'],
        type: 'button',
        'aria-current': current ? 'true' : null,
        onClick: () => become(person.email),
      },
      h('div', { class: 'persona__who' },
        h('span', { class: 'persona__email' }, person.email),
        h('span', { class: 'persona__name' },
          person.display_name,
          person.function ? ` · ${person.function}` : '')),
      h('div', { class: 'persona__tags' },
        ...(person.divisions || []).map((d) => chip(
          { glyph: '⌗', tone: 'info', label: d }, { size: 'sm' }
        )),
        ...(person.matrix || []).map((m) => h('span', { class: 'persona__role' },
          m.role,
          m.rows > 1 ? h('span', { class: 'dim' }, ` ×${m.rows}`) : null)),
        person.matrix?.length ? null : h('span', { class: 'dim small' }, t('nav.viewingAsNotInSheet')))));
    }
  }

  const search = h('input', {
    class: 'input',
    type: 'search',
    placeholder: t('nav.viewingAsSearch'),
    'aria-label': t('nav.viewingAsSearch'),
    onInput: (event) => paint(event.target.value),
  });

  paint('');

  modal({
    title: t('nav.viewingAs'),
    body: h('div', { class: 'stack stack--sm' },
      h('p', { class: 'help' }, t('nav.viewingAsHint')),
      search,
      count,
      list),
    wide: true,
    actions: [{ label: t('common.close'), tone: 'ghost', onClick: ({ close }) => close() }],
  });

  // The list is long; typing is the fastest way through it.
  setTimeout(() => search.focus(), 0);
}

// ------------------------------------------------------------------ top bar

const SUN = ['M12 7.8a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4z', 'M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4'];
const MOON = ['M21 12.8A8.5 8.5 0 1 1 11.2 3a6.8 6.8 0 0 0 9.8 9.8z'];
const SEARCH = ['M20 20l-3.6-3.6'];

function themeToggle() {
  const button = h('button', {
    class: 'icon-btn',
    type: 'button',
    'aria-label': t('a11y.themeToggle'),
    title: t('nav.themeCycle', { mode: t(`nav.theme${capitalise(getMode())}`) }),
    onClick: () => cycle(),
  });

  function paint() {
    clear(button);
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    button.append(icon(dark ? SUN : MOON, { size: 16, stroke: 'var(--ink-soft)', width: 1.5 }));
    button.title = t('nav.themeCycle', { mode: t(`nav.theme${capitalise(getMode())}`) });
  }
  paint();
  onThemeChange(paint);
  return button;
}

const capitalise = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Master-data freshness, in the bar where v6 puts it. This is the honest surface for the
 * sync seam: a green dot when the extract is current, an amber one when it is overdue.
 */
function freshnessPill() {
  const master = config()?.master;
  const products = master?.products;
  if (!products) return null;

  const stale = products.stale;
  const when = products.synced_at ? date(products.synced_at) : t('steward.neverSynced');

  return h('div', {
    class: ['topbar__freshness', stale && 'topbar__freshness--stale'],
    title: t(stale ? 'seam.syncManualBody' : 'seam.syncManual'),
  },
  h('span', {
    class: 'rail-nav__dot',
    style: stale ? { background: 'var(--status-warning)' } : null,
  }),
  h('span', {}, t(stale ? 'steward.overdueOn' : 'steward.syncedOn', { when })));
}

function topBar() {
  const state = me();
  const search = h('input', {
    type: 'search',
    placeholder: t('common.searchPlaceholder'),
    'aria-label': t('common.search'),
    onKeydown: (event) => {
      if (event.key !== 'Enter') return;
      const q = event.target.value.trim();
      if (q) navigate(`/requests?q=${encodeURIComponent(q)}`);
    },
  });

  return h('header', { class: 'topbar' },
    // Phones only (see app.css): the rail becomes a drawer, and this opens it.
    h('button', {
      class: 'topbar__menu',
      type: 'button',
      'aria-label': t('nav.menu'),
      'aria-controls': 'rail-nav',
      'aria-expanded': String(navIsOpen()),
      onClick: () => setNavOpen(!navIsOpen()),
    }, h('svg', {
      viewBox: '0 0 24 24', width: '22', height: '22', fill: 'none',
      stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'aria-hidden': 'true',
    }, h('path', { d: 'M4 7h16M4 12h16M4 17h16' }))),
    h('a', {
      class: 'topbar__logo',
      href: '#/',
      onClick: (e) => { e.preventDefault(); navigate('/'); },
    }, h('img', { src: '/ds/assets/acme-logo.svg', alt: 'Acme', height: '22' })),

    h('div', { class: 'topbar__search' },
      h('svg', {
        viewBox: '0 0 24 24', width: '15', height: '15', fill: 'none',
        stroke: 'var(--ink-muted)', 'stroke-width': '1.6', 'stroke-linecap': 'round',
        'aria-hidden': 'true',
      },
      h('circle', { cx: '11', cy: '11', r: '7' }),
      h('path', { d: SEARCH[0] })),
      search),

    freshnessPill(),

    h('div', { class: 'topbar__tools' },
      themeToggle(),
      h('div', { class: 'topbar__user' },
        h('div', { class: 'topbar__user-name' }, state.user.display_name),
        h('div', { class: 'topbar__user-role' }, state.roles.join(' · ') || t('common.none'))),
      h('div', { class: 'avatar' }, initials(state.user.display_name))));
}

/**
 * The stale banner v6 shows under the bar when master data has missed its extract.
 * Rendered only when it is true — no permanent decoration.
 */
function staleBanner() {
  const master = config()?.master;
  if (!master?.products?.stale) return null;
  return h('div', { class: 'stale-banner' },
    h('strong', {}, t('seam.syncManual')),
    h('span', { class: 'dim' }, t('seam.syncManualBody')));
}

// -------------------------------------------------------------------- shell

export function appShell(outlet) {
  const topbarHost = h('div');
  const bannerHost = h('div');

  function paintChrome() {
    clear(topbarHost);
    topbarHost.append(topBar());
    clear(bannerHost);
    const banner = staleBanner();
    if (banner) bannerHost.append(banner);
  }
  paintChrome();
  subscribe(paintChrome);

  // A phone has no room for the rail beside the page, so it becomes a drawer. Anything that
  // moves the reader somewhere else closes it: they have made their choice.
  onRouteChange(() => setNavOpen(false));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && navIsOpen()) setNavOpen(false);
  });

  return h('div', { class: 'app' },
    h('a', { class: 'skip-link', href: '#main' }, t('nav.skipToContent')),
    leftRail(),
    h('div', { class: 'nav-backdrop', 'aria-hidden': 'true', onClick: () => setNavOpen(false) }),
    h('div', { class: 'main-col' }, topbarHost, bannerHost, outlet));
}

/*
  The drawer, on phones.

  Held as a class on the shell rather than in a variable, because the top bar is rebuilt
  whenever the session changes and the button it rebuilds has to read the truth, not a copy.
  On a desktop the class does nothing: the rail is always beside the page.
*/
function navIsOpen() {
  return document.querySelector('.app')?.classList.contains('app--nav-open') || false;
}

/** While the drawer is open: the way the back gesture closes it (phone.js). */
let releaseNavBack = null;

function setNavOpen(open) {
  const app = document.querySelector('.app');
  if (!app) return;
  app.classList.toggle('app--nav-open', open);
  for (const button of document.querySelectorAll('.topbar__menu')) {
    button.setAttribute('aria-expanded', String(open));
  }
  // Into the drawer when it opens, so a keyboard or screen reader lands where the eye does.
  if (open) document.querySelector('#rail-nav a, #rail-nav button')?.focus();

  // Back closes the drawer, as it closes a dialog, rather than leaving the page behind it.
  if (open && !releaseNavBack) {
    releaseNavBack = holdBack(() => { releaseNavBack = null; setNavOpen(false); });
  } else if (!open && releaseNavBack) {
    const release = releaseNavBack;
    releaseNavBack = null;
    release();
  }
}

/**
 * Standard page header: icon, title, subtitle, actions.
 *
 * The area icon repeats beside the title so the cue survives contexts the rail does not
 * reach — a printed page, a screenshot pasted into a ticket.
 */
/**
 * @param {object} options
 *   sticky: pin the head to the top while the page scrolls. Worth it where the title is
 *   the answer to "which request is this?" — a long line grid otherwise scrolls the
 *   reference number away exactly when someone is checking a line against it.
 */
export function pageHead({ title, subtitle, actions = [], chips = [], glyph, sticky = false }) {
  const paths = glyph || iconForPath(currentPath());

  return h('div', { class: ['page-head', sticky && 'page-head--sticky'] },
    h('div', { class: 'page-head__text' },
      h('h1', {},
        paths && h('span', { class: 'page-head__glyph' },
          icon(paths, { size: 20, stroke: 'var(--page-hue, var(--brand-green-deep))', width: 1.7 })),
        h('span', {}, title)),
      chips.length > 0 && h('div', { class: 'row', style: { marginTop: 'var(--s-2)' } }, ...chips),
      subtitle && h('p', {}, subtitle)),
    actions.length > 0 && h('div', { class: 'page-head__actions' }, ...actions));
}

export function refreshNavCounts() {
  window.dispatchEvent(new CustomEvent('nvf:counts-changed'));
}
