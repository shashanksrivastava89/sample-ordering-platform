/**
 * MailProvider port.
 *
 * Two adapters, chosen by MAIL_PROVIDER.
 *
 * DevOutbox renders and stores every message and delivers none of it, readable at
 * /dev/outbox with the real action links in it. That is what let the whole approval chain
 * be demonstrated and QA'd before any mail infrastructure existed, and it stays the
 * default: an environment that has not been told to send should not send.
 *
 * Graph sends for real, as one shared mailbox. Selecting it is a configuration change and
 * not a deployment — which is the point of the seam — but it is not a free one: it needs
 * the mailbox, the permission and the consent behind it, and it says plainly which of
 * those it is missing rather than accepting mail it cannot deliver.
 */

import {
  MAIL_PROVIDER, CS_MAILBOX, MAIL_FROM, GRAPH_RESOURCE, MAIL_SAVE_TO_SENT, senderAddress,
} from '../core/env.js';
import { graphToken, tokenSource } from './graph-token.js';

class MailProviderBase {
  constructor(name) { this.name = name; }
  /** @returns {Promise<{status: string, id?: string}>} */
  async send() { throw new Error('MailProvider.send not implemented'); }
  isHealthy() { return true; }
  describe() { return { name: this.name, healthy: this.isHealthy() }; }
}

/**
 * Everything the app would send lands in the store with status DEV_OUTBOX and is
 * readable in the app. Nothing leaves the process.
 */
/**
 * Attachment metadata for the mail record.
 *
 * The bytes stay on the request — one copy, fetched from there when a message is actually
 * delivered. Copying them into every mail record would multiply the same file by the number
 * of approvers, and the outbox exists to show what was sent, not to be a second file store.
 */
function attachmentMeta(attachments = []) {
  return attachments.map((a) => ({
    filename: a.filename,
    content_type: a.content_type,
    size: a.size,
  }));
}

export class DevOutboxMailProvider extends MailProviderBase {
  constructor(store) {
    super('dev-outbox');
    this.store = store;
  }

  async send(message) {
    const record = this.store.addMail({
      request_id: message.request_id || null,
      region: message.region || null,
      to_address: message.to,
      to_name: message.to_name || null,
      cc: message.cc || null,
      subject: message.subject,
      template: message.template,
      data: message.data || null,
      html: message.html,
      text: message.text || null,
      status: 'DEV_OUTBOX',
      action_url: message.action_url || null,
      attachments: attachmentMeta(message.attachments),
    });
    return { status: 'DEV_OUTBOX', id: record.id };
  }

  describe() {
    return {
      name: this.name,
      healthy: true,
      seam: 'mail',
      state: 'stub',
      copyKey: 'seam.mailDev',
      viewer: '/dev/outbox',
      // Reported even though nothing is delivered here, so the gap is visible before the
      // day it matters rather than on it.
      sender: MAIL_FROM || null,
      sender_note: MAIL_FROM ? null : 'No common sender mailbox is configured yet.',
    };
  }
}

/**
 * Microsoft Graph sendMail.
 *
 * Sends as one shared mailbox with an application token — see graph-token.js for why it is
 * the application and not the signed-in user. Everything the templates already produce maps
 * straight onto a Graph message: the HTML body, the cc list the hand-off and the closing
 * note need, and the attachments an approver is expected to read before deciding.
 *
 * Two things it will not do.
 *
 * It will not send without a configured sender. Mail from whatever identity the app happens
 * to hold is how an approval request gets ignored, or trusted when it should not be.
 *
 * It will not report itself healthy when it cannot send. This adapter used to answer `false`
 * unconditionally, which was honest while it could not send at all and becomes a trap the
 * moment it can: /health counts mail as critical, so a hardcoded `false` would have taken
 * the instance out of rotation the day somebody selected it. Now it answers whether it is
 * configured — which is the question, because a selected-but-broken mail seam does stop
 * approvals moving and should show up on the probe.
 *
 * Every message is recorded before it is attempted and updated with what happened, so a
 * process that dies mid-send leaves a QUEUED row rather than no row at all. The outbox shows
 * both, and the failure text is the provider's own words rather than a summary of them.
 */
export class GraphMailProvider extends MailProviderBase {
  constructor(store, { fetchImpl } = {}) {
    super('graph');
    this.store = store;
    // Injected by the tests. There is no HTTP client in this project and no reason for one.
    this.fetchImpl = fetchImpl || ((...args) => fetch(...args));
  }

  /**
   * Everything that has to be true before a message can go out.
   * @returns {{ready: boolean, missing: string[], source: {kind: string, detail: string}}}
   */
  readiness() {
    const source = tokenSource();
    const missing = [];
    if (!senderAddress()) missing.push('a sender mailbox (MAIL_FROM)');
    if (source.kind === 'none') missing.push('a way to get a Graph token');
    return { ready: missing.length === 0, missing, source };
  }

  isHealthy() { return this.readiness().ready; }

  async send(message) {
    const { ready, missing } = this.readiness();
    if (!ready) {
      throw new Error(
        `Graph mail is selected but cannot send: ${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} missing. `
        + 'Set the mail provider back to "dev" until it is configured, rather than losing '
        + 'approval mail silently.'
      );
    }

    const record = this.store.addMail({
      request_id: message.request_id || null,
      region: message.region || null,
      to_address: message.to,
      to_name: message.to_name || null,
      // Carried rather than dropped: the hand-off and the closing note are addressed to more
      // than one person, and a copy list lost here would be a silent half-delivery.
      cc: message.cc || null,
      subject: message.subject,
      template: message.template,
      data: message.data || null,
      html: message.html,
      text: message.text || null,
      status: 'QUEUED',
      action_url: message.action_url || null,
      attachments: attachmentMeta(message.attachments),
    });

    try {
      const token = await graphToken(this.fetchImpl);
      const endpoint = `${GRAPH_RESOURCE}/v1.0/users/${encodeURIComponent(senderAddress())}/sendMail`;
      const response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          message: graphMessage(message),
          saveToSentItems: MAIL_SAVE_TO_SENT,
        }),
      });

      // sendMail answers 202 with no body when it has accepted the message.
      if (!response.ok) {
        throw new Error(`Graph refused the message (${response.status}). ${await errorText(response)}`);
      }

      this.store.updateMail(record.id, { status: 'SENT', sent_at: new Date().toISOString() });
      return { status: 'SENT', id: record.id };
    } catch (err) {
      this.store.updateMail(record.id, { status: 'FAILED', error: err.message });
      throw err;
    }
  }

  describe() {
    const { ready, missing, source } = this.readiness();
    return {
      name: this.name,
      healthy: ready,
      seam: 'mail',
      state: ready ? 'configured' : 'not-connected',
      sender: senderAddress() || null,
      sender_note: senderAddress() ? null : 'No common sender mailbox is configured yet.',
      // Named, because "no mail is arriving" and "mail is arriving from the wrong address"
      // are fixed by different people.
      identity: source.detail,
      missing,
    };
  }
}

/**
 * The app's message, as Graph wants it.
 *
 * `cc` arrives as the comma-separated string the mail record stores, because that is what
 * the outbox displays; it becomes one recipient object each here.
 */
function graphMessage(message) {
  const recipient = (address) => ({ emailAddress: { address: String(address).trim() } });
  const cc = String(message.cc || '').split(',').map((a) => a.trim()).filter(Boolean);

  return {
    subject: message.subject,
    body: { contentType: 'HTML', content: message.html },
    toRecipients: [recipient(message.to)],
    ...(cc.length ? { ccRecipients: cc.map(recipient) } : {}),
    ...(message.attachments?.length ? {
      attachments: message.attachments.map((file) => ({
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: file.filename,
        contentType: file.content_type || 'application/octet-stream',
        contentBytes: file.content_base64,
      })),
    } : {}),
  };
}

/** Graph's own error text, trimmed to something that fits in an outbox row. */
async function errorText(response) {
  try {
    const body = await response.json();
    return body?.error?.message || JSON.stringify(body).slice(0, 300);
  } catch {
    return '';
  }
}

export function createMailProvider(store, options = {}) {
  if (MAIL_PROVIDER === 'graph') return new GraphMailProvider(store, options);
  return new DevOutboxMailProvider(store);
}

/**
 * Where fully-approved requests are handed off when the approval matrix names nobody.
 *
 * The matrix is the first answer now — its customer-service columns carry a shared mailbox
 * for LSG and named people by zone for CDG — so this is the fallback, not the route.
 */
export function csMailbox() {
  return CS_MAILBOX || null;
}

/** The one address approval mail is sent from. Null until IT names it. */
export function senderMailbox() {
  return MAIL_FROM || null;
}
