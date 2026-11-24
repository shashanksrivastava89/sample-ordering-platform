/**
 * Client-side view of the form template.
 *
 * The server decides which fields exist and which a purpose requires; these helpers only
 * answer "what should be on screen right now" so the form can reveal sections without a
 * round trip per keystroke. They mirror server/core/templates.js exactly — validity is still
 * decided server-side, so a mismatch here shows the wrong field, never accepts the wrong
 * data. `tests/template-parity.test.js` asserts the two agree on all ten purposes, because
 * "mirrors exactly" is a claim that decays silently.
 *
 * Both sides take the *requirements* object from `purpose_requirements`, never the raw
 * purpose row from the seed: only the template has expanded `requires_invoice` into the
 * three field names it stands for.
 *
 * No imports. It is fetched by the browser and imported by Node in the parity test.
 */

export function purposeRequirements(template, purposeName) {
  return template?.schema?.purpose_requirements?.[purposeName] || null;
}

/**
 * Always-on header fields, plus the ones this purpose names.
 *
 * Two lists: `required_fields` demands a field, `optional_fields` merely offers it. Mirrors
 * visibleHeaderFields in templates.js, including the part that matters — a purpose-scoped
 * field named in neither list is not on the form at all.
 */
export function visibleHeaderFields(template, requirements) {
  const all = template?.schema?.header_fields || [];
  const named = new Set([
    ...(requirements?.required_fields || []),
    ...(requirements?.optional_fields || []),
  ]);
  return all.filter((field) => field.showWhen !== 'purpose' || named.has(field.key));
}

/**
 * Line columns: the lean default set, plus this purpose's extras.
 *
 * This is the field rationalisation from the design review — shelf-life columns exist, but
 * only Registration Evaluation carries them, which is what keeps the grid inside 1366px
 * without horizontal scrolling for everyone else.
 */
export function visibleLineColumns(template, requirements) {
  const all = template?.schema?.line_columns || [];
  // The grid follows `line_fields` alone, and so does requiredness. Mirrors templates.js.
  const extra = new Set(requirements?.line_fields || []);
  // Where the region bands on cost rather than list price, the cost columns show without
  // anyone listing them: the number that decided the approvers has to be on the page they read.
  if (template?.schema?.approval_basis === 'STANDARD_COST') {
    extra.add('standard_cost_inr');
    extra.add('ext_standard_cost_inr');
  }
  return all.filter((column) => column.always || extra.has(column.key));
}

/** Group visible fields by their section, preserving the template's section order. */
export function fieldsBySection(template, requirements) {
  const fields = visibleHeaderFields(template, requirements);
  const sections = template?.schema?.sections || [];
  return sections
    .map((section) => ({
      ...section,
      fields: fields.filter((field) => field.section === section.id),
    }))
    .filter((section) => section.fields.length > 0);
}

/**
 * Is a field mandatory for this purpose, given what is currently typed?
 *
 * `header` is optional and only matters for one rule: the original invoice date stops being
 * required the moment the invoice number reads N/A. Passing it lets the label flip to
 * "(optional)" as somebody types rather than after they submit and are told.
 */
export function isRequired(field, requirements, header) {
  if (field.requiredUnlessNotApplicable && header
      && isNotApplicable(header[field.requiredUnlessNotApplicable])) {
    return false;
  }
  return field.required === true || (requirements?.required_fields || []).includes(field.key);
}

/**
 * Is a per-item field mandatory for this purpose?
 *
 * The same list that reveals a grid column makes it required — see `line_fields` in
 * templates.js. Mirrored here so the item dialog can mark the field with an asterisk instead
 * of calling everything optional and letting the server contradict it a moment later.
 */
export function isLineFieldRequired(column, requirements) {
  return (requirements?.line_fields || []).includes(column?.key);
}

/** Mirrors isNotApplicable in shared/format.js. Inlined to keep this module import-free. */
export function isNotApplicable(value) {
  return /^n\.?\/?a\.?$/i.test(String(value ?? '').trim());
}
