/**
 * Draft validation — the single source of "is this ready?".
 *
 * The whole draft is revalidated on every change and the entire result is returned: per
 * field states, per line states, and the ordered "still to fix" list that feeds the
 * checklist rail. The client renders that result; it never decides validity itself. The
 * email action path and the assistant call the same function, which is the only way three
 * entry points can be guaranteed to agree.
 *
 * Fields are not all askable at once. Most of the ship-to block is *filled by* choosing the
 * customer, so reporting five of them missing the moment the form opens is not validation,
 * it is noise — and it trains people to ignore red. A field declaring `gatedBy` stays in the
 * `pending` state until its gate has a value: not an error, not counted in the checklist,
 * and replaced there by the one question that actually unblocks it. Nothing is skipped —
 * once the gate is filled the field is required as before, and a submit still cannot pass
 * without it.
 *
 * Severity is meaningful: `blocking` stops a submit, `warning` is shown but does not.
 * A hand-typed price is a warning — it is legitimate and approvers are told about it.
 * An unknown product code is blocking — CS cannot punch it.
 */

import { toNumber, round2, toUsd, fileSize, isNotApplicable } from '../../shared/format.js';
import { visibleHeaderFields, visibleLineColumns, purposeRequirements } from './templates.js';
import { purposeInDivision } from '../../shared/divisions.js';
import { checkAgainstInvoice } from './invoice-check.js';
import { computeChain } from './policy.js';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_REQUEST } from './env.js';

/** Line extension and request totals. Prices are INR; USD is derived for the band only. */
/**
 * Extend the lines and total them, on both bases.
 *
 * Standard cost is extended alongside list price rather than instead of it, because a
 * request needs to show both: the approver is told what it is worth *and* what it costs, and
 * only one of the two decided who they are. It comes from the pinned master row where there
 * is one, so a later cost change cannot rewrite a chain that has already been agreed.
 *
 * A line whose product has no standard cost on file contributes nothing and is counted, so
 * the caller can tell "no cost recorded" from "costs nothing" — the difference between
 * refusing to route and routing on zero.
 */
export function computeTotals(request, fxRate, store = null) {
  let totalInr = 0;
  let standardCostInr = 0;
  let linesWithoutCost = 0;

  const lines = (request.lines || []).map((line) => {
    const qty = toNumber(line.qty);
    const unit = toNumber(line.unit_price_inr);
    const ext = qty === null || unit === null ? null : round2(qty * unit);
    if (ext !== null) totalInr += ext;

    // Pinned snapshot first: what the approvers saw is what it stays.
    const pinned = request.snapshot?.products?.[line.product_code];
    const product = pinned || (store && line.product_code ? store.getProduct(line.product_code) : null);
    const unitCost = toNumber(product?.standard_cost_inr);
    const extCost = qty === null || unitCost === null ? null : round2(qty * unitCost);
    if (extCost !== null) standardCostInr += extCost;
    else if (line.product_code) linesWithoutCost += 1;

    return {
      ...line,
      ext_price_inr: ext,
      standard_cost_inr: unitCost,
      ext_standard_cost_inr: extCost,
    };
  });

  totalInr = round2(totalInr);
  standardCostInr = round2(standardCostInr);
  return {
    lines,
    inr: totalInr,
    usd: fxRate ? toUsd(totalInr, fxRate.rate) : null,
    standard_cost_inr: standardCostInr,
    standard_cost_usd: fxRate ? toUsd(standardCostInr, fxRate.rate) : null,
    lines_without_standard_cost: linesWithoutCost,
    fx_rate_used: fxRate?.rate ?? null,
    fx_date: fxRate?.effective_date ?? null,
    line_count: lines.length,
  };
}

function todoItem(items, item) {
  items.push({ id: `t${items.length + 1}`, severity: 'blocking', ...item });
}

/**
 * Validate a draft in full.
 *
 * @param {object} store
 * @param {object} request  the draft (lines embedded)
 * @param {object} [options] {template, actorRoles}
 * @returns {object} field states, line states, todo list, totals, chain, can_submit
 */
export function validateRequest(store, request, options = {}) {
  const region = request.region;
  const template = options.template
    || store.getTemplate(region, request.request_type || 'NVF', request.template_version)
    || store.getPublishedTemplate(region, request.request_type || 'NVF');

  const purposeConfig = request.purpose ? store.getPurpose(region, request.purpose) : null;
  /*
    What the purpose asks for, read from the *template* rather than the raw seed row.

    They are not the same thing. The template expands `requires_invoice` into the three field
    names it stands for; the seed row still carries the switch. Reading the raw row here meant
    the client revealed the invoice fields and the server never required them, which is the
    quietest possible way for a rule to be half-implemented.
  */
  const requirements = request.purpose ? purposeRequirements(template, request.purpose) : null;
  const fxRate = store.getFxRate(region, 'INR', 'USD');
  const totals = computeTotals(request, fxRate, store);

  const fields = {};
  const todo = [];
  const header = request.header || {};

  // --- purpose ---------------------------------------------------------------
  if (!request.purpose) {
    fields.purpose = { state: 'error', message: 'Pick a purpose to start' };
    todoItem(todo, {
      message: 'Pick a purpose to start',
      fix: 'The purpose decides the order type, the sales office and who approves.',
      field: 'purpose',
      anchor: 'field:purpose',
    });
  } else if (!purposeConfig) {
    fields.purpose = { state: 'error', message: `"${request.purpose}" is not a configured purpose` };
    todoItem(todo, {
      message: `"${request.purpose}" is not a configured purpose`,
      fix: 'Pick a purpose from the list.',
      field: 'purpose',
      anchor: 'field:purpose',
    });
  } else if (!purposeInDivision(purposeConfig, request.division)) {
    /*
      A purpose belongs to one or more divisions, and this one is not among them.

      Checked here rather than in the policy engine, where it used to sit. It has nothing to
      do with routing — the chain is the requester's matrix row whatever the request is for —
      and everything to do with whether the request is coherent: an LSG purpose on a CDG
      request would be punched against the wrong order type and the wrong sales office.
    */
    const declared = (purposeConfig.divisions || [purposeConfig.division]).filter(Boolean);
    const message = `"${request.purpose}" is set up for ${declared.join(' and ')}, not ${request.division}.`;
    fields.purpose = { state: 'error', message };
    todoItem(todo, {
      message,
      fix: 'Pick a purpose from this division, or change who the request is for.',
      field: 'purpose',
      anchor: 'field:purpose',
      code: 'PURPOSE_WRONG_DIVISION',
    });
  } else {
    fields.purpose = { state: 'ok' };
    if (purposeConfig.order_type === 'TBC' || purposeConfig.sales_office === 'TBC') {
      todoItem(todo, {
        severity: 'warning',
        message: `"${request.purpose}" has no confirmed order type or sales office yet`,
        fix: purposeConfig.note || 'Pending RAQA and CS confirmation (checkpoint H1).',
        field: 'purpose',
        anchor: 'field:purpose',
      });
    }
  }

  /*
    On a resubmission, say what changed.

    Asked here rather than at submit, so it lands in the same checklist as everything else
    and the rail can jump to it — a rule enforced only at the last click is a rule people
    meet as a refusal. Not asked on round 1: there is nothing to have changed.

    It is required because the alternative is every approver doing the diff by eye. The app
    computes one too, and the two answer different questions: the diff says what moved, the
    note says why, and an approver deciding whether to read the whole form again needs both.
  */
  if (request.status === 'RETURNED' && !String(request.change_note || '').trim()) {
    fields.change_note = { state: 'error', messageKey: 'validation.changeNoteMissing' };
    todoItem(todo, {
      messageKey: 'validation.changeNoteMissing',
      field: 'change_note',
      anchor: 'field:change_note',
    });
  }

  // --- header fields ---------------------------------------------------------
  const requiredByPurpose = new Set(requirements?.required_fields || []);
  const visibleFields = visibleHeaderFields(template, requirements);

  const hasValue = (key) => {
    const raw = header[key];
    const value = typeof raw === 'string' ? raw.trim() : raw;
    return value !== undefined && value !== null && value !== '';
  };

  // Several fields ask after the same one or two customers; look each up once.
  const customerCache = new Map();
  const customerFor = (code) => {
    const key = String(code || '').trim();
    if (!key) return null;
    if (!customerCache.has(key)) customerCache.set(key, store.getCustomer(key));
    return customerCache.get(key);
  };

  for (const field of visibleFields) {
    const raw = header[field.key];
    const value = typeof raw === 'string' ? raw.trim() : raw;
    let isRequired = field.required === true || requiredByPurpose.has(field.key);
    const label = field.labelKey;

    // Not yet askable: the field this one depends on has not been answered.
    if (field.gatedBy && !hasValue(field.gatedBy)) {
      fields[field.key] = { state: 'pending', gatedBy: field.gatedBy, labelKey: label };
      continue;
    }

    // Filled from a customer the master no longer holds. The customer is what is wrong, and
    // it says so itself (below); reporting its city as missing as well would be noise.
    if (field.provenance && hasValue(field.provenance) && !customerFor(header[field.provenance])) {
      fields[field.key] = { state: 'pending', gatedBy: field.provenance, labelKey: label };
      continue;
    }

    /*
      "Not applicable" is an answer, not a blank.

      Two rules, and they are different. `acceptsNotApplicable` says N/A satisfies this field:
      the point of asking was to make somebody consider the question at the moment they knew
      it, and "there is no case" is a considered answer. `requiredUnlessNotApplicable` waives
      a field entirely when the one it depends on is N/A — there is no date for an invoice
      that does not exist, so demanding one only teaches people to invent one.
    */
    if (field.requiredUnlessNotApplicable && isNotApplicable(header[field.requiredUnlessNotApplicable])) {
      isRequired = false;
    }
    if (field.acceptsNotApplicable && isNotApplicable(value)) {
      fields[field.key] = { state: 'ok', notApplicable: true };
      continue;
    }

    /*
      Required, filled from the customer master, and empty there.

      These fields cannot be typed into — see shared/customer-fields.js — so "City is still
      needed" would send somebody to a box they cannot change. What they can do is choose a
      ship-to whose SAP record is whole, or have this one corrected in SAP, and the message
      says exactly that. The anchor is the customer field, because that is where it is fixed.
    */
    if (isRequired && field.provenance && (value === undefined || value === null || value === '')) {
      const customer = customerFor(header[field.provenance]);
      if (customer) {
        const messageVars = { field: label, account: customer.name || customer.customer_code };
        fields[field.key] = {
          state: 'error', messageKey: 'validation.masterFieldMissing', labelKey: label, messageVars,
        };
        todoItem(todo, {
          messageKey: 'validation.masterFieldMissing',
          messageVars,
          labelKey: label,
          field: field.key,
          anchor: `field:${field.provenance}`,
          code: 'MASTER_FIELD_MISSING',
        });
        continue;
      }
    }

    if (isRequired && (value === undefined || value === null || value === '')) {
      fields[field.key] = { state: 'error', messageKey: 'validation.required', labelKey: label };
      todoItem(todo, {
        messageKey: 'validation.required',
        messageVars: { field: label },
        labelKey: label,
        field: field.key,
        anchor: `field:${field.key}`,
      });
      continue;
    }

    // A customer code has to be one the master holds: every field it fills comes from there.
    if (field.type === 'customer' && value && !customerFor(value)) {
      const messageVars = { code: String(value) };
      fields[field.key] = {
        state: 'error', messageKey: 'validation.customerNotInMaster', labelKey: label, messageVars,
      };
      todoItem(todo, {
        messageKey: 'validation.customerNotInMaster',
        messageVars,
        labelKey: label,
        field: field.key,
        anchor: `field:${field.key}`,
        code: 'CUSTOMER_NOT_IN_MASTER',
      });
      continue;
    }
    if (value && field.maxLength && String(value).length > field.maxLength) {
      fields[field.key] = {
        state: 'error',
        messageKey: 'validation.tooLong',
        labelKey: label,
        messageVars: { field: label, max: field.maxLength },
      };
      todoItem(todo, {
        messageKey: 'validation.tooLong',
        messageVars: { field: label, max: field.maxLength },
        labelKey: label,
        field: field.key,
        anchor: `field:${field.key}`,
      });
      continue;
    }
    if (field.type === 'date' && value && Number.isNaN(new Date(value).getTime())) {
      fields[field.key] = { state: 'error', message: 'That is not a date' };
      todoItem(todo, {
        message: 'That is not a date',
        labelKey: label,
        field: field.key,
        anchor: `field:${field.key}`,
      });
      continue;
    }
    fields[field.key] = value ? { state: 'ok' } : { state: 'empty' };
  }

  // Provenance: which header values came from a master record rather than typing.
  const provenance = request.provenance || {};
  for (const [key, source] of Object.entries(provenance)) {
    if (fields[key]) fields[key] = { ...fields[key], provenance: source };
  }

  // --- lines -----------------------------------------------------------------
  const lineColumns = visibleLineColumns(template, requirements);
  const requiredLineFields = new Set(requirements?.line_fields || []);
  const lineStates = [];

  if (!(request.lines || []).length) {
    todoItem(todo, {
      messageKey: 'validation.requiredLines',
      message: 'Add at least one item',
      fix: 'Add the products this request covers.',
      anchor: 'lines',
    });
  }

  totals.lines.forEach((line, index) => {
    const n = index + 1;
    const state = { index, id: line.id, fields: {}, valid: true, badges: [] };
    const attrs = line.line_attrs || {};

    const code = String(line.product_code || '').trim();
    if (!code) {
      state.fields.product_code = { state: 'error' };
      state.valid = false;
      todoItem(todo, {
        messageKey: 'validation.lineNoProduct',
        messageVars: { n },
        lineIndex: index,
        field: 'product_code',
        anchor: `line:${index}:product_code`,
      });
    } else {
      const product = store.getProduct(code);
      if (!product) {
        state.fields.product_code = { state: 'error' };
        state.valid = false;
        todoItem(todo, {
          messageKey: 'validation.unknownProduct',
          messageVars: { n, code },
          fixKey: 'validation.unknownProductFix',
          lineIndex: index,
          field: 'product_code',
          anchor: `line:${index}:product_code`,
        });
      } else {
        state.fields.product_code = { state: 'ok' };

        /*
          Lot/batch is not validated against anything, on purpose.

          It used to be: a product with lots on file had to have one of them picked. The
          business has since said the premise was wrong — lot numbers come off inventory that
          turns over every fifteen days, so no master file can hold them, and the person
          typing is reading the box in front of them. Checking their answer against a stale
          list could only ever reject a correct one.

          Required-ness is left to the purpose, through `line_fields`, the same as any other
          line attribute. NIB asks for a lot; nothing else does.
        */
        if (product.status !== 'ACTIVE') {
          state.badges.push('DEACTIVATED');
          todoItem(todo, {
            severity: 'warning',
            message: `Item ${n}: ${code} is deactivated in the master list`,
            fix: 'Approvers and CS will see this flag.',
            lineIndex: index,
            field: 'product_code',
            anchor: `line:${index}:product_code`,
          });
        } else {
          state.badges.push('MASTER_VERIFIED');
        }
      }
    }

    if (!String(line.description || '').trim()) {
      state.fields.description = { state: 'error' };
      state.valid = false;
      todoItem(todo, {
        messageKey: 'validation.lineIncomplete',
        messageVars: { n, field: 'request.description' },
        lineIndex: index,
        field: 'description',
        anchor: `line:${index}:description`,
      });
    } else {
      state.fields.description = { state: 'ok' };
    }

    const qty = toNumber(line.qty);
    if (qty === null) {
      state.fields.qty = { state: 'error' };
      state.valid = false;
      todoItem(todo, {
        messageKey: 'validation.lineIncomplete',
        messageVars: { n, field: 'request.quantity' },
        lineIndex: index,
        field: 'qty',
        anchor: `line:${index}:qty`,
      });
    } else if (qty <= 0) {
      state.fields.qty = { state: 'error' };
      state.valid = false;
      todoItem(todo, {
        messageKey: 'validation.mustBePositive',
        messageVars: { field: `Item ${n} quantity` },
        lineIndex: index,
        field: 'qty',
        anchor: `line:${index}:qty`,
      });
    } else {
      state.fields.qty = { state: 'ok' };
    }

    const price = toNumber(line.unit_price_inr);
    if (price === null) {
      state.fields.unit_price_inr = { state: 'error' };
      state.valid = false;
      todoItem(todo, {
        messageKey: 'validation.priceMissing',
        messageVars: { n },
        fixKey: 'validation.priceMissingFix',
        lineIndex: index,
        field: 'unit_price_inr',
        anchor: `line:${index}:unit_price_inr`,
      });
    } else if (price < 0) {
      state.fields.unit_price_inr = { state: 'error' };
      state.valid = false;
      todoItem(todo, {
        messageKey: 'validation.mustBePositive',
        messageVars: { field: `Item ${n} price` },
        lineIndex: index,
        field: 'unit_price_inr',
        anchor: `line:${index}:unit_price_inr`,
      });
    } else {
      state.fields.unit_price_inr = { state: 'ok', provenance: line.price_source };
      if (line.price_source === 'USER') state.badges.push('USER_PRICE');
    }

    // Purpose-driven line attributes, e.g. lot/mfg/expiry for Registration Evaluation.
    for (const key of requiredLineFields) {
      const column = lineColumns.find((c) => c.key === key);
      if (!column) continue;
      const value = attrs[key];
      if (value === undefined || value === null || String(value).trim() === '') {
        state.fields[key] = { state: 'error' };
        state.valid = false;
        todoItem(todo, {
          messageKey: 'validation.lineIncomplete',
          messageVars: { n, field: column.labelKey },
          lineIndex: index,
          field: key,
          anchor: `line:${index}:${key}`,
        });
      } else {
        state.fields[key] = { state: 'ok' };
      }
    }

    if (attrs.mfg_date && attrs.expiry) {
      const mfg = new Date(attrs.mfg_date);
      const exp = new Date(attrs.expiry);
      if (!Number.isNaN(mfg.getTime()) && !Number.isNaN(exp.getTime()) && exp <= mfg) {
        state.fields.expiry = { state: 'error' };
        state.valid = false;
        todoItem(todo, {
          messageKey: 'validation.dateOrder',
          lineIndex: index,
          field: 'expiry',
          anchor: `line:${index}:expiry`,
        });
      }
    }

    lineStates.push(state);
  });

  // --- attachments -----------------------------------------------------------
  const attachments = request.attachments || [];
  if (attachments.length > MAX_ATTACHMENTS_PER_REQUEST) {
    todoItem(todo, {
      messageKey: 'validation.attachmentTooMany',
      messageVars: { max: MAX_ATTACHMENTS_PER_REQUEST },
      anchor: 'attachments',
    });
  }
  for (const attachment of attachments) {
    if (attachment.size > MAX_ATTACHMENT_BYTES) {
      todoItem(todo, {
        messageKey: 'validation.attachmentTooLarge',
        messageVars: {
          name: attachment.filename,
          size: fileSize(attachment.size),
          max: fileSize(MAX_ATTACHMENT_BYTES),
        },
        anchor: 'attachments',
      });
    }
  }

  // --- approval chain ---------------------------------------------------------
  const requesterEmail = header.requester_email || request.requester_email || request.created_by;
  const requester = store.findUser(requesterEmail);
  const chain = computeChain(store, {
    region,
    // Pinned on the request at creation, not re-derived: someone who moves between
    // divisions must not silently re-route a request they already submitted.
    division: request.division || 'LSG',
    requester,
    // Who is entering it, which is only the requester when nobody is acting on their
    // behalf. The chain needs both: the requester decides the path, the creator decides
    // whether the first reviewer would be reviewing their own work.
    createdBy: request.created_by || requesterEmail,
    totalInr: totals.inr,
    // The purpose decides which of the two numbers gates the chain. Both are passed so the
    // preview can say which one it used and what the other was.
    standardCostInr: totals.standard_cost_inr,
    linesWithoutStandardCost: totals.lines_without_standard_cost,
  });

  for (const issue of chain.issues) {
    todoItem(todo, {
      severity: issue.severity,
      message: issue.message,
      fix: issue.fix,
      field: issue.field,
      anchor: issue.field ? `field:${issue.field}` : 'chain',
      code: issue.code,
    });
  }

  /*
    What the attached invoice says, against what the request says.

    Warnings, every one of them — see invoice-check.js on why. The point is to put the
    mismatch in front of the requester before four people approve it, which is where it is
    cheap. Nikita's team finding it afterwards is what this whole pass is trying to stop.
  */
  for (const issue of checkAgainstInvoice(store, request, request.invoice)) {
    todoItem(todo, {
      severity: issue.severity,
      message: issue.message,
      fix: issue.fix,
      field: issue.field,
      anchor: issue.anchor || (issue.field ? `field:${issue.field}` : 'attachments'),
      code: issue.code,
    });
  }

  const blocking = todo.filter((item) => item.severity === 'blocking');

  return {
    fields,
    lines: lineStates,
    todo,
    blocking_count: blocking.length,
    warning_count: todo.length - blocking.length,
    totals: {
      inr: totals.inr,
      usd: totals.usd,
      fx_rate_used: totals.fx_rate_used,
      fx_date: totals.fx_date,
      line_count: totals.line_count,
    },
    chain,
    purpose_config: purposeConfig,
    template_version: template?.version ?? null,
    can_submit: blocking.length === 0 && (request.lines || []).length > 0,
  };
}

/**
 * Cheap structural check used before an expensive operation (submit, approve). Callers
 * still run the full validation; this keeps obviously-broken payloads out of the flow.
 */
export function assertSubmittable(validation) {
  return validation.can_submit;
}
