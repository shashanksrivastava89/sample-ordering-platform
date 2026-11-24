/**
 * Environment reading, in one place.
 *
 * Nothing here may ever hold an identity value. Endpoints and deployment names arrive as
 * environment variables set by the platform; client IDs, tenant IDs and GUIDs belong to
 * Easy Auth and never touch this app.
 */

export const NODE_ENV = process.env.NODE_ENV || 'development';
export const DEV_MODE = NODE_ENV !== 'production';

/** Persistence seam. Absent → MemoryRepo. Present → PostgresRepo (see server/repos). */
export const DATABASE_URL = process.env.DATABASE_URL || '';

/** Mail seam. 'dev' → DevOutbox. 'graph' → Microsoft Graph adapter (needs consent). */
export const MAIL_PROVIDER = process.env.MAIL_PROVIDER || 'dev';

/**
 * The mailbox approval mail is sent *from*.
 *
 * Jorja, 20 Aug: "For Sender: Common sender mailbox to be configured." One shared address
 * rather than the requester's own, so a reply goes somewhere staffed and so the mail is not
 * filtered as spoofing when Graph starts sending it for real.
 *
 * Empty until IT names it. The Graph adapter refuses to send without it rather than falling
 * back to whatever identity the app happens to hold — mail that arrives from an unexpected
 * sender is how an approval request gets ignored, or worse, trusted when it should not be.
 */
export const MAIL_FROM = process.env.MAIL_FROM || '';

/**
 * Where fully-approved requests are handed off, when the approval matrix does not say.
 *
 * The August sheet names customer service per row — India_Orderservice@example.com for LSG,
 * a named person by zone for CDG — so this is now the fallback rather than the answer.
 */
export const CS_MAILBOX = process.env.CS_MAILBOX || '';

/**
 * Which Graph the mail adapter talks to.
 *
 * A service endpoint, not an identity — overridable only so that a sovereign cloud is a
 * setting rather than a fork.
 */
export const GRAPH_RESOURCE = process.env.GRAPH_RESOURCE || 'https://graph.microsoft.com';

/**
 * The platform identity a Graph token is asked for with, read at the moment of asking.
 *
 * A function rather than a constant, like `publicBaseUrl()` below and for the same reason:
 * App Service injects this pair into a running process, and reading it at import would
 * freeze whatever happened to be set at boot.
 *
 * There is no credential-based alternative here on purpose — see graph-token.js.
 */
export function managedIdentityEndpoint() {
  const endpoint = process.env.IDENTITY_ENDPOINT;
  const header = process.env.IDENTITY_HEADER;
  return endpoint && header ? { endpoint, header } : null;
}

/** The mailbox to send as, read late for the same reason. */
export function senderAddress() {
  return process.env.MAIL_FROM || '';
}

/**
 * Does a Graph message get filed in the shared mailbox's Sent Items?
 *
 * On by default. The desk that owns the sender address should be able to see what went out
 * under its name, and "did the approver ever get it" is answered by looking rather than by
 * asking us to read a log.
 */
export const MAIL_SAVE_TO_SENT = process.env.MAIL_SAVE_TO_SENT !== 'false';

/**
 * Assistant seam. Ships OFF. Both the flag and an endpoint must be present before the
 * assistant can be enabled — a flag alone must never produce a half-working panel.
 */
export const ASSISTANT_ENABLED = process.env.ASSISTANT_ENABLED === 'true';
export const MODEL_ENDPOINT = process.env.MODEL_ENDPOINT || '';
export const MODEL_DEPLOYMENT = process.env.MODEL_DEPLOYMENT || '';

/** SAP seam. Read-side only in v1, and not exposed until a contract test passes. */
export const SAP_ENABLED = process.env.SAP_ENABLED === 'true';

/** Reminder SLA, in business days, before an approver is nudged. */
export const REMINDER_SLA_DAYS = Number(process.env.REMINDER_SLA_DAYS || 3);

/** How often the in-process schedulers wake up. Short in dev so demos are watchable. */
export const SCHEDULER_INTERVAL_MS = Number(
  process.env.SCHEDULER_INTERVAL_MS || (DEV_MODE ? 60_000 : 15 * 60_000)
);

/** Email action tokens expire on use, or after this many days. */
export const ACTION_TOKEN_TTL_DAYS = Number(process.env.ACTION_TOKEN_TTL_DAYS || 14);

/*
  Attachment limits.

  Hritik settled the size on 8 Sep: a tender copy runs to 20 or 30 MB and has to be
  enclosed against a pre-sales demo, and Nikita added that his team photograph damaged
  machines. Fifty megabytes was the number agreed in the room. The file count was not, and
  ten is chosen to cover the several forwarded emails Hritik described.

  Bytes this size cannot live inside the request document — see `readAttachmentBytes` in
  repos/memory-repo.js — and cannot be carried by mail either; see MAX_MAIL_ATTACHMENT_BYTES.
*/
export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_REQUEST = 10;

/*
  What one message can carry, which is much less than what one request can hold.

  Gogan asked for the files to reach every approver — "then only they will be able to review
  it" — and that holds for the ordinary case. It cannot hold for all of it: Graph's inline
  fileAttachment collection tops out at 3 MB per message, and anything larger needs an upload
  session that is not built (checkpoint H9). So a message carries what fits and names the rest
  with a link, which is honest, rather than being assembled and bouncing, which is not.
*/
export const MAX_MAIL_ATTACHMENT_BYTES = 3 * 1024 * 1024;

/** Uploads for the sync pipeline. Larger, because the real product list is 35,828 rows. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** Master data older than this shows the "sync overdue" badge. */
export const STALE_AFTER_DAYS = Number(process.env.STALE_AFTER_DAYS || 14);

/** Default region until the platform is multi-region. */
export const DEFAULT_REGION = process.env.DEFAULT_REGION || 'IN';

export const DEV_IMPERSONATION_COOKIE = 'nvf_viewing_as';

/**
 * Why a `?devUser=` link was not honoured, handed to the page to say out loud.
 *
 * Its own cookie rather than the identity one, because the two answer different
 * questions and a refusal must not look like a session. Read once and cleared.
 */
export const DEV_REFUSAL_COOKIE = 'nvf_viewing_as_denied';

/**
 * The public base URL used inside emails. App Service provides the hostname at runtime;
 * locally links stay relative so nothing hardcodes a development address.
 */
export function publicBaseUrl() {
  const host = process.env.WEBSITE_HOSTNAME;
  return host ? `https://${host}` : '';
}
