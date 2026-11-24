/**
 * My requests.
 *
 * An admin or CSR also gets an "everyone's" tab — the same list with a wider scope, so
 * the wider view is not a separate screen with its own conventions.
 */

import { h, clear, keepingPlace, mount } from '../dom.js';
import { t } from '/shared/copy.js';
import { can } from '../store.js';
import { navigate } from '../router.js';
import { pageHead } from '../components/layout.js';
import { requestList } from '../components/request-list.js';

export default function requestsScreen(ctx) {
  const canSeeAll = can('request.viewAll');
  const initial = ctx.query.get('scope') === 'all' && canSeeAll ? 'all' : 'mine';
  const host = h('div');
  const listHost = h('div');

  function paint(scope) {
    // Held at its height until the other tab's list has loaded, rather than blinking out.
    return keepingPlace(listHost, () => paintList(scope));
  }

  function paintList(scope) {
    const list = requestList({
      scope,
      empty: scope === 'mine'
        ? {
          glyph: '○',
          title: t('list.emptyMine'),
          body: t('list.emptyMineBody'),
          action: can('request.create')
            ? { label: t('nav.newRequest'), onClick: () => navigate('/new') }
            : null,
        }
        : { glyph: '○', title: t('list.emptyMine'), body: t('list.emptyMineBody') },
    });
    clear(listHost);
    listHost.append(list);
    return list.ready;
  }

  const tabs = canSeeAll
    ? h('div', { class: 'tabs', role: 'tablist' },
      ...[
        { id: 'mine', label: t('list.myRequestsTitle') },
        { id: 'all', label: t('list.allTitle') },
      ].map((tab) => h('button', {
        class: 'tab',
        type: 'button',
        role: 'tab',
        'aria-selected': String(tab.id === initial),
        onClick: (event) => {
          for (const el of event.target.parentElement.children) {
            el.setAttribute('aria-selected', String(el === event.target));
          }
          paint(tab.id);
        },
      }, tab.label)))
    : null;

  mount(host,
    pageHead({
      title: t('list.myRequestsTitle'),
      actions: can('request.create')
        ? [h('a', { class: 'btn btn--primary', href: '#/new' }, `+ ${t('nav.newRequest')}`)]
        : [],
    }),
    tabs,
    listHost
  );

  paint(initial);
  return host;
}
