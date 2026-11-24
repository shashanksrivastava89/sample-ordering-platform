/**
 * Unit tests for the deterministic core.
 *
 * These cover the rules that decide money and routing — formatting, bands, the state
 * machine, validation and the file readers. If one of these breaks, a request goes to the
 * wrong approver or shows the wrong number, which is the failure mode this product can
 * least afford.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { inr, usd, toNumber, round2, toUsd, businessDaysSince, daysSince, plural, initials } from '../shared/format.js';
import { describeRequest, requestStatus, describeFreshness, MAIL_PALETTE, TONES } from '../shared/status-map.js';
import { t, tn, has } from '../shared/copy.js';
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { selectBand } from '../server/core/policy.js';
import { transition, canTransition, isTerminal, STATUSES, TRANSITIONS } from '../server/core/state-machine.js';
import { STATUS_GROUPS } from '../shared/status-map.js';
import { formatRef } from '../server/core/numbering.js';
import { parseCsv, toCsv, parseCsvRows } from '../server/core/csv.js';
import { hashToken, draftHash } from '../server/core/tokens.js';

describe('format', () => {
  test('INR uses Indian digit grouping', () => {
    assert.equal(inr(450370), '₹4,50,370.00');
    assert.equal(inr(1000), '₹1,000.00');
    assert.equal(inr(12345678), '₹1,23,45,678.00');
  });

  test('USD uses western grouping', () => {
    assert.equal(usd(5233.3), '$5,233.30');
  });

  test('missing values render as an em dash, never as zero', () => {
    // A blank price and a zero price mean different things to an approver.
    assert.equal(inr(null), '₹—');
    assert.equal(inr(undefined), '₹—');
    assert.equal(inr(''), '₹—');
    assert.equal(inr(0), '₹0.00');
  });

  test('toNumber accepts what people actually type', () => {
    assert.equal(toNumber('1,200.50'), 1200.5);
    assert.equal(toNumber(' 12 '), 12);
    assert.equal(toNumber('₹450'), 450);
    assert.equal(toNumber('abc'), null);
    assert.equal(toNumber(''), null);
    assert.equal(toNumber('12abc'), null);
  });

  test('round2 does not drift on repeated addition', () => {
    let total = 0;
    for (let i = 0; i < 10; i += 1) total = round2(total + 0.1);
    assert.equal(total, 1);
    assert.equal(round2(1.005), 1.01);
  });

  test('toUsd converts at the configured rate', () => {
    assert.equal(toUsd(450370, 0.01162), 5233.3);
    assert.equal(toUsd(100, null), null);
  });

  test('business days skip the weekend', () => {
    // Fri 14 Aug 2026 → Mon 17 Aug 2026 is one business day, not three.
    const friday = new Date('2026-08-14T09:00:00Z');
    const monday = new Date('2026-08-17T09:00:00Z').getTime();
    assert.equal(businessDaysSince(friday, monday), 1);
    assert.equal(daysSince(friday, monday), 3);
  });

  test('plural and initials', () => {
    assert.equal(plural(1, 'item'), '1 item');
    assert.equal(plural(4, 'item'), '4 items');
    assert.equal(initials('Feargal Butala'), 'FB');
    assert.equal(initials('Beauden-Ganga Kerlin'), 'BK');
  });
});

describe('status map', () => {
  test('every status carries a glyph, a tone and a label', () => {
    for (const code of STATUSES) {
      const meta = requestStatus(code);
      assert.ok(meta.glyph, `${code} has no glyph`);
      assert.ok(meta.label, `${code} has no label`);
      assert.ok(TONES.includes(meta.tone), `${code} has an unknown tone ${meta.tone}`);
    }
  });

  test('an unknown status degrades instead of throwing', () => {
    const meta = requestStatus('WAT');
    assert.equal(meta.label, 'WAT');
    assert.ok(meta.glyph);
  });

  test('a status this app used to have reads as history, not as a glitch', () => {
    /*
      The 3 Sep rework removed the fulfilment tail; UAT kept five requests in the statuses it
      removed, because a deploy replaces the code and not the rows. They rendered as
      "· CLOSED", which looks like a bug, and on 8 Sep nobody could tell at a glance which
      of the odd-looking rows were odd for a reason.
    */
    for (const code of ['CLOSED', 'CS_PROCESSED', 'CS_REJECTED', 'SUPPLIED', 'READY_TO_CLOSE']) {
      const meta = requestStatus(code);
      assert.notEqual(meta.label, code, `${code} should read as more than its own code`);
      assert.match(meta.label, /before the case rework/);
      assert.equal(meta.retired, true);
      assert.ok(TONES.includes(meta.tone));
    }
  });

  test('and a retired status is not offered as a current one', () => {
    // Naming them is not reviving them: nothing routes into these and STATUSES must not grow.
    for (const code of ['CLOSED', 'CS_PROCESSED', 'CS_REJECTED']) {
      assert.ok(!STATUSES.includes(code), `${code} must stay out of the live status list`);
    }
  });

  test('contextual labels name the person and the wait', () => {
    const described = describeRequest({ status: 'IN_APPROVAL' }, { waitingOn: 'Feargal Butala', waitingDays: 2 });
    assert.equal(described.label, 'Waiting on Feargal Butala · 2d');
    assert.equal(described.glyph, '◐');
  });

  test('rejection carries the reason', () => {
    const described = describeRequest({ status: 'REJECTED' }, { rejectReason: 'Below NDP' });
    assert.equal(described.label, 'Rejected — Below NDP');
  });

  test('mail palette covers every tone, since email cannot use CSS variables', () => {
    for (const tone of TONES) {
      assert.ok(MAIL_PALETTE[tone]?.fg, `no mail colour for tone ${tone}`);
      assert.ok(MAIL_PALETTE[tone]?.bg);
    }
  });

  test('freshness flips to overdue past the threshold', () => {
    const old = new Date(Date.now() - 30 * 86400000).toISOString();
    const fresh = new Date(Date.now() - 2 * 86400000).toISOString();
    assert.equal(describeFreshness(old, 14).glyph, '⚠');
    assert.equal(describeFreshness(fresh, 14).tone, 'ok');
    assert.equal(describeFreshness(null).label, 'No sync yet');
  });
});

describe('copy', () => {
  test('interpolates variables', () => {
    assert.equal(
      t('approval.approveConsequence', { next: 'Feargal Butala' }),
      'Approving sends this to Feargal Butala.'
    );
  });

  test('a missing key reads as words, never as an identifier', () => {
    /*
      It used to return the key, on the reasoning that loud beats blank. Loud beats blank; a
      raw identifier on a business user's screen is neither. On 8 Sep a requester on UAT was
      shown a field labelled FIELDS.REMARKS with the placeholder "fields.remarksHint",
      because the form template is data and still described a field the code had deleted
      along with its copy.

      Loudness moved to the test below, which fails the build on any key the source asks for
      and copy.js does not define — the case that is catchable before anybody sees it.
    */
    assert.equal(t('nope.not.here'), 'Here');
    assert.equal(t('fields.remarks'), 'Remarks');
    assert.equal(has('fields.remarks'), false, 'and the precise question still has an answer');
    assert.equal(has('fields.caseNumber'), true);
  });

  test('nothing t() returns ever looks like a key', () => {
    for (const key of ['fields.remarks', 'fields.remarksHint', 'fields.iccrNumber', 'a.b.c']) {
      assert.ok(!/^[a-z]+\.[a-zA-Z]/.test(t(key)), `${key} rendered as an identifier`);
    }
  });

  test('seam copy exists for every honest state the UI has to show', () => {
    for (const key of ['seam.aiOff', 'seam.mailDev', 'seam.sapOff', 'seam.dbMemory', 'seam.syncManual']) {
      assert.ok(has(key), `${key} is missing from copy.js`);
    }
  });

  test('every key the code asks for actually exists', () => {
    /*
      A missing key is loud by design — `t()` returns the key itself — but only if somebody is
      looking at that screen. Two were sitting in the tree: the attachment limit messages asked
      for `request.attachmentTooMany` while the copy lives under `validation.`, so anybody who
      attached one file too many was shown the string "request.attachmentTooMany". Nothing
      failed; it just read as gibberish, on a path that only fires when somebody makes a
      mistake — which is the worst moment to hand them a raw identifier.

      Scanned rather than listed, because the point is to catch the next one.
    */
    const files = execSync('git ls-files "public/js/**/*.js" "server/**/*.js" "shared/*.js"',
      { encoding: 'utf8' }).split('\n').filter(Boolean);

    const missing = new Set();
    for (const file of files) {
      // copy.js documents its own API in a header comment, so its examples are not calls.
      if (file.endsWith('shared/copy.js')) continue;
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/\bt\(\s*'([a-zA-Z0-9_]+\.[a-zA-Z0-9_]+)'/g)) {
        if (!has(m[1])) missing.add(`${m[1]} in ${file}`);
      }
      for (const m of src.matchAll(/\btn\(\s*'([a-zA-Z0-9_]+\.[a-zA-Z0-9_]+)'/g)) {
        if (!has(`${m[1]}_one`) && !has(m[1])) missing.add(`${m[1]} (plural) in ${file}`);
      }
    }

    assert.deepEqual([...missing], [], 'these copy keys are referenced but not defined');
  });
});

describe('approval bands', () => {
  const bands = [
    { band: 'UP_TO_25K_USD', max_usd: 25000, levels: ['L1_sales_manager', 'L2_divisional_head'] },
    { band: '25K_TO_100K_USD', min_usd: 25000, max_usd: 100000, levels: ['L1_sales_manager', 'L2_divisional_head', 'L3_director', 'L3_fin_partner_A2'] },
    { band: 'ABOVE_100K_USD', min_usd: 100000, levels: ['OPEN_QUESTION - confirm with business'] },
  ];

  test('picks the band by value', () => {
    assert.equal(selectBand(bands, 0).band, 'UP_TO_25K_USD');
    assert.equal(selectBand(bands, 5233).band, 'UP_TO_25K_USD');
    assert.equal(selectBand(bands, 25000).band, 'UP_TO_25K_USD');
    assert.equal(selectBand(bands, 25000.01).band, '25K_TO_100K_USD');
    assert.equal(selectBand(bands, 64824).band, '25K_TO_100K_USD');
    assert.equal(selectBand(bands, 100000).band, '25K_TO_100K_USD');
    assert.equal(selectBand(bands, 100001).band, 'ABOVE_100K_USD');
  });

  test('the open >$100k band is still returned, so the UI can explain the gap', () => {
    const band = selectBand(bands, 500000);
    assert.ok(band.levels[0].includes('OPEN_QUESTION'));
  });
});

describe('state machine', () => {
  test('the happy path is legal end to end', () => {
    const path = [
      ['DRAFT', 'SUBMITTED'], ['SUBMITTED', 'IN_APPROVAL'], ['IN_APPROVAL', 'APPROVED'],
      ['APPROVED', 'CS_ACCEPTED'],
    ];
    for (const [from, to] of path) {
      assert.ok(canTransition(from, to), `${from} → ${to} should be allowed`);
    }
  });

  test('a request sent back goes round again rather than starting over', () => {
    for (const [from, to] of [
      ['IN_REVIEW', 'RETURNED'], ['IN_APPROVAL', 'RETURNED'], ['APPROVED', 'RETURNED'],
      ['RETURNED', 'SUBMITTED'],
    ]) {
      assert.ok(canTransition(from, to), `${from} → ${to} should be allowed`);
    }
  });

  test('illegal jumps are refused', () => {
    assert.equal(canTransition('DRAFT', 'APPROVED'), false);
    assert.equal(canTransition('CS_ACCEPTED', 'DRAFT'), false);
    assert.equal(canTransition('REJECTED', 'APPROVED'), false);
    assert.equal(canTransition('APPROVED', 'IN_APPROVAL'), false);
  });

  test('terminal states are terminal', () => {
    assert.ok(isTerminal('CS_ACCEPTED'));
    assert.ok(isTerminal('REJECTED'));
    assert.ok(isTerminal('RECALLED'));
    assert.equal(isTerminal('DRAFT'), false);
  });

  test('the machine and the status map describe the same set of statuses', () => {
    // Two lists that have to agree and used to be typed out separately. STATUSES is now
    // derived from REQUEST_STATUS, so this asserts the graph covers every one of them.
    assert.deepEqual(Object.keys(TRANSITIONS).sort(), [...STATUSES].sort());
  });

  test('TERMINAL is exactly the statuses with no way out', () => {
    const noExit = STATUSES.filter((code) => isTerminal(code)).sort();
    assert.deepEqual(noExit, [...STATUS_GROUPS.TERMINAL].sort());
  });

  test('a refused transition explains what is possible instead', () => {
    assert.throws(
      () => transition('DRAFT', 'APPROVED', { roles: ['PLATFORM_ADMIN'] }),
      (err) => err.status === 409 && /submitted/.test(err.message)
    );
  });

  test('roles gate the transition', () => {
    assert.throws(
      () => transition('APPROVED', 'CS_ACCEPTED', { roles: ['REQUESTER'] }),
      (err) => err.status === 403
    );
    assert.doesNotThrow(() => transition('APPROVED', 'CS_ACCEPTED', { roles: ['CSR'] }));
  });

  test('the reviewer may send back but not reject; an override may reject', () => {
    // The reviewer's pass is about whether the form is right. Rejecting is a decision about
    // whether the company should give this away, and that belongs to the approvers.
    assert.doesNotThrow(() => transition('IN_REVIEW', 'RETURNED', { roles: ['SALES_ADMIN'] }));
    assert.throws(
      () => transition('IN_REVIEW', 'REJECTED', { roles: ['SALES_ADMIN'] }),
      (err) => err.status === 403
    );
    assert.doesNotThrow(() => transition('IN_REVIEW', 'REJECTED', { roles: ['SUPER_APPROVER'] }));
  });

  test('a super approver can decide a step in place of whoever holds it', () => {
    // The role could reassign a step and force a whole request through, but not perform the
    // smaller act in between: decideStep let them past and the machine then refused them.
    assert.doesNotThrow(() => transition('IN_APPROVAL', 'REJECTED', { roles: ['SUPER_APPROVER'] }));
    assert.doesNotThrow(() => transition('IN_APPROVAL', 'RETURNED', { roles: ['SUPER_APPROVER'] }));
  });

  test('system-only transitions cannot be driven by a user', () => {
    assert.throws(
      () => transition('SUBMITTED', 'IN_APPROVAL', { roles: ['PLATFORM_ADMIN'] }),
      (err) => err.status === 403
    );
    assert.doesNotThrow(() => transition('SUBMITTED', 'IN_APPROVAL', { system: true }));
  });
});

describe('numbering', () => {
  test('formats the reference pattern with zero padding', () => {
    assert.equal(
      formatRef('{region}-{type}-{year}-{seq:4}', { region: 'IN', type: 'NVF', year: 2026, seq: 1 }),
      'IN-NVF-2026-0001'
    );
    assert.equal(
      formatRef('{region}-{type}-{year}-{seq:4}', { region: 'IN', type: 'NVF', year: 2026, seq: 1234 }),
      'IN-NVF-2026-1234'
    );
  });

  test('leaves unknown placeholders alone rather than rendering "undefined"', () => {
    assert.equal(formatRef('{region}-{nope}', { region: 'IN' }), 'IN-{nope}');
  });
});

describe('csv', () => {
  test('handles quotes, embedded commas and CRLF', () => {
    const text = 'code,name,city\r\n1,"ACME, Inc.",Pune\r\n2,"He said ""hi""",Delhi\r\n';
    const { headers, rows } = parseCsv(text);
    assert.deepEqual(headers, ['code', 'name', 'city']);
    assert.equal(rows[0].name, 'ACME, Inc.');
    assert.equal(rows[1].name, 'He said "hi"');
    assert.equal(rows.length, 2);
  });

  test('strips the BOM Excel writes', () => {
    const { headers } = parseCsv('﻿code,name\n1,x\n');
    assert.equal(headers[0], 'code');
  });

  test('handles newlines inside quoted fields', () => {
    const rows = parseCsvRows('a,b\n1,"line1\nline2"\n');
    assert.equal(rows[1][1], 'line1\nline2');
  });

  test('round-trips through toCsv', () => {
    const rows = [{ a: 'x,y', b: 'he said "hi"' }];
    const { rows: parsed } = parseCsv(toCsv(rows));
    assert.equal(parsed[0].a, 'x,y');
    assert.equal(parsed[0].b, 'he said "hi"');
  });
});

describe('action tokens', () => {
  test('hashing is stable and the raw token is not recoverable', () => {
    const hash = hashToken('abc');
    assert.equal(hash, hashToken('abc'));
    assert.notEqual(hash, 'abc');
    assert.equal(hash.length, 64);
  });

  test('the content hash changes when anything an approver reads changes', () => {
    const base = {
      purpose: 'Samples',
      header: { city: 'Pune' },
      lines: [{ product_code: 'A', description: 'x', qty: 1, unit_price_inr: 100 }],
      totals: { inr: 100 },
      steps: [{ seq: 1, assignee_email: 'a@b.c' }],
      attachments: [],
    };
    const original = draftHash(base);

    assert.equal(draftHash({ ...base, updated_at: 'later' }), original,
      'a timestamp change must not invalidate a live approval link');

    assert.notEqual(draftHash({ ...base, lines: [{ ...base.lines[0], qty: 2 }] }), original);
    assert.notEqual(draftHash({ ...base, header: { city: 'Delhi' } }), original);
    assert.notEqual(draftHash({ ...base, steps: [{ seq: 1, assignee_email: 'other@b.c' }] }), original);
  });
});
