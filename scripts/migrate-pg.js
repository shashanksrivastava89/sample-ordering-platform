#!/usr/bin/env node
/**
 * PostgreSQL migration — the schema, and the plan for switching to it.
 *
 * Blocked on checkpoint H9 (infrastructure provisions Azure Database for PostgreSQL).
 * This script prints the DDL rather than executing it, because running it needs the `pg`
 * driver and PostgresRepo implemented, and shipping a half-working migration that
 * silently does nothing would be worse than one that says what it is waiting for.
 *
 * The schema below is the ERD in § 4 of the handoff. JSON columns carry the regional
 * fields (header, line_attrs, schema) so adding a field in a new region is a config
 * change rather than a migration.
 */

import { DATABASE_URL } from '../server/core/env.js';

const DDL = `
-- Regions and people -------------------------------------------------------
CREATE TABLE IF NOT EXISTS region (
  code            text PRIMARY KEY,
  name            text NOT NULL,
  currency        text NOT NULL,
  timezone        text,
  status          text NOT NULL DEFAULT 'ACTIVE'
);

CREATE TABLE IF NOT EXISTS app_user (
  email           text PRIMARY KEY,
  display_name    text NOT NULL,
  function        text,
  theme_pref      text NOT NULL DEFAULT 'system',
  active          boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS user_role (
  email           text REFERENCES app_user(email) ON DELETE CASCADE,
  region          text REFERENCES region(code),
  role            text NOT NULL,
  PRIMARY KEY (email, region, role)
);

-- Regional configuration ---------------------------------------------------
CREATE TABLE IF NOT EXISTS purpose_config (
  region          text REFERENCES region(code),
  purpose         text NOT NULL,
  order_type      text,
  sales_office    text,
  approver_roles  jsonb NOT NULL DEFAULT '[]',
  required_fields jsonb NOT NULL DEFAULT '[]',
  line_fields     jsonb NOT NULL DEFAULT '[]',
  note            text,
  PRIMARY KEY (region, purpose)
);

CREATE TABLE IF NOT EXISTS purpose_role (
  region             text REFERENCES region(code),
  role               text NOT NULL,
  label              text,
  assignee_email     text REFERENCES app_user(email),
  confirmed          boolean NOT NULL DEFAULT false,
  pending_checkpoint text,
  note               text,
  PRIMARY KEY (region, role)
);

CREATE TABLE IF NOT EXISTS approval_matrix_row (
  region             text REFERENCES region(code),
  grp                text,
  sub_group          text,
  region_zone        text,
  requester          text NOT NULL,
  l1_sales_manager   text,
  l2_divisional_head text,
  l3_director        text,
  l3_fin_partner     text,
  PRIMARY KEY (region, requester)
);

CREATE TABLE IF NOT EXISTS fx_rate (
  region          text REFERENCES region(code),
  pair            text NOT NULL,
  rate            numeric(18,8) NOT NULL,
  effective_date  date NOT NULL,
  source          text,
  PRIMARY KEY (region, pair, effective_date)
);

CREATE TABLE IF NOT EXISTS number_series (
  region          text REFERENCES region(code),
  type            text NOT NULL,
  pattern         text NOT NULL,
  next_seq        integer NOT NULL DEFAULT 1,
  year            integer NOT NULL,
  PRIMARY KEY (region, type)
);

CREATE TABLE IF NOT EXISTS feature_flag (
  region          text REFERENCES region(code),
  key             text NOT NULL,
  label           text,
  value           jsonb NOT NULL,
  locked          boolean NOT NULL DEFAULT false,
  locked_reason   text,
  description     text,
  PRIMARY KEY (region, key)
);

CREATE TABLE IF NOT EXISTS form_template (
  region          text REFERENCES region(code),
  request_type    text NOT NULL,
  version         integer NOT NULL,
  status          text NOT NULL,
  schema          jsonb NOT NULL,
  published_at    timestamptz,
  PRIMARY KEY (region, request_type, version)
);

-- Master data --------------------------------------------------------------
CREATE TABLE IF NOT EXISTS master_product (
  product_code    text PRIMARY KEY,
  description     text NOT NULL,
  division        text,
  category        text,
  list_price_inr  numeric(18,2),
  status          text NOT NULL DEFAULT 'ACTIVE',
  source_sync     text,
  synced_at       timestamptz
);
CREATE INDEX IF NOT EXISTS master_product_search
  ON master_product USING gin (to_tsvector('simple', product_code || ' ' || description));

CREATE TABLE IF NOT EXISTS master_customer (
  customer_code   text PRIMARY KEY,
  name            text NOT NULL,
  address         jsonb NOT NULL DEFAULT '{}',
  kind            text,
  gst             text,
  pan             text,
  classification  text,
  status          text NOT NULL DEFAULT 'ACTIVE',
  source_sync     text,
  synced_at       timestamptz
);
CREATE INDEX IF NOT EXISTS master_customer_search
  ON master_customer USING gin (to_tsvector('simple', customer_code || ' ' || name));

CREATE TABLE IF NOT EXISTS sync_source (
  id              text PRIMARY KEY,
  region          text REFERENCES region(code),
  dataset         text NOT NULL,
  name            text,
  authority       text NOT NULL DEFAULT 'EXTERNAL_EXCEL',
  location        text,
  mapping         jsonb NOT NULL,
  key_field       text NOT NULL,
  required        jsonb NOT NULL DEFAULT '[]',
  schedule        text
);

CREATE TABLE IF NOT EXISTS sync_run (
  id              text PRIMARY KEY,
  source          text REFERENCES sync_source(id),
  region          text,
  dataset         text,
  filename        text,
  status          text NOT NULL,
  stats           jsonb NOT NULL DEFAULT '{}',
  note            text,
  error           text,
  at              timestamptz NOT NULL DEFAULT now(),
  by_email        text,
  applied_at      timestamptz,
  applied_by      text
);

CREATE TABLE IF NOT EXISTS staging_row (
  run             text REFERENCES sync_run(id) ON DELETE CASCADE,
  row_no          integer,
  key             text,
  raw             jsonb,
  record          jsonb,
  outcome         text NOT NULL,
  message         text
);
CREATE INDEX IF NOT EXISTS staging_row_run ON staging_row (run, outcome);

-- Requests -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS request (
  id                text PRIMARY KEY,
  ref_no            text UNIQUE,
  region            text REFERENCES region(code),
  request_type      text NOT NULL,
  template_version  integer NOT NULL,
  purpose           text,
  requester_email   text REFERENCES app_user(email),
  created_by        text REFERENCES app_user(email),
  status            text NOT NULL,
  header            jsonb NOT NULL DEFAULT '{}',
  provenance        jsonb NOT NULL DEFAULT '{}',
  totals            jsonb NOT NULL DEFAULT '{}',
  band              jsonb,
  snapshot          jsonb,
  entry_path        text NOT NULL DEFAULT 'manual',
  reject_reason     text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  submitted_at      timestamptz,
  approved_at       timestamptz,
  rejected_at       timestamptz
);
CREATE INDEX IF NOT EXISTS request_scope ON request (region, status, created_by);
CREATE INDEX IF NOT EXISTS request_requester ON request (requester_email);

CREATE TABLE IF NOT EXISTS request_line (
  id              text PRIMARY KEY,
  request_id      text REFERENCES request(id) ON DELETE CASCADE,
  seq             integer NOT NULL,
  product_code    text,
  description     text,
  qty             numeric(18,3),
  unit_price_inr  numeric(18,2),
  ext_price_inr   numeric(18,2),
  line_attrs      jsonb NOT NULL DEFAULT '{}',
  price_source    text NOT NULL DEFAULT 'USER'
);
CREATE INDEX IF NOT EXISTS request_line_request ON request_line (request_id, seq);

CREATE TABLE IF NOT EXISTS approval_step (
  id              text PRIMARY KEY,
  request_id      text REFERENCES request(id) ON DELETE CASCADE,
  seq             integer NOT NULL,
  level_code      text NOT NULL,
  title           text NOT NULL,
  assignee_email  text REFERENCES app_user(email),
  source          text NOT NULL,
  status          text NOT NULL,
  provisional     boolean NOT NULL DEFAULT false,
  skipped_reason  text,
  comment         text,
  assigned_at     timestamptz,
  acted_at        timestamptz,
  acted_by        text,
  acted_via       text,
  reminded_at     timestamptz,
  reminder_count  integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS approval_step_inbox ON approval_step (assignee_email, status);

-- Action tokens are hashed at rest and a step may hold several live at once (the
-- original mail and any reminders), so this is a child table, not a column.
CREATE TABLE IF NOT EXISTS action_token (
  hash            text PRIMARY KEY,
  step_id         text REFERENCES approval_step(id) ON DELETE CASCADE,
  content_hash    text NOT NULL,
  issued_at       timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS action_token_step ON action_token (step_id);

CREATE TABLE IF NOT EXISTS attachment (
  id              text PRIMARY KEY,
  request_id      text REFERENCES request(id) ON DELETE CASCADE,
  filename        text NOT NULL,
  content_type    text,
  size            integer NOT NULL,
  -- MemoryRepo keeps bytes inline; here they move to blob storage and this holds the ref.
  storage_ref     text,
  content         bytea,
  added_at        timestamptz NOT NULL DEFAULT now(),
  added_by        text
);

CREATE TABLE IF NOT EXISTS closure (
  request_id        text PRIMARY KEY REFERENCES request(id) ON DELETE CASCADE,
  sap_so            text,
  awb               text,
  invoice_no        text,
  source            text NOT NULL DEFAULT 'MANUAL',
  processed_at      timestamptz,
  processed_by      text,
  supplied_at       timestamptz,
  closed_at         timestamptz,
  closed_by         text
);

CREATE TABLE IF NOT EXISTS mail_message (
  id              text PRIMARY KEY,
  request_id      text REFERENCES request(id) ON DELETE CASCADE,
  region          text,
  to_address      text NOT NULL,
  to_name         text,
  subject         text NOT NULL,
  template        text NOT NULL,
  data            jsonb,
  html            text,
  status          text NOT NULL,
  error           text,
  action_url      text,
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mail_message_request ON mail_message (request_id, at DESC);

CREATE TABLE IF NOT EXISTS audit_event (
  id              text PRIMARY KEY,
  region          text,
  actor           text NOT NULL,
  actor_name      text,
  entity          text NOT NULL,
  entity_id       text NOT NULL,
  action          text NOT NULL,
  before          jsonb,
  after           jsonb,
  detail          text,
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_event_entity ON audit_event (entity, entity_id, at DESC);
`;

const args = process.argv.slice(2);

if (args.includes('--print') || !DATABASE_URL) {
  if (!DATABASE_URL && !args.includes('--print')) {
    console.error(
      '\nDATABASE_URL is not set, so there is nothing to migrate.\n' +
      'Provisioning Azure Database for PostgreSQL is checkpoint H9.\n' +
      'Printing the schema instead — pass --print to silence this notice.\n'
    );
  }
  console.log(DDL);
  process.exit(0);
}

console.error(
  '\nDATABASE_URL is set, but this migration cannot run yet:\n' +
  '  1. Add the `pg` dependency.\n' +
  '  2. Implement PostgresRepo against the MemoryRepo surface\n' +
  '     (server/repos/postgres-repo.js exports REPO_SURFACE, the list of methods).\n' +
  '  3. Re-run this script to apply the schema, then import a snapshot to carry data across.\n' +
  '\nRun with --print to see the DDL.\n'
);
process.exit(1);
