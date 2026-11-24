/**
 * The form's rules, as the code actually applies them.
 *
 * The business asked for a sheet they can sign off: every field, every purpose, what is
 * required and what is merely offered. Hand-typing that guarantees it is wrong within a
 * fortnight — the 8 Sep review was largely spent on rules that had changed and never reached
 * the environment. So it is read out of the same modules the server validates with:
 * `buildNvfTemplate` for the field catalogue, `purpose_config.json` for what each purpose
 * asks, `visibleHeaderFields`/`visibleLineColumns` for what is shown, and copy.js for the
 * words that appear on screen. If a rule changes, this changes with it.
 *
 * Emits JSON. Rendering it as a workbook is a separate, throwaway step — the value is in the
 * extraction, and this repo has no spreadsheet dependency and should not gain one.
 *
 *   node scripts/form-rules.mjs --out rules.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

import {
  buildNvfTemplate, visibleHeaderFields, visibleLineColumns, purposeRequirements,
} from '../server/core/templates.js';
import {
  MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_REQUEST, MAX_MAIL_ATTACHMENT_BYTES,
} from '../server/core/env.js';
import { t } from '../shared/copy.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => JSON.parse(fs.readFileSync(path.join(root, 'seed', name), 'utf8'));

const REGION = 'IN';
const purposes = read('purpose_config.json');
const regions = read('regions.json');
const divisions = read('divisions.json').filter((d) => d.region === REGION);
const matrices = read('approval_matrix.json');
const matrix = (Array.isArray(matrices) ? matrices : [matrices]).find((m) => m.region === REGION);
const region = regions.find((r) => r.code === REGION);

const template = buildNvfTemplate({
  region: REGION,
  purposes,
  approvalBasis: region.approval_basis,
});

/** Section headings as the requester reads them. The purpose block names its purpose. */
const sectionName = (id, purpose) => {
  const section = template.schema.sections.find((s) => s.id === id);
  return section ? t(section.titleKey, { purpose }) : id;
};

const mb = (bytes) => `${Math.round(bytes / (1024 * 1024))} MB`;

/** The kind of answer a field takes, in words a business reader uses. */
const TYPE_NAMES = {
  text: 'Text', textarea: 'Long text', date: 'Date', number: 'Number',
  currency: 'Amount (INR)', select: 'Pick from a list', user: 'Person lookup',
  customer: 'Customer lookup', product: 'Product lookup', computed: 'Calculated',
};

const label = (field) => t(field.labelKey);
const hint = (field) => (field.helpKey ? t(field.helpKey) : '');

/** What limits a single header field, once this purpose has decided to ask for it. */
function headerChecks(field, required) {
  const checks = [];
  if (field.gatedBy) {
    const gate = template.schema.header_fields.find((f) => f.key === field.gatedBy);
    checks.push(`Not asked until "${label(gate)}" has been chosen`);
  }
  if (required) checks.push('Cannot be left blank');
  if (field.requiredUnlessNotApplicable) {
    const other = template.schema.header_fields.find(
      (f) => f.key === field.requiredUnlessNotApplicable
    );
    checks.push(`Not asked when "${label(other)}" is N/A`);
  }
  if (field.acceptsNotApplicable) checks.push('"N/A" is accepted as the answer');
  if (field.maxLength) checks.push(`Up to ${field.maxLength} characters`);
  if (field.type === 'date') checks.push('Must be a real date');
  if (field.options) checks.push(`One of: ${field.options.join(', ')}`);
  if (field.provenance) {
    const from = template.schema.header_fields.find((f) => f.key === field.provenance);
    checks.push(`Filled in from the record chosen in "${label(from)}"; can be typed over`);
  }
  if (field.master === 'CUSTOMER') checks.push('Searches the customer master');
  return checks.join('. ');
}

/** Line-grid checks that are not expressible as a property on the column. */
const LINE_CHECKS = {
  product_code: 'Must be found in the product master — an unknown code stops the submit. '
    + 'A code the master marks deactivated is allowed and flagged to the approvers',
  qty: 'Must be more than zero',
  unit_price_inr: 'Cannot be negative. The list price is filled in from the product master; '
    + 'a hand-typed price is allowed and flagged to the approvers',
  ext_price_inr: 'Calculated: quantity × unit price. Not editable',
  standard_cost_inr: 'Read from the product master. Not editable, and shown only where the '
    + 'region approves on cost rather than list price',
  ext_standard_cost_inr: 'Calculated: quantity × standard cost. Not editable',
  expiry: 'Must fall after the manufacturing date',
};

function lineChecks(column, required) {
  const checks = [];
  if (required) checks.push('Cannot be left blank');
  if (column.maxLength) checks.push(`Up to ${column.maxLength} characters`);
  if (column.type === 'date') checks.push('Must be a real date');
  if (LINE_CHECKS[column.key]) checks.push(LINE_CHECKS[column.key]);
  return checks.join('. ');
}

// ---------------------------------------------------------------- the rows

const rows = [];

for (const purpose of purposes) {
  const requirements = purposeRequirements(template, purpose.purpose);
  const shownHeader = new Set(visibleHeaderFields(template, requirements).map((f) => f.key));
  const shownLine = new Set(visibleLineColumns(template, requirements).map((c) => c.key));
  const requiredHeader = new Set(requirements.required_fields);
  const requiredLine = new Set(requirements.line_fields);

  /*
    The two answers that come before the form exists.

    Neither is in HEADER_FIELDS, because neither is a field on the template — the division is
    pinned when the request is created and the purpose is what decides which fields there are
    at all. They are still two things a requester has to answer, and a sheet that starts at
    "Raising on behalf of" reads as though they are not asked.
  */
  rows.push({
    purpose: purpose.purpose,
    divisions: purpose.divisions || ['LSG'],
    part: 'Header',
    section: 'The request itself',
    field: 'Division',
    key: 'division',
    shown: 'Every purpose',
    required: 'Required',
    answer_type: 'Pick from a list',
    checks: `One of: ${divisions.map((d) => d.code).join(', ')}. Pinned when the request is `
      + 'created and never re-derived, so somebody moving between divisions cannot re-route a '
      + 'request already submitted',
    hint: '',
  });
  rows.push({
    purpose: purpose.purpose,
    divisions: purpose.divisions || ['LSG'],
    part: 'Header',
    section: 'The request itself',
    field: 'What this order is for',
    key: 'purpose',
    shown: 'Every purpose',
    required: 'Required',
    answer_type: 'Pick from a list',
    checks: 'Must be one of the ten purposes, and must be one this division may raise. '
      + `Sets order type ${purpose.order_type} and sales office ${purpose.sales_office}`,
    hint: 'Decides the order type, the sales office and which fields the form asks for',
  });

  for (const field of template.schema.header_fields) {
    const shown = shownHeader.has(field.key);
    const required = shown && (field.required === true || requiredHeader.has(field.key));
    rows.push({
      purpose: purpose.purpose,
      divisions: purpose.divisions || ['LSG'],
      part: 'Header',
      section: sectionName(field.section, purpose.purpose),
      field: label(field),
      key: field.key,
      shown: !shown ? 'Not on this form'
        : field.showWhen === 'purpose' ? 'This purpose only' : 'Every purpose',
      required: !shown ? '—' : required ? 'Required' : 'Optional',
      answer_type: TYPE_NAMES[field.type] || field.type || 'Text',
      checks: shown ? headerChecks(field, required) : '',
      hint: shown ? hint(field) : '',
    });
  }

  for (const column of template.schema.line_columns) {
    const shown = shownLine.has(column.key);
    const required = shown && (column.required === true || requiredLine.has(column.key));
    rows.push({
      purpose: purpose.purpose,
      divisions: purpose.divisions || ['LSG'],
      part: 'Item',
      section: 'One row per product',
      field: t(column.labelKey),
      key: column.key,
      shown: !shown ? 'Not on this form' : column.always ? 'Every purpose' : 'This purpose only',
      required: !shown ? '—'
        : column.type === 'computed' ? 'Calculated'
          : required ? 'Required' : 'Optional',
      answer_type: TYPE_NAMES[column.type] || column.type || 'Text',
      checks: shown ? lineChecks(column, required) : '',
      hint: '',
    });
  }
}

// ------------------------------------------------- rules that span more than one field

const crossRules = [
  {
    rule: 'A purpose has to belong to the division',
    when: 'The purpose chosen is not listed for the division the request is raised under',
    effect: 'Blocks submit',
    says: '"{purpose}" is set up for LSG and CDG, not {division}.',
  },
  {
    rule: 'At least one item',
    when: 'The request has no product lines',
    effect: 'Blocks submit',
    says: t('validation.requiredLines'),
  },
  {
    rule: 'The three invoice fields travel together',
    when: 'The purpose is one of the five that answer an existing invoice',
    effect: 'All three become required together',
    says: 'Case number, original invoice number and original invoice date are revealed and '
      + 'required as a set. Typing N/A in the invoice number waives the date.',
  },
  {
    rule: 'Expiry after manufacture',
    when: 'Both dates are filled on the same item',
    effect: 'Blocks submit',
    says: t('validation.dateOrder'),
  },
  {
    rule: 'Say what changed on a resubmission',
    when: 'A request that was sent back is being submitted again',
    effect: 'Blocks submit',
    says: t('validation.changeNoteMissing'),
  },
  {
    rule: 'Unknown product',
    when: 'A line carries a code that is not in the product master',
    effect: 'Blocks submit',
    says: t('validation.unknownProduct', { code: 'the code typed' }),
  },
  {
    rule: 'Deactivated product',
    when: 'A line carries a code the master marks inactive',
    effect: 'Warning only — the request can still be submitted',
    says: 'Item n: {code} is deactivated in the master list. Approvers and customer service '
      + 'see the flag.',
  },
  {
    rule: 'Hand-typed price',
    when: 'A unit price was typed rather than taken from the master',
    effect: 'Warning only — the request can still be submitted',
    says: 'The line is badged, so approvers can see the price did not come from the price list.',
  },
  {
    rule: 'How many files',
    when: `More than ${MAX_ATTACHMENTS_PER_REQUEST} attachments`,
    effect: 'Blocks submit',
    says: t('validation.attachmentTooMany', { max: MAX_ATTACHMENTS_PER_REQUEST }),
  },
  {
    rule: 'How large a file',
    when: `A single attachment over ${mb(MAX_ATTACHMENT_BYTES)}`,
    effect: 'Blocks submit',
    says: t('validation.attachmentTooLarge', {
      name: 'The file', size: 'its size', max: mb(MAX_ATTACHMENT_BYTES),
    }),
  },
  {
    rule: 'What the mail can carry',
    when: `The attachments come to more than ${mb(MAX_MAIL_ATTACHMENT_BYTES)}`,
    effect: 'Nothing is blocked',
    says: 'What fits is attached to the approval and hand-off mails; the rest are named in the '
      + 'mail with a link that opens them in the app.',
  },
  {
    rule: 'The order is above the top band',
    when: 'The request is worth more than the ceiling the approval sheet describes',
    effect: 'Blocks submit',
    says: 'The matrix only says who approves up to the ceiling, so there is no agreed approver. '
      + 'Splitting the order is not the answer — the band is a business decision.',
  },
  {
    rule: 'The requester has no row in the matrix',
    when: 'The person the request is for is not named as a requester in the sheet',
    effect: 'Blocks submit',
    says: 'There is nobody to route it to. A sales admin raising for themselves is told to name '
      + 'a rep instead.',
  },
  {
    rule: 'The sheet names somebody with no account',
    when: 'An approver named in the matrix cannot be found in the directory',
    effect: 'Blocks submit if no path resolves; a warning if another path does',
    says: 'A platform admin adds the account, or the spelling in the sheet is corrected — the '
      + 'two have to match exactly.',
  },
  {
    rule: 'Self-approval',
    when: 'The requester is also named as one of the approvers',
    effect: 'Warning only — the request can still be submitted',
    says: '{name} is both the requester and the {step} on this request.',
  },
  {
    rule: 'The invoice attached does not match the request',
    when: 'A readable invoice PDF is attached and a product or a party on it differs',
    effect: 'Warning only — the request can still be submitted',
    says: 'Put to the requester before four people approve it, which is where it is cheap to fix.',
  },
];

// ---------------------------------------------------------------- output

const commit = (() => {
  try { return execSync('git rev-parse --short HEAD', { cwd: root }).toString().trim(); }
  catch { return 'unknown'; }
})();

const payload = {
  generated_at: new Date().toISOString(),
  commit,
  region: { code: region.code, name: region.name, approval_basis: region.approval_basis },
  divisions: divisions.map((d) => ({
    code: d.code,
    name: d.name,
    status: d.status,
    matrix_rows: (matrix.rows || []).filter((r) => r.group === d.matrix_group).length,
  })),
  purposes: purposes.map((p) => ({
    purpose: p.purpose,
    order_type: p.order_type,
    sales_office: p.sales_office,
    divisions: p.divisions || ['LSG'],
    requires_invoice: Boolean(p.requires_invoice),
    required_fields: p.required_fields || [],
    optional_fields: p.optional_fields || [],
    line_fields: p.line_fields || [],
    note: p.note || '',
  })),
  levels: (matrix.levels || []).map((l) => ({
    seq: l.seq,
    code: l.code,
    kind: l.kind,
    title: l.title,
    sheet_column: l.header,
    applies_from_usd: l.applies_from_usd,
    band_ceiling_usd: l.band_ceiling_usd,
  })),
  informed: matrix.informed || [],
  band_ceiling_usd: matrix.band_ceiling_usd ?? null,
  limits: {
    max_attachment_bytes: MAX_ATTACHMENT_BYTES,
    max_attachments: MAX_ATTACHMENTS_PER_REQUEST,
    max_mail_attachment_bytes: MAX_MAIL_ATTACHMENT_BYTES,
  },
  rows,
  cross_rules: crossRules,
};

const outFlag = process.argv.indexOf('--out');
const json = JSON.stringify(payload, null, 1);
if (outFlag > -1 && process.argv[outFlag + 1]) {
  fs.writeFileSync(process.argv[outFlag + 1], json);
  console.log(`${rows.length} field rules across ${purposes.length} purposes `
    + `→ ${process.argv[outFlag + 1]}`);
} else {
  process.stdout.write(json);
}
