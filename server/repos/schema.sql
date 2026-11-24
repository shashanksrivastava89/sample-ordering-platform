-- Sample Ordering Platform — Postgres schema.
--
-- Shaped by one decision: the application reads through a synchronous repository port with
-- 229 call sites, so PostgresRepo keeps an in-memory projection for reads and writes
-- through to here. That makes this the durable record, not a cache of one — every write
-- lands in a transaction before the HTTP response returns, and a cold start rebuilds the
-- projection from these tables alone.
--
-- Two consequences show up in the design:
--
--   * Documents stay documents. A request owns its lines, steps and attachments; they are
--     never queried independently of it, they are versioned and snapshotted as a unit, and
--     splitting them into child tables would buy joins nobody needs while making the
--     round-trip lossy. They are stored as jsonb on the request row, with the fields that
--     are actually filtered on — status, region, division, requester — lifted into real
--     columns and indexed.
--
--   * Anything that must be correct across processes is a real database object rather than
--     a projected value. The reference number sequence is the one that matters: two
--     instances issuing IN-NVF-2026-0007 is a data-integrity bug, not a performance one, so
--     it is a row updated under a transaction rather than a counter in memory.
--
-- Deactivate, never delete: master rows carry a status and go inactive, because a request
-- submitted last month must still resolve the product it was raised against.

CREATE TABLE IF NOT EXISTS schema_version (
  version      integer PRIMARY KEY,
  applied_at   timestamptz NOT NULL DEFAULT now(),
  description  text NOT NULL
);

-- ---------------------------------------------------------------- reference data
--
-- Configuration that arrives from /seed on first migrate and is edited through Admin
-- afterwards. Small, read constantly, written rarely. Stored as whole documents because
-- the app already treats each as one value — setPurposes replaces the list, setMatrix
-- replaces the matrix — and shredding them into rows would invent an update granularity
-- no caller has.

CREATE TABLE IF NOT EXISTS config_document (
  region       text NOT NULL,
  kind         text NOT NULL,          -- purposes | regions | matrix | divisions | ...
  document     jsonb NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (region, kind)
);

CREATE TABLE IF NOT EXISTS app_user (
  email         text PRIMARY KEY,
  display_name  text NOT NULL,
  profile       jsonb NOT NULL,        -- roles[], function, theme_pref, active, ...
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Lower-cased name, for the matrix's name-based lookups. The matrix names people; the
-- platform routes to accounts; this is the join and it is case-insensitive on purpose.
CREATE INDEX IF NOT EXISTS app_user_display_name_idx
  ON app_user (lower(display_name));

-- ---------------------------------------------------------------- master data

CREATE TABLE IF NOT EXISTS master_product (
  product_code    text PRIMARY KEY,
  description     text,
  status          text NOT NULL DEFAULT 'ACTIVE',
  record          jsonb NOT NULL,      -- division, category, list_price_inr, standard_cost_inr
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Search is by code or description. Lot used to feed this index too, back when the product
-- master carried lots; it cannot, because they come off inventory that turns over fortnightly.
CREATE INDEX IF NOT EXISTS master_product_search_idx
  ON master_product USING gin (
    to_tsvector('simple',
      coalesce(product_code, '') || ' ' ||
      coalesce(description, ''))
  );

CREATE TABLE IF NOT EXISTS master_customer (
  customer_code   text NOT NULL,
  -- One SAP code can be both a sold-to and a ship-to with different addresses, so the
  -- partner role is part of the identity rather than an attribute of it.
  kind            text NOT NULL,
  name            text,
  status          text NOT NULL DEFAULT 'ACTIVE',
  record          jsonb NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_code, kind)
);

CREATE INDEX IF NOT EXISTS master_customer_name_idx
  ON master_customer (lower(name));

CREATE TABLE IF NOT EXISTS master_dataset_state (
  dataset      text PRIMARY KEY,       -- PRODUCT | CUSTOMER
  synced_at    timestamptz,
  checksum     text,
  stats        jsonb
);

-- ---------------------------------------------------------------- requests

CREATE TABLE IF NOT EXISTS request (
  id                text PRIMARY KEY,
  ref_no            text UNIQUE,       -- null until submit; unique once issued
  region            text NOT NULL,
  division          text,
  status            text NOT NULL,
  purpose           text,
  requester_email   text,
  created_by        text,
  total_inr         numeric(18,2),
  created_at        timestamptz NOT NULL,
  updated_at        timestamptz NOT NULL,
  submitted_at      timestamptz,
  -- The whole request: header, lines, steps, attachments, snapshot, totals, closure.
  -- Everything above is a duplicate of a field inside here, lifted out to be indexed.
  document          jsonb NOT NULL
);

-- Attachment bytes, deliberately not in request.document.
--
-- The document is read in full to build the in-memory projection at boot and rewritten in
-- full on every save, so carrying a 50 MB file inside it would cost that on both paths. Here
-- the bytes are fetched by id and only by the two callers that need them: a download, and an
-- outgoing mail small enough to carry one. Base64 rather than bytea because that is the form
-- the app handles end to end, and TOAST compresses it.
CREATE TABLE IF NOT EXISTS request_attachment (
  id           text PRIMARY KEY,
  request_id   text NOT NULL REFERENCES request(id) ON DELETE CASCADE,
  content      text NOT NULL,
  added_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS request_attachment_request_idx ON request_attachment (request_id);

CREATE INDEX IF NOT EXISTS request_status_idx    ON request (region, status);
CREATE INDEX IF NOT EXISTS request_requester_idx ON request (lower(requester_email));
CREATE INDEX IF NOT EXISTS request_created_by_idx ON request (lower(created_by));
CREATE INDEX IF NOT EXISTS request_updated_idx   ON request (updated_at DESC);

-- Who a request is waiting on, and who has acted on it. Derived from document->'steps',
-- kept as a table because "my inbox" and "what I have decided" are the two most frequent
-- queries in the product and neither should scan every request's jsonb.
CREATE TABLE IF NOT EXISTS request_step_index (
  request_id     text NOT NULL REFERENCES request(id) ON DELETE CASCADE,
  seq            integer NOT NULL,
  assignee_email text,
  status         text,
  acted_by       text,
  PRIMARY KEY (request_id, seq)
);

CREATE INDEX IF NOT EXISTS request_step_assignee_idx
  ON request_step_index (lower(assignee_email), status);
CREATE INDEX IF NOT EXISTS request_step_acted_idx
  ON request_step_index (lower(acted_by));

-- Email action tokens, hashed. Indexed separately so resolving a link from an inbox is a
-- primary-key lookup rather than a scan of every open request.
CREATE TABLE IF NOT EXISTS action_token (
  token_hash   text PRIMARY KEY,
  request_id   text NOT NULL REFERENCES request(id) ON DELETE CASCADE,
  seq          integer NOT NULL,
  issued_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- history

CREATE TABLE IF NOT EXISTS audit_event (
  id          text PRIMARY KEY,
  region      text,
  entity      text NOT NULL,
  entity_id   text,
  action      text NOT NULL,
  actor       text,
  actor_name  text,
  at          timestamptz NOT NULL,
  before_doc  jsonb,
  after_doc   jsonb,
  detail      text
);

CREATE INDEX IF NOT EXISTS audit_entity_idx ON audit_event (entity_id, at DESC);
CREATE INDEX IF NOT EXISTS audit_region_idx ON audit_event (region, at DESC);

CREATE TABLE IF NOT EXISTS mail_message (
  id           text PRIMARY KEY,
  request_id   text,
  region       text,
  template     text,
  to_address   text,
  subject      text,
  status       text,
  at           timestamptz NOT NULL,
  document     jsonb NOT NULL         -- html, text, action_url, attachments metadata
);

CREATE INDEX IF NOT EXISTS mail_request_idx ON mail_message (request_id, at DESC);

-- ---------------------------------------------------------------- numbering
--
-- Not a Postgres SEQUENCE: the reference format resets per year and per region
-- (IN-NVF-2026-0001), and a sequence cannot express that without one sequence per bucket
-- created at runtime. A row updated with UPDATE ... RETURNING under the row lock gives the
-- same guarantee — no two callers can read the same value — while keeping the reset rule
-- in one readable place.

CREATE TABLE IF NOT EXISTS number_series (
  region       text NOT NULL,
  type         text NOT NULL,          -- NVF
  year         integer NOT NULL,
  pattern      text NOT NULL,          -- {region}-{type}-{year}-{seq:4}
  next_seq     integer NOT NULL DEFAULT 1,
  PRIMARY KEY (region, type, year)
);

-- ---------------------------------------------------------------- sync + staging

CREATE TABLE IF NOT EXISTS sync_run (
  id          text PRIMARY KEY,
  region      text,
  dataset     text,
  status      text,
  started_at  timestamptz NOT NULL,
  document    jsonb NOT NULL          -- staged rows, diff, stats, reconciliation
);

CREATE INDEX IF NOT EXISTS sync_run_started_idx ON sync_run (started_at DESC);

CREATE TABLE IF NOT EXISTS staged_config (
  region      text PRIMARY KEY,
  document    jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
