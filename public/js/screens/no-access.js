/**
 * Signed in, but not part of the app.
 *
 * Any Acme account can sign in — the app, not Entra, decides who takes part (see
 * server/core/access.js) — so this is the page for everybody the app does not know. Most of
 * them will not be strangers. The likeliest visitor is somebody the approval matrix already
 * names, under an address spelt differently from the one their account has, and what they
 * need is to be told exactly that: here is the address you signed in with, give it to one of
 * these people, and the matrix has to say it the same way.
 *
 * So the page says who they are signed in as, who the app is for, who can add them — with a
 * mail already written — and offers a way out if they signed in with the wrong account. It
 * shows nothing of the app itself, and the server refuses every API they could call anyway.
 */

import { h } from '../dom.js';
import { t } from '/shared/copy.js';
import { api } from '../api.js';
import { toast } from '../components/toast.js';
import { SIGN_OUT_URL } from '../sign-in.js';

const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || name;

/** A mail to one admin, already saying everything they need to act on it. */
function mailTo(admin, person) {
  const subject = t('access.mailSubject');
  const body = t('access.mailBody', {
    admin: firstName(admin.display_name),
    name: person.display_name,
    email: person.email,
  });
  return `mailto:${admin.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

async function copyAddress(email) {
  try {
    await navigator.clipboard.writeText(email);
    toast(t('access.copied'), { tone: 'ok' });
  } catch {
    // No clipboard (an old browser, or permission refused): the address is on screen to copy.
    toast(t('access.copyFailed', { email }), { tone: 'wait' });
  }
}

/** @param {object} me the /api/me answer, with `access.participant` false */
export function noAccessPage(me) {
  const person = { email: me.user.email, display_name: me.user.display_name };
  const admins = me.access?.admins || [];
  // The token arrived without a mail address, so the app could only see the sign-in name.
  const noMail = me.identity?.matched_by === 'sign-in-name';

  document.title = `${t('access.title')} · ${t('app.name')}`;

  // So Admin › People can show who came by. Best effort: the page is what matters here.
  api.noteTurnedAway().catch(() => {});

  return h('main', { class: 'access-page', id: 'main', tabindex: '-1' },
    h('section', { class: 'access-card', 'aria-labelledby': 'access-title' },
      h('div', { class: 'access-card__brand' },
        h('img', { class: 'access-card__logo', src: '/ds/assets/acme-logo.svg', alt: 'Acme' }),
        h('span', { class: 'access-card__app' }, t('app.name'))),

      h('h1', { class: 'access-card__title', id: 'access-title' }, t('access.title')),
      h('p', { class: 'access-card__who' },
        t('access.signedInAs'), ' ',
        h('strong', {}, person.display_name),
        h('span', { class: 'access-card__address' }, person.email)),
      h('p', { class: 'access-card__lead' }, t('access.whoFor')),

      noMail && h('div', { class: 'flagbox flagbox--wait' },
        h('strong', {}, t('access.noMailTitle')),
        h('p', {}, t('access.noMailBody', { name: me.identity.sign_in_name }))),

      h('h2', { class: 'access-card__subtitle' }, t('access.howTitle')),
      h('ol', { class: 'access-card__steps' },
        h('li', {}, t('access.stepAsk')),
        h('li', {}, t('access.stepMatrix', { email: person.email }))),

      admins.length
        ? h('ul', { class: 'access-card__admins', 'aria-label': t('access.adminsLabel') },
          ...admins.map((admin) => h('li', { class: 'access-admin' },
            h('div', { class: 'access-admin__who' },
              h('span', { class: 'access-admin__name' }, admin.display_name),
              h('span', { class: 'access-admin__address' }, admin.email)),
            h('a', { class: 'btn btn--primary btn--sm', href: mailTo(admin, person) },
              t('access.emailAdmin', { name: firstName(admin.display_name) })))))
        : h('p', { class: 'flagbox flagbox--info' }, t('access.noAdmins')),

      h('p', { class: 'help' }, t('access.adminsCanSee')),

      h('div', { class: 'access-card__foot' },
        h('button', { class: 'btn btn--sm', type: 'button', onClick: () => copyAddress(person.email) },
          t('access.copyAddress')),
        me.identity?.platform && h('a', { class: 'btn btn--sm btn--ghost', href: SIGN_OUT_URL },
          t('access.otherAccount')))));
}
