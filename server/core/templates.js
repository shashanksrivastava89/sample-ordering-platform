/**
 * Form templates.
 *
 * A template is the versioned, published description of what an NVF asks for. Requests
 * pin the version they were created against (`template_version`), so a form change never
 * silently rewrites what an approver already agreed to.
 *
 * Labels are copy *keys*, not strings — every visible word still comes from copy.js.
 * Purpose-driven requirements are not baked in here: the template declares which fields
 * exist and `purpose_config.required_fields` decides which are mandatory for a given
 * purpose. One field catalogue, nine purposes, no duplication.
 */

/**
 * Header field catalogue. `section` groups them on screen; `showWhen: 'purpose'` marks
 * the fields that only appear when the chosen purpose asks for them.
 */
const HEADER_FIELDS = [
  // — Requester block ————————————————————————————————————————————
  {
    key: 'requester_email', section: 'requester', labelKey: 'request.onBehalf',
    helpKey: 'request.onBehalfHint', type: 'user', width: 'half',
  },
  {
    key: 'function', section: 'requester', labelKey: 'fields.functionName',
    type: 'text', width: 'half', maxLength: 60,
  },

  // — Sold-to block —————————————————————————————————————————————
  //
  // Asked for on every request, on every purpose (Jorja, 20 Aug).
  //
  // Both customer fields search the whole customer master. The store already keys on
  // (customer_code, kind) and searchCustomers takes a kind filter, so restricting each field
  // to its own role is one argument — but the master data in hand carries the SAP account
  // group in that field, not a sold-to/ship-to role. Filtering on a value no record has would
  // hand the user an empty picker and no reason for it. The filter goes in when the master
  // file that distinguishes them arrives.
  {
    key: 'sold_to_customer', section: 'sold_to', labelKey: 'fields.soldToCustomer',
    helpKey: 'fields.soldToCustomerHint',
    type: 'customer', width: 'full', master: 'CUSTOMER', required: true,
  },
  {
    key: 'sold_to_name', section: 'sold_to', labelKey: 'fields.soldToName',
    type: 'text', width: 'full', required: true, maxLength: 120,
    provenance: 'sold_to_customer', gatedBy: 'sold_to_customer',
  },

  // — Ship-to block —————————————————————————————————————————————
  {
    key: 'ship_to_customer', section: 'ship_to', labelKey: 'fields.shipToCustomer',
    type: 'customer', width: 'full', master: 'CUSTOMER', required: true,
  },
  // `gatedBy` — these are filled in by choosing the customer above, so they are not
  // reported as missing until that choice has been made. See server/core/validation.js.
  {
    key: 'ship_to_name', section: 'ship_to', labelKey: 'fields.shipToName',
    type: 'text', width: 'full', required: true, maxLength: 120,
    provenance: 'ship_to_customer', gatedBy: 'ship_to_customer',
  },
  {
    key: 'address', section: 'ship_to', labelKey: 'fields.address',
    type: 'textarea', width: 'full', required: true, maxLength: 300,
    provenance: 'ship_to_customer', gatedBy: 'ship_to_customer',
  },
  {
    key: 'city', section: 'ship_to', labelKey: 'fields.city',
    type: 'text', width: 'third', required: true, maxLength: 60,
    provenance: 'ship_to_customer', gatedBy: 'ship_to_customer',
  },
  {
    key: 'state', section: 'ship_to', labelKey: 'fields.state',
    type: 'text', width: 'third', maxLength: 60, provenance: 'ship_to_customer',
  },
  {
    key: 'postal_code', section: 'ship_to', labelKey: 'fields.postalCode',
    type: 'text', width: 'third', maxLength: 12, provenance: 'ship_to_customer',
  },
  {
    key: 'contact_person', section: 'ship_to', labelKey: 'fields.contactPerson',
    type: 'text', width: 'half', maxLength: 80,
  },
  {
    key: 'contact_phone', section: 'ship_to', labelKey: 'fields.contactPhone',
    type: 'text', width: 'half', maxLength: 24,
  },
  {
    key: 'ship_via', section: 'ship_to', labelKey: 'fields.shipVia',
    type: 'select', width: 'half',
    options: ['Air', 'Surface', 'Courier', 'Hand delivery', 'Cold chain'],
  },
  {
    key: 'required_by', section: 'ship_to', labelKey: 'fields.requiredBy',
    type: 'date', width: 'half',
  },

  // — Purpose-driven block ——————————————————————————————————————
  /*
    The three invoice fields, and the one question behind them.

    In August the case number was asked on every purpose. Nikita Butala's reason held — a
    replacement cannot be punched without the SFDC case it answers — but on 3 Sep the scope
    became precise: it is the five purposes that replace something already shipped that need
    it, and asking Marketing for the invoice a poster replaces was noise that taught people
    to type N/A without reading.

    So one switch on the purpose, `requires_invoice`, reveals and requires all three
    together. They travel as a set because they answer one question, and a form that asks for
    an invoice number but not its date gets an ambiguous answer.

    N/A is accepted in the two text fields and not advertised. It exists for the genuine case
    — a replacement with no case behind it — and the hint stops short of suggesting it, because
    a hint that says "type N/A" is read as permission to. Where the invoice number is N/A the
    date is waived rather than demanded: there is no date for an invoice that does not exist.
  */
  {
    key: 'case_number', section: 'purpose', labelKey: 'fields.caseNumber',
    helpKey: 'fields.caseNumberHint',
    type: 'text', width: 'half', maxLength: 40, showWhen: 'purpose',
    acceptsNotApplicable: true,
  },
  {
    key: 'rr_contract_number', section: 'purpose', labelKey: 'fields.rrContractNumber',
    type: 'text', width: 'half', maxLength: 40, showWhen: 'purpose',
  },
  /*
    What NIB is doing with the kit.

    It read "NIB testing code" until 8 Sep, when Gogan said plainly that she could not tell
    what a testing code was and that what belongs there is "batch release". It was free text
    all along; the label was the whole problem, so the label is the whole fix.
  */
  {
    key: 'nib_testing_code', section: 'purpose', labelKey: 'fields.nibTestingCode',
    helpKey: 'fields.nibTestingCodeHint',
    type: 'text', width: 'half', maxLength: 40, showWhen: 'purpose',
  },
  {
    key: 'original_invoice_number', section: 'purpose', labelKey: 'fields.originalInvoiceNumber',
    helpKey: 'fields.originalInvoiceNumberHint',
    type: 'text', width: 'half', maxLength: 40, showWhen: 'purpose',
    acceptsNotApplicable: true,
  },
  {
    key: 'original_invoice_date', section: 'purpose', labelKey: 'fields.originalInvoiceDate',
    type: 'date', width: 'half', showWhen: 'purpose',
    requiredUnlessNotApplicable: 'original_invoice_number',
  },
  /*
    Two numbers the logistics desk wants on a NIB request, and nothing else uses.

    Gogan, 8 Sep: a kit lands under an invoice and an airway bill, and when somebody asks how
    long NIB took to report, those two are what the wait is measured from. Free text was her
    own ask — "we don't need to add a lot of data" — and neither can be required, because both
    arrive after the request has been raised. They are the reason a purpose can now reveal a
    field without demanding it; see `optional_fields` below.
  */
  {
    key: 'nib_awb_number', section: 'purpose', labelKey: 'fields.nibAwbNumber',
    helpKey: 'fields.nibAwbNumberHint',
    type: 'text', width: 'half', maxLength: 40, showWhen: 'purpose',
  },
  {
    key: 'nib_inbound_invoice_number', section: 'purpose',
    labelKey: 'fields.nibInboundInvoiceNumber', helpKey: 'fields.nibInboundInvoiceNumberHint',
    type: 'text', width: 'half', maxLength: 40, showWhen: 'purpose',
  },
  /*
    Why this is being given away. Every purpose, always required.

    It replaced Remarks outright. Two free-text boxes meant the reason went into whichever
    one the requester met first and approvers read whichever they looked at first, and the
    approvers are unanimous that this is the field they read before anything else. No
    `showWhen` and no `gatedBy`: it is the one question every purpose has in common, and it
    can be answered before a customer has been chosen.
  */
  {
    key: 'foc_justification', section: 'purpose', labelKey: 'fields.justification',
    helpKey: 'fields.justificationHint',
    type: 'textarea', width: 'full', maxLength: 600, rows: 3, required: true,
  },
];

/**
 * Line grid columns.
 *
 * `always: true` columns are the lean default set that fits 1366px without horizontal
 * scrolling. The rest appear only when the purpose lists them in `line_fields` — this is
 * the field rationalisation from the design review: shelf-life columns are not carried by
 * every request just because Registration Evaluation needs them.
 *
 * `attr: true` means the value is stored in the line's `line_attrs` bag rather than as a
 * first-class column on the line. That is independent of whether the column is shown:
 * Lot/Batch No is always offered (people record it for traceability on any purpose, and it
 * is optional everywhere) while still living in `line_attrs`.
 */
const LINE_COLUMNS = [
  { key: 'product_code', labelKey: 'request.productCode', type: 'product', width: '13ch', always: true, required: true },
  { key: 'description', labelKey: 'request.description', type: 'text', width: 'auto', always: true, required: true, maxLength: 160 },
  { key: 'qty', labelKey: 'request.quantity', type: 'number', width: '8ch', always: true, required: true, align: 'right', min: 0 },
  { key: 'unit_price_inr', labelKey: 'request.unitPrice', type: 'currency', width: '13ch', always: true, required: true, align: 'right', min: 0 },
  { key: 'ext_price_inr', labelKey: 'request.extPrice', type: 'computed', width: '15ch', always: true, align: 'right' },

  // What it costs Acme. Read from the product master, never typed - a figure the
  // requester can set is a figure that can be set low enough to shorten the chain. Shown
  // only on purposes that route on it, which is where an approver needs to see it.
  { key: 'standard_cost_inr', labelKey: 'request.standardCost', type: 'computed', width: '13ch', align: 'right' },
  { key: 'ext_standard_cost_inr', labelKey: 'request.extStandardCost', type: 'computed', width: '15ch', align: 'right' },

  // Offered on every purpose, required on none. Traceability is worth asking for even
  // where the process does not demand it.
  { key: 'lot_number', labelKey: 'request.lotNumber', type: 'text', width: '12ch', maxLength: 40, attr: true, always: true },

  { key: 'mfg_date', labelKey: 'request.mfgDate', type: 'date', width: '14ch', attr: true },
  { key: 'expiry', labelKey: 'request.expiry', type: 'date', width: '14ch', attr: true },
  { key: 'pack_size', labelKey: 'request.packSize', type: 'text', width: '10ch', maxLength: 24, attr: true },
  { key: 'nib_testing_code', labelKey: 'request.nibTestingCode', type: 'text', width: '12ch', maxLength: 40, attr: true },
  { key: 'invoice', labelKey: 'request.invoiceNumber', type: 'text', width: '14ch', maxLength: 40, attr: true },
];

const SECTIONS = [
  { id: 'requester', titleKey: 'request.sectionHeader' },
  { id: 'sold_to', titleKey: 'request.sectionSoldTo' },
  { id: 'ship_to', titleKey: 'request.sectionShipTo' },
  { id: 'purpose', titleKey: 'request.sectionPurpose', purposeDriven: true },
];

/**
 * The three fields that answer an existing invoice, revealed and required together by the
 * `requires_invoice` switch on a purpose. See the block comment in HEADER_FIELDS.
 */
export const INVOICE_FIELDS = [
  'case_number', 'original_invoice_number', 'original_invoice_date',
];

/** Which line-attribute keys live in `line_attrs` rather than as first-class columns. */
export const LINE_ATTR_KEYS = LINE_COLUMNS.filter((c) => c.attr).map((c) => c.key);

/**
 * Build the published NVF template for a region.
 * @param {{region: string, version: number, purposes: object[], approvalBasis: string}} options
 */
export function buildNvfTemplate({
  region, version = 1, purposes = [], approvalBasis = 'LIST_PRICE',
}) {
  return {
    region,
    request_type: 'NVF',
    version,
    status: 'PUBLISHED',
    published_at: new Date().toISOString(),
    schema: {
      sections: SECTIONS,
      header_fields: HEADER_FIELDS,
      line_columns: LINE_COLUMNS,
      // Which value the region bands on. Pinned into the template rather than read live, so
      // a request approved on list price still reads as one after the region switches.
      approval_basis: approvalBasis,
      // Denormalised so the client can reveal fields without a second round trip.
      /*
        Requirements per purpose, with the invoice switch already expanded.

        Expanded here rather than at each reader, because there are five of them — server
        validation, the review model, the client form, the client review card and the parity
        test — and a switch interpreted in five places is a switch that means five things.
        Everything downstream sees a plain list of field names.
      */
      purpose_requirements: Object.fromEntries(purposes.map((p) => [p.purpose, {
        required_fields: [
          ...(p.required_fields || []),
          ...(p.requires_invoice ? INVOICE_FIELDS : []),
        ],
        requires_invoice: Boolean(p.requires_invoice),
        /*
          Listed here both shows a per-item field and makes it mandatory.

          One list rather than two because every purpose that has ever wanted one of these
          wanted it answered: NIB cannot be given a kit for batch release without the lot it
          came from and the date it expires. If a purpose ever needs a per-item field shown
          and optional, this splits the way the header's did.
        */
        line_fields: p.line_fields || [],
        /*
          Shown for this purpose, never required.

          The header used to have two states — required, or absent — and one escape hatch,
          `reveal_all_fields`, which opened everything. That was how NIB ended up asking for
          a case number: the only way to show it the fields it needed was to show it all of
          them. This is the third state, so a purpose can name exactly what it uses.
        */
        optional_fields: p.optional_fields || [],
        // Values the form offers as a starting point — see `field_defaults` in the purpose
        // config. Suggested, never imposed: applied only where the field is still empty.
        field_defaults: p.field_defaults || {},
        order_type: p.order_type,
        sales_office: p.sales_office,
      }])),
    },
  };
}

/**
 * What shape the code says the form has.
 *
 * The form template lives in the database, and `bootstrap()` hydrates from /seed only when
 * that database is empty. So a deploy replaces the code and leaves the form exactly as it
 * was — which is what happened to UAT on 8 Sep. The new build was serving the 25 August
 * schema, and the first half of the review was spent on field rules that had been changed a
 * week earlier and never reached the environment: a case number NIB no longer wanted, a
 * justification that was supposed to be mandatory everywhere and was mandatory nowhere.
 *
 * Nothing about that was visible. This makes it visible: a fingerprint of the field set the
 * code would build, compared with the field set actually published. Deliberately only the
 * *shape* — names, sections, requiredness, the flags that decide what is asked — because a
 * republish for a changed `published_at` would be noise.
 */
export function templateFingerprint(schema) {
  const fields = (schema?.header_fields || []).map((f) => [
    f.key, f.section, f.type || 'text', f.required ? 'req' : '-', f.showWhen || '-',
    f.gatedBy || '-', f.acceptsNotApplicable ? 'na' : '-', f.requiredUnlessNotApplicable || '-',
  ].join(':'));
  const columns = (schema?.line_columns || []).map((c) => [
    c.key, c.type || 'text', c.always ? 'always' : '-', c.attr ? 'attr' : '-',
  ].join(':'));
  const sections = (schema?.sections || []).map((s) => s.id);
  return JSON.stringify({ fields, columns, sections });
}

/**
 * Fields a published template describes that this build knows nothing about.
 *
 * The template is data and a deploy does not replace it, so a form can outlive the code
 * that defined it. A leftover field is not merely cosmetic: validation ignores it, the
 * review card omits it, and no mail carries it — so a requester typing into it is making an
 * entry that goes nowhere. Reported so the editor can leave it out and say why.
 *
 * Read-only renderings of a *submitted* request are a different matter and keep every field
 * the pinned template names, because what an approver agreed to must not be edited by a
 * later deploy.
 */
export function unknownTemplateFields(schema) {
  const known = new Set(HEADER_FIELDS.map((f) => f.key));
  return (schema?.header_fields || [])
    .map((f) => f.key)
    .filter((key) => !known.has(key));
}

/** The fingerprint of the form as this build of the code describes it. */
export function currentFingerprint() {
  return templateFingerprint({
    header_fields: HEADER_FIELDS,
    line_columns: LINE_COLUMNS,
    sections: SECTIONS,
  });
}

/**
 * Header fields visible for a purpose: always-on ones, plus the ones it names.
 *
 * A purpose names a `showWhen: 'purpose'` field in one of two lists — `required_fields` to
 * demand it, `optional_fields` to offer it — and anything it names in neither stays off the
 * form. Until 8 Sep there was no second list, only a `reveal_all_fields` switch that opened
 * every field at once; NIB used it to reach two fields and inherited a required case number,
 * an invoice number and an invoice date it had no use for, which is what the business
 * objected to. Naming what a purpose uses is both narrower and easier to read off the seed.
 */
export function visibleHeaderFields(template, purposeConfig) {
  const all = template?.schema?.header_fields || [];
  const named = new Set([
    ...(purposeConfig?.required_fields || []),
    ...(purposeConfig?.optional_fields || []),
  ]);
  return all.filter((f) => f.showWhen !== 'purpose' || named.has(f.key));
}

/** Grid columns visible for a purpose: the lean default set plus that purpose's extras. */
export function visibleLineColumns(template, purposeConfig) {
  const all = template?.schema?.line_columns || [];
  // Header and grid are named separately. A purpose that wants an expiry date per item says
  // so in `line_fields`; revealing header fields has never opened the grid, because the
  // information a NIB request carries beyond the others is nearly all on the header.
  const extra = new Set(purposeConfig?.line_fields || []);
  // Where the region bands on cost rather than list price, the cost columns show without
  // anyone having to remember to list them. The number that decided the approvers has to be
  // visible on the page those approvers read.
  if (template?.schema?.approval_basis === 'STANDARD_COST') {
    extra.add('standard_cost_inr');
    extra.add('ext_standard_cost_inr');
  }
  return all.filter((c) => c.always || extra.has(c.key));
}

/**
 * Values a purpose offers as a starting point.
 *
 * Gogan, 25 Aug, on NIB: "the justification can be for regulatory testing — NIB evaluation.
 * You can put as NIB evaluation." A required field whose answer is the same every time is a
 * question worth pre-answering; it is still editable, and it is marked as suggested rather
 * than presented as the requester's own words.
 */
export function purposeDefaults(template, purposeName) {
  return template?.schema?.purpose_requirements?.[purposeName]?.field_defaults || {};
}

/**
 * What this purpose asks for, as the template records it.
 *
 * The one thing every reader should call. Passing the raw purpose row from the seed instead
 * skips the invoice expansion above — which is exactly what validation and the review model
 * were doing, so a switch set on the purpose reached the client and never reached the rules.
 * The raw row is still the place to look for order type, sales office and the note.
 */
export function purposeRequirements(template, purposeName) {
  return template?.schema?.purpose_requirements?.[purposeName] || null;
}

/** Field definition lookup, used by validation to produce labelled messages. */
export function headerField(template, key) {
  return (template?.schema?.header_fields || []).find((f) => f.key === key) || null;
}

export function lineColumn(template, key) {
  return (template?.schema?.line_columns || []).find((c) => c.key === key) || null;
}
