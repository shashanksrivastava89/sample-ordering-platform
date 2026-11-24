/**
 * An application token for Microsoft Graph, from the platform's own managed identity.
 *
 * The app sends mail as itself, from one shared mailbox, not on behalf of whoever happens to
 * be signed in — approval mail has to come from the same address every time or the rules
 * people write in Outlook stop matching it. So it needs an application token.
 *
 * There is exactly one way to get one here, and it is a constraint worth stating rather than
 * working around. App Service assigns the deployment an identity and injects a loopback
 * endpoint that hands over tokens for it; no secret exists, so none can be committed, leaked
 * or left to expire on a Friday. The alternative — a registered application and a client
 * secret — would mean this app performing its own token exchange against Entra with a client
 * id and a tenant id in its configuration, and that is precisely what tests/adc.test.js
 * forbids and CLAUDE.md forbids above it: Easy Auth owns identity, and the one thing that
 * keeps that true is that nothing here knows how to talk to Entra.
 *
 * If Mail.Send cannot be granted to a managed identity, that is a conversation with IT and a
 * deliberate change to those rules — not a fallback quietly built in against them.
 *
 * No identifiers live here. The mailbox is configuration; the identity is the platform's.
 */

import { GRAPH_RESOURCE, managedIdentityEndpoint } from '../core/env.js';

/** Ask for a new token this long before the current one actually expires. */
const RENEW_SKEW_MS = 5 * 60 * 1000;

/**
 * Can this process get a token at all?
 * @returns {{kind: 'managed-identity'|'none', detail: string}}
 */
export function tokenSource() {
  return managedIdentityEndpoint()
    ? { kind: 'managed-identity', detail: 'the App Service managed identity' }
    : {
      kind: 'none',
      detail: 'no managed identity is assigned to this App Service',
    };
}

let cached = null;

/** Test seam, and how a reassigned identity takes effect without a restart. */
export function forgetToken() { cached = null; }

/**
 * A bearer token for Graph.
 *
 * Cached until shortly before it expires — a token per message would be a round trip per
 * approver, and an approval mail goes to everyone who can take the step.
 *
 * @param {typeof fetch} [fetchImpl] injected by the tests; there is no HTTP client here.
 */
export async function graphToken(fetchImpl = fetch) {
  if (cached && cached.expiresAt - RENEW_SKEW_MS > Date.now()) return cached.token;

  const identity = managedIdentityEndpoint();
  if (!identity) {
    throw new Error(
      'Cannot get a Microsoft Graph token: no managed identity is assigned to this App '
      + 'Service. Assign one and grant it Mail.Send for the sender mailbox.'
    );
  }

  const { endpoint, header } = identity;
  const target = `${endpoint}?api-version=2019-08-01&resource=${encodeURIComponent(GRAPH_RESOURCE)}`;
  const response = await fetchImpl(target, { headers: { 'X-IDENTITY-HEADER': header } });
  if (!response.ok) {
    throw new Error(
      `The managed identity refused a Graph token (${response.status}). ${await safeBody(response)}`
    );
  }

  const body = await response.json();
  // App Service reports expiry as epoch seconds, as a string.
  const expiresOn = Number(body.expires_on);
  cached = {
    token: body.access_token,
    expiresAt: Number.isFinite(expiresOn) ? expiresOn * 1000 : Date.now() + 30 * 60 * 1000,
  };
  return cached.token;
}

/** A failure body, trimmed — these can carry a page of HTML. */
async function safeBody(response) {
  try {
    return (await response.text()).slice(0, 300);
  } catch {
    return '';
  }
}
