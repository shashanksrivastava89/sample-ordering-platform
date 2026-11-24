/**
 * Checking a request against the invoice it refers to.
 *
 * Two checks, from the two reasons Nikita Butala gave on 25 Aug for sending an approved
 * request back, and they are not equally strong. That asymmetry is the whole design, so it is
 * worth stating plainly:
 *
 * **The product check is exact.** A request names product codes; the invoice prints material
 * numbers. Same identifiers, string equality, no judgement. When it says a product is not on
 * the invoice, it is right.
 *
 * **The party check is not, yet.** A request identifies its customers by SAP code; the sample
 * invoice identifies them by name and address, with no account number printed anywhere. So
 * comparing them means comparing "ACME LIFE SCIENCES PTY LTD" against whatever the customer
 * master calls that account — which works often enough to be worth doing and not often enough
 * to be trusted. It therefore says which of the two comparisons it managed, and the screen
 * repeats that, so nobody reads a name guess as a verified match.
 *
 * If the India invoice does print a customer code, this becomes exact and the caveat goes.
 * That is a question for Nikita, not a code change: `matchParty` already prefers a code.
 *
 * ## Both are warnings
 *
 * Never blocking. Nikita put the legitimate-mismatch rate at about 5% — BSP Diagnostic was
 * discontinued while its stock still ships to other customers, and those NVFs are raised with
 * a deliberate mismatch and a separate approval. A rule that refuses the correct answer one
 * time in twenty is a rule people learn to work around, and then it protects nothing.
 */

const NOISE = /\b(pvt|private|ltd|limited|inc|llp|llc|co|company|corp|the|and)\b/gi;

/** Comparable form of a party name: no punctuation, no company-form words, no case. */
function normaliseName(text) {
  return String(text || '')
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .replace(NOISE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Do these two names plausibly describe the same organisation?
 *
 * Word overlap rather than edit distance: invoices and master records disagree about word
 * order, abbreviation and how much of the address ends up in the name field, but they agree
 * about the distinctive words. "APEX HOSPITAL LTD" and "APL Institute of
 * Clinical Laboratory & Research" share `apl`, which is the word that matters and also the
 * reason this is a warning rather than a verdict.
 */
function nameOverlap(a, b) {
  const left = new Set(normaliseName(a).split(' ').filter((w) => w.length > 2));
  const right = new Set(normaliseName(b).split(' ').filter((w) => w.length > 2));
  if (!left.size || !right.size) return 0;

  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / Math.min(left.size, right.size);
}

/**
 * Compare one party on the request against the corresponding block on the invoice.
 *
 * @returns {{matched: boolean, basis: 'CODE'|'NAME'|'NONE', detail: string}}
 */
function matchParty(store, code, block) {
  const text = (block || []).join(' ');
  if (!code || !text) return { matched: true, basis: 'NONE', detail: '' };

  // The exact comparison, when the invoice offers one. Nothing else is as good.
  if (new RegExp(`\\b${String(code).replace(/[^\w]/g, '')}\\b`).test(text.replace(/[^\w\s]/g, ''))) {
    return { matched: true, basis: 'CODE', detail: text };
  }

  const customer = typeof store.getCustomer === 'function' ? store.getCustomer(code) : null;
  if (!customer) return { matched: true, basis: 'NONE', detail: text };

  // 0.5 is deliberately generous. This is a prompt to look, not a verdict, and a false alarm
  // costs a glance while a missed mismatch costs the whole approval round.
  const score = Math.max(...(block || []).map((line) => nameOverlap(customer.name, line)), 0);
  return { matched: score >= 0.5, basis: 'NAME', detail: text };
}

/**
 * Check a request against a parsed invoice.
 *
 * @param {object} store
 * @param {object} request
 * @param {object} invoice  the result of InvoicePort.readInvoice
 * @returns {object[]} issues in the shape validation.js already emits
 */
export function checkAgainstInvoice(store, request, invoice) {
  const issues = [];
  if (!invoice) return issues;

  // A file that could not be read is its own finding. Silence here would be indistinguishable
  // from a clean check, and this is exactly the case where somebody assumes it passed.
  if (!invoice.readable) {
    issues.push({
      code: `INVOICE_${invoice.reason || 'UNREADABLE'}`,
      severity: 'warning',
      message: invoice.reason === 'NO_TEXT_LAYER'
        ? 'There is no text in the attached invoice to read — a scan, or a damaged file — so '
          + 'nothing on it could be checked against this request. Attach the PDF from SAP if '
          + 'you have it.'
        : 'The attached invoice could not be read, so nothing on it was checked against this '
          + 'request.',
      fix: 'Customer service will check it by eye, as they do today.',
      field: 'original_invoice_number',
    });
    return issues;
  }

  // --- the products asked for are on the invoice -----------------------------
  const onInvoice = new Set(
    (invoice.items || []).map((item) => String(item.material || '').trim().toUpperCase())
  );
  const missing = [...new Set(
    (request.lines || [])
      .map((line) => String(line.product_code || '').trim())
      .filter(Boolean)
      .filter((code) => !onInvoice.has(code.toUpperCase()))
  )];

  if (missing.length && onInvoice.size) {
    issues.push({
      code: 'INVOICE_PRODUCT_MISSING',
      severity: 'warning',
      message: `${missing.join(', ')} ${missing.length === 1 ? 'does' : 'do'} not appear on `
        + `invoice ${invoice.invoice_number || 'the attached invoice'}, which lists `
        + `${[...onInvoice].join(', ')}.`,
      fix: 'Customer service cannot raise a replacement for something the invoice does not '
        + 'cover. Check the invoice number, or the items.',
      anchor: 'lines',
    });
  }

  // --- the parties agree -----------------------------------------------------
  const soldTo = matchParty(store, request.header?.sold_to_customer, invoice.bill_to);
  const shipTo = matchParty(store, request.header?.ship_to_customer, invoice.ship_to);

  const wrong = [
    !soldTo.matched && { what: 'Sold-to', on: soldTo.detail, party: soldTo },
    !shipTo.matched && { what: 'Ship-to', on: shipTo.detail, party: shipTo },
  ].filter(Boolean);

  if (wrong.length) {
    const byName = wrong.every((w) => w.party.basis === 'NAME');
    issues.push({
      code: 'INVOICE_PARTY_MISMATCH',
      severity: 'warning',
      message: `${wrong.map((w) => w.what).join(' and ')} on this request `
        + `${wrong.length === 1 ? 'does' : 'do'} not look like the invoice, which is made out `
        + `to ${wrong.map((w) => w.on).join(' / ')}.`,
      // The honesty this whole check turns on. A name comparison that presents itself as a
      // verified mismatch would have people re-raising correct requests.
      fix: byName
        ? 'Compared by name, because the invoice does not print a customer code — so this may '
          + 'be a false alarm. Worth a look before submitting; it will not stop you.'
        : 'The customer code on the invoice is different from the one on this request.',
      field: 'sold_to_customer',
    });
  }

  return issues;
}
