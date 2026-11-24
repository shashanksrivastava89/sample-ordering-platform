/**
 * format.js — every number, currency and date in the product formats here.
 *
 * Isomorphic: imported by the browser SPA and by the server-side mail renderer, so an
 * amount reads identically in the app, in the email and on the printed review card.
 */

const INR_LOCALE = 'en-IN';
const USD_LOCALE = 'en-US';

/**
 * Which value decides how far up the approval chain a request goes.
 *
 * One setting for the region, in seed/regions.json and editable in Admin. Jorja asked for
 * standard cost to be considered (20 Aug): a free sample earns nothing, so what it costs
 * Acme may be the better number to decide who signs it off. He then asked for it to be
 * "uniformity for all type of NVF requests" (25 Aug) — and it has to be, because the basis
 * moves the value band and the band moves the approvers, which only the approval matrix is
 * allowed to do. Finance has not answered yet, so India routes on LIST_PRICE.
 */
export const APPROVAL_BASIS = {
  LIST_PRICE: 'LIST_PRICE',
  STANDARD_COST: 'STANDARD_COST',
};

/** Human wording for the basis, used wherever a chain explains itself. */
export function basisLabel(basis) {
  return basis === APPROVAL_BASIS.STANDARD_COST ? 'standard cost' : 'list price';
}

/** Round to 2dp without float drift ruining totals. */
export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/** Parse loosely-typed user input ("1,200.50", " 12 ") into a number, or null. */
export function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const cleaned = String(value).replace(/[,\s₹$]/g, '');
  if (cleaned === '' || !/^-?\d*\.?\d*$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/** ₹12,34,567.00 — Indian digit grouping. */
export function inr(amount, { symbol = true, decimals = 2 } = {}) {
  const n = toNumber(amount);
  if (n === null) return symbol ? '₹—' : '—';
  const body = new Intl.NumberFormat(INR_LOCALE, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(n);
  return symbol ? `₹${body}` : body;
}

/** $14,349.00 */
export function usd(amount, { symbol = true, decimals = 2 } = {}) {
  const n = toNumber(amount);
  if (n === null) return symbol ? '$—' : '—';
  const body = new Intl.NumberFormat(USD_LOCALE, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(n);
  return symbol ? `$${body}` : body;
}

/** Plain grouped integer/decimal, for quantities. */
export function qty(value) {
  const n = toNumber(value);
  if (n === null) return '—';
  return new Intl.NumberFormat(INR_LOCALE, { maximumFractionDigits: 3 }).format(n);
}

/**
 * The sticky-total pairing used everywhere: INR is authoritative, USD is an aid for
 * the approval band. The ≈ is deliberate — never imply the USD figure is transacted.
 */
export function inrWithUsd(amountInr, fxRate) {
  const n = toNumber(amountInr);
  if (n === null) return { inr: '₹—', usd: '≈ $—', combined: '₹— · ≈ $—' };
  const rate = toNumber(fxRate);
  const converted = rate === null ? null : round2(n * rate);
  const usdText = converted === null ? '≈ $—' : `≈ ${usd(converted)}`;
  return { inr: inr(n), usd: usdText, converted, combined: `${inr(n)} · ${usdText}` };
}

export function toUsd(amountInr, fxRate) {
  const n = toNumber(amountInr);
  const rate = toNumber(fxRate);
  if (n === null || rate === null) return null;
  return round2(n * rate);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function asDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/*
  Whose clock a date is read on.

  In the browser, the viewer's own. Nothing there sets this, and a time on screen means what
  the person looking at it expects it to mean.

  On the server it is set once at boot, to the region's zone. The server runs on UTC, and
  everything it renders — the mail, the email decision pages, the outbox — is read by somebody
  in the region. On 23 Sep the decision page said a request was submitted at 09:50 while the
  app beside it said 15:20: the same instant, told two ways, in front of the people deciding
  whether to sign the app off.
*/
let displayTimeZone = null;
const zoneFormats = new Map();

/** Set the zone server-rendered dates are shown in. Ignored if the zone is not a real one. */
export function setDisplayTimeZone(timeZone) {
  if (!timeZone) { displayTimeZone = null; return; }
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone });
    displayTimeZone = timeZone;
  } catch {
    displayTimeZone = null;
  }
}

/** Year, month, day, hour and minute of an instant, on the display clock. */
function wallClock(d) {
  if (!displayTimeZone) {
    return {
      year: d.getFullYear(), month: d.getMonth(), day: d.getDate(),
      hour: d.getHours(), minute: d.getMinutes(),
    };
  }
  let format = zoneFormats.get(displayTimeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB', {
      timeZone: displayTimeZone,
      year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    });
    zoneFormats.set(displayTimeZone, format);
  }
  const parts = {};
  for (const { type, value } of format.formatToParts(d)) parts[type] = value;
  return {
    year: Number(parts.year),
    month: Number(parts.month) - 1,
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
  };
}

/** 25 Jul 2026 */
export function date(value) {
  const d = asDate(value);
  if (!d) return '—';
  const w = wallClock(d);
  return `${w.day} ${MONTHS[w.month]} ${w.year}`;
}

/** 25 Jul 2026, 14:05 */
export function dateTime(value) {
  const d = asDate(value);
  if (!d) return '—';
  const w = wallClock(d);
  const hh = String(w.hour).padStart(2, '0');
  const mm = String(w.minute).padStart(2, '0');
  return `${w.day} ${MONTHS[w.month]} ${w.year}, ${hh}:${mm}`;
}

/** 25 Jul — short form for dense grids and chips. */
export function dateShort(value) {
  const d = asDate(value);
  if (!d) return '—';
  const w = wallClock(d);
  return `${w.day} ${MONTHS[w.month]}`;
}

/** yyyy-mm-dd, for <input type="date"> round-trips. */
export function dateInput(value) {
  const d = asDate(value);
  if (!d) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** "2d ago", "just now" — for timelines and waiting-time labels. */
export function relative(value, now = Date.now()) {
  const d = asDate(value);
  if (!d) return '—';
  const secs = Math.floor((now - d.getTime()) / 1000);
  if (secs < 60) return 'just now';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return date(d);
}

/** Whole days elapsed — drives "Waiting on {name} · {n}d". */
export function daysSince(value, now = Date.now()) {
  const d = asDate(value);
  if (!d) return null;
  return Math.max(0, Math.floor((now - d.getTime()) / 86400000));
}

/**
 * Business days between two instants (Sat/Sun excluded). Used by the reminder SLA so a
 * Friday submission does not get nagged on Sunday.
 */
export function businessDaysSince(value, now = Date.now()) {
  const start = asDate(value);
  if (!start) return null;
  const end = new Date(now);
  let count = 0;
  const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const last = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  while (cursor < last) {
    cursor.setDate(cursor.getDate() + 1);
    const day = cursor.getDay();
    if (day !== 0 && day !== 6) count += 1;
  }
  return count;
}

/** Truncate for dense cells, preserving whole words where cheap. */
export function truncate(text, max = 48) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1).trimEnd()}…`;
}

/** Bytes → "1.4 MB", for attachments. */
export function fileSize(bytes) {
  const n = toNumber(bytes);
  if (n === null) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${round2(n / 1024)} KB`;
  return `${round2(n / (1024 * 1024))} MB`;
}

/** Initials for avatar chips — "Feargal Butala" → "NS". */
export function initials(name) {
  const parts = String(name || '').trim().split(/[\s.-]+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** "1 line" / "4 lines" — pluralisation without a full i18n runtime. */
export function plural(count, one, many) {
  const n = toNumber(count) ?? 0;
  return `${qty(n)} ${n === 1 ? one : many || `${one}s`}`;
}

/**
 * Is this the answer "there isn't one"?
 *
 * Accepted in the case number and the original invoice number, and it waives the invoice
 * date. The point of a required field that takes N/A is that it makes somebody consider the
 * question at the moment they know the answer; the point of accepting several spellings is
 * that nobody should be refused for typing "n/a" instead of "NA".
 */
export function isNotApplicable(value) {
  return /^n\.?\/?a\.?$/i.test(String(value ?? '').trim());
}
