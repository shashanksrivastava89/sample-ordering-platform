/**
 * Who signed in, in the terms the rest of the app uses.
 *
 * Easy Auth names the caller in `x-ms-client-principal-name`, and at Acme that name is
 * the user principal name: u120729@example.com. The approval matrix, the directory,
 * every approval step and every mail address know the same person as
 * shashank_srivastava@example.com. Checked against Entra on 29 Sep: none of the 51 people
 * in UAT's directory sign in with their mail address. Taken at face value, the header would
 * give every one of them no roles, and every approver who opened their own approval link
 * would be told the decision belonged to somebody else.
 *
 * The sign-in token carries the mail address as well, in the optional `email` claim added
 * to the app registration for exactly this. So the middleware below puts that address
 * where the identity helpers in server.js look, before any route runs. Those helpers stay
 * as ADC wrote them; this changes what they are handed, not how they read it — the same
 * way the development identity stub does.
 *
 * Trusting the header is safe for the reason trusting Easy Auth is safe: it strips any
 * `x-ms-client-principal*` header a caller sends and injects its own. Where Easy Auth is not
 * in front of the app, in development, the stub decides identity and none of this matters.
 */

/** Where Easy Auth puts the `email` claim, after its claims mapping, and before it. */
const MAIL_CLAIMS = [
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
  'email',
];

/** App roles arrive as `roles` in the token; Easy Auth may name the type in `role_typ`. */
const ROLE_CLAIMS = [
  'roles',
  'http://schemas.microsoft.com/ws/2008/06/identity/claims/role',
];

/*
  App roles defined on the Entra registration, and the app role each one grants.

  One, deliberately. The platform admin is the root of trust: it decides who else may do
  what, so it is governed where IT can see and review it, and no person's address has to be
  written into seed data for somebody to be able to reach Admin. Everything else comes from
  the approval matrix and the app's own role list.
*/
const APP_ROLES = {
  'NVF.PlatformAdmin': 'PLATFORM_ADMIN',
};

const lower = (value) => String(value || '').trim().toLowerCase();

/**
 * The decoded `x-ms-client-principal` header, or null when there is none or it is unreadable.
 * @returns {{claims: {typ: string, val: string}[], role_typ?: string, name_typ?: string} | null}
 */
export function readPrincipal(headers = {}) {
  const encoded = headers['x-ms-client-principal'];
  if (!encoded) return null;
  try {
    const decoded = JSON.parse(Buffer.from(String(encoded), 'base64').toString('utf8'));
    return { ...decoded, claims: Array.isArray(decoded?.claims) ? decoded.claims : [] };
  } catch {
    return null;
  }
}

/** The mail address the sign-in token carries, lower-cased, or null. */
export function mailClaim(headers = {}) {
  const principal = readPrincipal(headers);
  if (!principal) return null;
  for (const type of MAIL_CLAIMS) {
    const found = principal.claims.find((claim) => claim.typ === type && lower(claim.val).includes('@'));
    if (found) return lower(found.val);
  }
  return null;
}

/** App roles granted in Entra, translated to the app's own role names. */
export function entraRoles(headers = {}) {
  const principal = readPrincipal(headers);
  if (!principal) return [];
  const types = new Set([...ROLE_CLAIMS, principal.role_typ].filter(Boolean));
  const granted = principal.claims
    .filter((claim) => types.has(claim.typ))
    .map((claim) => APP_ROLES[String(claim.val || '').trim()])
    .filter(Boolean);
  return [...new Set(granted)];
}

/**
 * Did Microsoft sign this person in, rather than the development stub?
 *
 * Easy Auth names the identity provider in `x-ms-client-principal-idp`; the stub never sets
 * it. That is the line between "the persona switcher decides who this is" and "a real
 * Acme account is signed in", which is what decides whether the switcher is offered.
 */
export function signedInByPlatform(headers = {}) {
  return Boolean(headers['x-ms-client-principal-idp']);
}

/**
 * Middleware: present the signed-in person by their mail address.
 *
 * Records what the sign-in said on `req.signIn` — the sign-in name and whether a mail
 * address came with it — so the screen for somebody the app does not know can say exactly
 * which account it saw, and Admin can tell an unknown person from a misconfigured claim.
 */
export function useMailAddress(req, res, next) {
  const name = req.headers['x-ms-client-principal-name'];
  if (!name) return next();

  const mail = mailClaim(req.headers);
  req.signIn = {
    name: String(name),
    mail,
    platform: signedInByPlatform(req.headers),
  };
  if (mail) req.headers['x-ms-client-principal-name'] = mail;
  next();
}
