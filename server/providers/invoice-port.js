/**
 * InvoicePort — reading the invoice a replacement refers to.
 *
 * Nikita Butala, 25 Aug, on why his team sends approved requests back: "any replacement we are
 * processing the NVF with the reference of invoice, so any invoice's sold-to ship-to should be
 * matched with the NVF details" — and separately, a product asked for that does not appear on
 * the invoice being referenced.
 *
 * Two halves, and they are not equally solved.
 *
 * **Reading the file is done.** The SAP commercial invoice is a real text PDF, so
 * `server/core/invoice.js` reads it directly: no OCR, no document-intelligence service, no
 * per-page fee, and no conversation about sending invoices out of the tenant.
 *
 * **Looking one up is not.** `lookupInvoice` would fetch by number from SAP and is the honest
 * answer for the day CS want to check a request nobody attached a file to. SAP is not
 * connected, so it says so. Per CLAUDE.md this never calls SAP directly; the adapter behind
 * this port goes through whatever integration is approved.
 */

import { notImplemented } from '../core/errors.js';
import { readInvoice } from '../core/invoice.js';

class InvoicePortBase {
  constructor(name, connected) {
    this.name = name;
    this.connected = connected;
  }

  /**
   * Parse an attached invoice PDF.
   *
   * Available whether or not SAP is connected — the file is right there. Never throws on a
   * file it cannot read: the result carries `readable: false` and a reason, because "this is a
   * scan and was not checked" has to reach the screen rather than looking like a clean pass.
   *
   * @param {Buffer} buffer
   */
  readInvoice(buffer) {
    return readInvoice(buffer);
  }
}

export class InvoiceStubPort extends InvoicePortBase {
  constructor() { super('invoice-file', false); }

  /**
   * @param {string} _number the invoice number as the requester typed it
   * @returns {Promise<object>}
   */
  async lookupInvoice() {
    throw notImplemented(
      'Invoices cannot be looked up by number yet. Attach the invoice PDF and it will be read '
      + 'from the file.'
    );
  }

  describe() {
    return {
      name: this.name,
      connected: false,
      seam: 'invoice',
      // Half-connected, and the copy says which half. Reporting this as simply off would
      // undersell a check that does run; reporting it as on would oversell one that does not.
      state: 'partial',
      copyKey: 'seam.invoiceFileOnly',
      bodyKey: 'seam.invoiceFileOnlyBody',
    };
  }
}

export function createInvoicePort() {
  return new InvoiceStubPort();
}
