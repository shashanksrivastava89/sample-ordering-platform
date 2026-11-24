/**
 * The Graph mail adapter — the seam that turns approval mail into actual mail.
 *
 * Everything here runs against an injected `fetch`. No network, no tenant, no credential: the
 * point is to pin the shape of what would be sent and what happens when it is refused, which
 * is precisely what nobody can check by hand on the day Graph is switched on.
 *
 * No identifier in this file is a real one, and deliberately none of them is GUID-shaped.
 * ADC rejects a source tree carrying identity values, and a test fixture is source.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { GraphMailProvider } from '../server/providers/mail-provider.js';
import { forgetToken, tokenSource } from '../server/providers/graph-token.js';

const SENDER = 'india_samples@example.com';

/** Just enough of the repo for the adapter: it records, then updates what it recorded. */
function fakeStore() {
  const rows = [];
  return {
    rows,
    addMail(message) {
      const record = { id: `mail_${rows.length + 1}`, ...message };
      rows.push(record);
      return { ...record };
    },
    updateMail(id, patch) {
      const row = rows.find((r) => r.id === id);
      if (row) Object.assign(row, patch);
      return row ? { ...row } : null;
    },
  };
}

/** A fetch that answers the token endpoint and then sendMail, recording both calls. */
function fakeFetch({ sendStatus = 202, sendBody = null } = {}) {
  const calls = [];
  const impl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes('/sendMail')) {
      return {
        ok: sendStatus >= 200 && sendStatus < 300,
        status: sendStatus,
        json: async () => sendBody || {},
        text: async () => JSON.stringify(sendBody || {}),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        access_token: 'token-under-test',
        expires_on: String(Math.floor(Date.now() / 1000) + 3600),
      }),
      text: async () => '',
    };
  };
  impl.calls = calls;
  return impl;
}

function message(extra = {}) {
  return {
    to: 'feargal_butala@example.com',
    to_name: 'Feargal Butala',
    subject: 'IN-NVF-2026-0042 · Approval needed · ₹1,20,000 · Samples',
    html: '<p>Please approve.</p>',
    template: 'approval-needed',
    request_id: 'req_1',
    region: 'IN',
    ...extra,
  };
}

/*
  What a configured deployment looks like: a sender mailbox, and the pair App Service injects
  when an identity is assigned. The endpoint is deliberately not a URL — the real one is a
  loopback address, and ADC refuses a source tree containing one.
*/
const ENV = {
  MAIL_FROM: SENDER,
  IDENTITY_ENDPOINT: 'identity-endpoint-under-test',
  IDENTITY_HEADER: 'header-under-test',
};

beforeEach(() => {
  forgetToken();
  for (const [key, value] of Object.entries(ENV)) process.env[key] = value;
});

afterEach(() => {
  for (const key of Object.keys(ENV)) delete process.env[key];
  forgetToken();
});

// ---------------------------------------------------------------------------

describe('where the token comes from', () => {
  test('the assigned platform identity, and nothing else', () => {
    assert.equal(tokenSource().kind, 'managed-identity');
  });

  test('the platform endpoint is asked the way App Service expects, and its expiry read', async () => {
    const calls = [];
    const impl = async (url, options = {}) => {
      calls.push({ url: String(url), options });
      if (String(url).includes('/sendMail')) {
        return { ok: true, status: 202, json: async () => ({}), text: async () => '' };
      }
      return {
        ok: true,
        status: 200,
        // Epoch seconds, as a string — which is how App Service reports it.
        json: async () => ({ access_token: 'msi-token', expires_on: String(Math.floor(Date.now() / 1000) + 3600) }),
        text: async () => '',
      };
    };
    await new GraphMailProvider(fakeStore(), { fetchImpl: impl }).send(message());

    const tokenCall = calls.find((c) => !c.url.includes('/sendMail'));
    assert.ok(tokenCall.url.startsWith('identity-endpoint-under-test?'));
    assert.match(tokenCall.url, /api-version=2019-08-01/);
    assert.equal(tokenCall.options.headers['X-IDENTITY-HEADER'], 'header-under-test');
    assert.equal(
      calls.find((c) => c.url.includes('/sendMail')).options.headers.authorization,
      'Bearer msi-token'
    );
  });

  test('no identity is reported as none, not as a broken one', () => {
    delete process.env.IDENTITY_ENDPOINT;
    const source = tokenSource();
    assert.equal(source.kind, 'none');
    assert.match(source.detail, /no managed identity/);
  });

  test('half the platform pair does not count as an identity', () => {
    delete process.env.IDENTITY_HEADER;
    assert.equal(tokenSource().kind, 'none');
  });

  /*
    The deliberate absence. A client id, a tenant id and a secret would let this app do its
    own token exchange against Entra, which is what tests/adc.test.js forbids and what
    CLAUDE.md forbids above it. If IT cannot put Mail.Send on a managed identity, that is a
    decision to take with them and a rule to change on purpose.
  */
  test('no credential route exists to fall back to', async () => {
    delete process.env.IDENTITY_ENDPOINT;
    delete process.env.IDENTITY_HEADER;
    const { graphToken } = await import('../server/providers/graph-token.js');
    await assert.rejects(() => graphToken(async () => { throw new Error('should not be called'); }),
      /no managed identity is assigned/);
  });
});

describe('readiness, which the health probe reads', () => {
  test('configured means healthy', () => {
    const provider = new GraphMailProvider(fakeStore(), { fetchImpl: fakeFetch() });
    assert.equal(provider.isHealthy(), true);
    assert.equal(provider.describe().state, 'configured');
  });

  test('no sender mailbox is named, not merely unhealthy', () => {
    delete process.env.MAIL_FROM;
    const provider = new GraphMailProvider(fakeStore(), { fetchImpl: fakeFetch() });
    assert.equal(provider.isHealthy(), false);
    assert.deepEqual(provider.describe().missing, ['a sender mailbox (MAIL_FROM)']);
  });

  test('no identity is named too', () => {
    delete process.env.IDENTITY_ENDPOINT;
    const provider = new GraphMailProvider(fakeStore(), { fetchImpl: fakeFetch() });
    assert.deepEqual(provider.describe().missing, ['a way to get a Graph token']);
  });

  test('describe says which identity is sending, so a wrong sender is diagnosable', () => {
    const provider = new GraphMailProvider(fakeStore(), { fetchImpl: fakeFetch() });
    const described = provider.describe();
    assert.equal(described.sender, SENDER);
    assert.match(described.identity, /managed identity/);
  });
});

describe('sending', () => {
  test('the message Graph receives is the message the template produced', async () => {
    const store = fakeStore();
    const fetchImpl = fakeFetch();
    const provider = new GraphMailProvider(store, { fetchImpl });

    const result = await provider.send(message({ cc: 'gogan_boylan@example.com, jorja_dornan@example.com' }));
    assert.equal(result.status, 'SENT');

    const send = fetchImpl.calls.find((c) => c.url.includes('/sendMail'));
    assert.ok(send, 'sendMail was called');
    assert.ok(send.url.includes(encodeURIComponent(SENDER)), 'as the configured mailbox');
    assert.equal(send.options.headers.authorization, 'Bearer token-under-test');

    const body = JSON.parse(send.options.body);
    assert.equal(body.message.subject, message().subject);
    assert.equal(body.message.body.contentType, 'HTML');
    assert.deepEqual(body.message.toRecipients,
      [{ emailAddress: { address: 'feargal_butala@example.com' } }]);
    assert.deepEqual(body.message.ccRecipients, [
      { emailAddress: { address: 'gogan_boylan@example.com' } },
      { emailAddress: { address: 'jorja_dornan@example.com' } },
    ], 'the copy list is one recipient each, not one string');
    assert.equal(body.saveToSentItems, true);
  });

  test('a message with nobody copied carries no empty cc list', async () => {
    const fetchImpl = fakeFetch();
    await new GraphMailProvider(fakeStore(), { fetchImpl }).send(message());
    const body = JSON.parse(fetchImpl.calls.find((c) => c.url.includes('/sendMail')).options.body);
    assert.ok(!('ccRecipients' in body.message));
  });

  test('attachments travel as file attachments, bytes and all', async () => {
    const fetchImpl = fakeFetch();
    await new GraphMailProvider(fakeStore(), { fetchImpl }).send(message({
      attachments: [{
        filename: 'quotation.pdf',
        content_type: 'application/pdf',
        size: 1024,
        content_base64: 'JVBERi0xLjQK',
      }],
    }));
    const body = JSON.parse(fetchImpl.calls.find((c) => c.url.includes('/sendMail')).options.body);
    assert.deepEqual(body.message.attachments, [{
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: 'quotation.pdf',
      contentType: 'application/pdf',
      contentBytes: 'JVBERi0xLjQK',
    }]);
  });

  test('the outbox row says SENT, and carries what was sent', async () => {
    const store = fakeStore();
    await new GraphMailProvider(store, { fetchImpl: fakeFetch() }).send(message({
      attachments: [{ filename: 'a.pdf', content_type: 'application/pdf', size: 9, content_base64: 'x' }],
    }));
    assert.equal(store.rows.length, 1);
    assert.equal(store.rows[0].status, 'SENT');
    assert.ok(store.rows[0].sent_at);
    assert.deepEqual(store.rows[0].attachments,
      [{ filename: 'a.pdf', content_type: 'application/pdf', size: 9 }],
      'metadata only — the bytes stay on the request');
  });

  test('the token is fetched once and reused', async () => {
    const fetchImpl = fakeFetch();
    const provider = new GraphMailProvider(fakeStore(), { fetchImpl });
    await provider.send(message());
    await provider.send(message());
    const tokenCalls = fetchImpl.calls.filter((c) => !c.url.includes('/sendMail'));
    assert.equal(tokenCalls.length, 1, 'a token per message would be a round trip per approver');
  });
});

describe('when it does not work', () => {
  test('Graph refusing is recorded in its own words, and raised', async () => {
    const store = fakeStore();
    const fetchImpl = fakeFetch({
      sendStatus: 403,
      sendBody: { error: { message: 'Access is denied. Check credentials and try again.' } },
    });
    const provider = new GraphMailProvider(store, { fetchImpl });

    await assert.rejects(() => provider.send(message()), /Access is denied/);
    assert.equal(store.rows[0].status, 'FAILED');
    assert.match(store.rows[0].error, /403/);
  });

  test('a message is recorded before it is attempted, so a crash leaves a trace', async () => {
    const store = fakeStore();
    const provider = new GraphMailProvider(store, {
      fetchImpl: async () => { throw new Error('socket hang up'); },
    });
    await assert.rejects(() => provider.send(message()), /socket hang up/);
    assert.equal(store.rows.length, 1, 'the row exists even though nothing was delivered');
    assert.equal(store.rows[0].status, 'FAILED');
  });

  test('an unconfigured adapter refuses rather than accepting mail it cannot deliver', async () => {
    delete process.env.MAIL_FROM;
    const store = fakeStore();
    const provider = new GraphMailProvider(store, { fetchImpl: fakeFetch() });
    await assert.rejects(() => provider.send(message()), /sender mailbox/);
    assert.equal(store.rows.length, 0, 'and does not leave a row claiming it was queued');
  });
});
