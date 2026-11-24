# ERD v3 — Global Sample Ordering Platform (AI-Native, fully custom)

Engineering guide. Supersedes v2. Dev phase: zero external approvals, one-command local run. Architecture: production-grade, permanent, extensible to more regions/features — nothing is a throwaway prototype. Companions: **BRD/PRD v2.2**, **Claude Design brief v3**.

**Hard constraints (30 Jul):**
1. **No SAP connector.** Not delivered, no access, earliest Q4 and not committed. SAP remains the source of truth, reached only through analyst extract files. Every SAP touchpoint sits behind an adapter port.
2. **No enterprise AI infrastructure.** The Connector Roadmap (ARIA, hubs, shared connectors, enterprise agent surfaces) is a **vision doc** — assume none of it exists or will be delivered. We build the harness, tools, observability and surfaces ourselves. We stay *directionally compatible* (outcome tools, gated actions, per-call observability) so convergence later is cheap.
3. **We do have Azure AI Foundry** for models (Azure OpenAI + catalog). Treat the model as a swappable, rate-limited, cost-tracked dependency — never as a place where business rules live.
4. **UI-first launch posture.** Users expect full manual control from an IT solution and don't yet trust agents end-to-end. The UI must have **complete action parity** (create/edit/submit/approve/track/close/admin without the assistant); the assistant ships as a side feature on the same rails, promoted only as adoption metrics allow (precedent: AI-Based-Resume-Screening — product first, Claude/MCP as progressive enhancement). Consequence: UI and assistant are two clients of one tool layer; assistant prominence is a per-region feature flag; adoption telemetry is a first-class requirement.

---

## 1. Architecture

```
FRONT DOORS (all ours)      Status & Review web UI with built-in chat panel (React)
                            Custom Teams bot (Azure Bot Service → same chat API)
                            Email action links (signed, expiring, confirm-screen gated)
                                     │
AGENT HARNESS (ours)        Orchestrator service: session mgmt, skill loading, tool dispatch,
                            guardrails, transcripts, evals
                            Models via Azure AI Foundry (function calling; provider-abstracted)
                            Skills = versioned playbook packs in-repo (india-nvf, japan-*, reporting)
                                     │  in-process tool dispatch (JSON-schema contracts)
GOVERNED TOOL LAYER         sample_ordering tools (outcome pattern, §3)
                            [seam: can be wrapped as an MCP server later — zero logic change]
                                     │  in-process calls
DETERMINISTIC CORE          Workflow service (modular monolith)
                            request store · template registry · policy engine · state machine
                            notifier/reminders (outbox) · audit (append-only) · exports
                                     │
DATA PLANE                  PostgreSQL (region-scoped) · object storage (attachments, transcripts)
                                     │  MasterDataSource port
UPSTREAM                    ExtractSyncAdapter (PRIMARY): analyst T-code extracts on
                            OneDrive/SharePoint (weekly) → staged → validated → diffed → applied
                            Config ingestion (Excel): approval matrices, templates, purposes
                            [seam: SapAdapter (read/write) — activates only if access is granted]
```

Rules:

- **Deterministic core is the system of record.** Validation, chain resolution, state transitions, identity checks live in core services invoked by tools. The LLM never enforces anything; remove the AI and the UI still drives the same core.
- **One deployable** (API + orchestrator + worker in one process group) for dev; components scale out independently in prod. 12-factor, config via env.
- **Don't force-fit AI:** reminders are cron + templates (agent may *phrase* them); chain resolution, pricing math, validations are pure functions with table-driven tests.
- Stack: TypeScript end-to-end (React SPA; Node API; Azure OpenAI SDK behind a `ModelProvider` interface; Prisma/Drizzle on Postgres; pg-boss jobs). **Postgres non-negotiable.**

## 2. Identity & Governance (before anything else)

- Every front door authenticates the **named user** (OIDC/Entra; dev = header stub with user switcher). The harness passes user context to every tool call. No anonymous/service-account business actions. The Teams bot maps the Teams identity to the platform user.
- Tool-level authorization: each tool declares required role(s) (`REQUESTER|DELEGATE|APPROVER|CSR|DATA_STEWARD|REGION_ADMIN|PLATFORM_ADMIN|AUDITOR`) + region scope; deny by default. Approve/reject verify current-assignee (or super-approver).
- **Self-owned observability** (no ARIA assumed): every tool call and model call logged — caller, args digest, outcome, latency, token usage & cost (per region/per request). Dashboards in the steward/admin console; budget alerts on model spend.
- Agent transcripts stored and linked to requests (audit + "why did the agent do that").
- Prompt-injection posture: attachment text, email bodies, extract-file contents = **data**. Tools re-validate every argument server-side; state-changing tools require a `confirmation_token` minted by `review_request`, honoured only for the same user + draft hash. No silent writes, ever.

## 3. Governed Tool Layer — `sample_ordering` (outcome pattern)

Tools are few, named, owned, with JSON-schema contracts consumed by the harness's function calling today (wrappable as MCP later). Same inventory as v2:

Intake / drafting:
```
start_request(region, request_type?)             -> draft_id + requirements (template fields, mandatory rules)
progress_request(draft_id, patch)                -> validated field states + valid options + unresolved issues
extract_from_document(draft_id, attachment_id)   -> proposed patch (agent-assisted, user-confirmed)
lookup_products(region, query)                   -> SKUs + descriptions + list price  (synced master; as-of date)
lookup_customers(region, query, kind?)           -> customers/ship-tos               (synced master; as-of date)
lookup_batches(region, product)                  -> lots/expiry (feature-flagged; extract-fed if available)
resolve_approval_chain(draft_id)                 -> previewed steps + policy explanation
attach_file(draft_id, file)                      -> attachment_id
review_request(draft_id)                         -> rendered summary + provenance flags + confirmation_token
```
Submission / lifecycle (all gated, identity-bound):
```
submit_request(draft_id, confirmation_token)     -> ref_no; pins template version + master-data snapshot
recall_request(request_id)                        · only before first approval action
approve_step / reject_step / reopen_step(...)     · assignee or super-approver; comment mandatory on reject
csr_mark_processed(request_id, sap_so, awb?, invoice_no?)   · CS records the punched SO#
confirm_supplied(request_id)                      · CS/logistics/requester supply checkpoint
requester_close(request_id)                       · final closure
```
Status / reporting / admin: `get_request`, `list_requests(mine|inbox|csr_queue|all)`, `report_requests` (templated read-only SQL, not freeform), `export_requests`, `upsert_approval_matrix` (Workflow.xlsx as-is, staged diff → publish), `upsert_template` (RAQA change control), `manage_config`, `sync_health`.

Email action links hit the same gated endpoints with signed, expiring tokens → confirm screen → action.

## 4. Agent Harness (ours) & Skills

- **Orchestrator**: stateless service; a session = user + surface + message history + loaded skill. Loop: model call (Foundry, function calling) → tool dispatch → result → model → … with hard caps (max tool calls/turn, max tokens, timeout) and a kill-switch per region.
- **ModelProvider abstraction**: Azure AI Foundry deployment names via env; supports swapping models per task (drafting vs extraction vs reporting) and future providers. All calls logged with cost.
- **Skills** are versioned in-repo packs: system prompt fragments + few-shot exchanges + tool-usage guidance. `india-nvf` teaches NVF vocabulary (purpose-first questioning per TMQ-QR-023, AAL band explanations, FOC justification prompts, NIB specifics); `japan-sample` later; `reporting` maps leadership questions to `report_requests` filters. **Skills contain no rules** — they teach the agent to use tools and explain outcomes.
- **Evals owned by us, in CI**: golden conversations per skill (Monolisa→NIB journey, on-behalf journey, approver decision, hostile-attachment injection suite) scored on tool-call sequences, not prose. Release gate.
- **Degradation mode**: if Foundry is down or over budget, chat surfaces show "assistant unavailable — use the form/review UI"; the deterministic core and UI remain fully operational.

## 5. Deterministic Core

- **Template registry**: JSONB schema per region+type, versioned, publish/rollback; requests pin `template_version`. RAQA (form owner) publishes via staged diffs.
- **Policy engine** (pure, table-driven):
  - `VALUE_BAND` (India AAL): totals INR, bands USD ⇒ `fx_rate` config (rate + effective date recorded). Sales Manager → Divisional Head (< $25k) → Director + Div. Controller/Fin Partner ($25k–$100k of total NVF value); >$100k OPEN.
  - `PURPOSE_STEPS` (India): purpose adds approver roles per the NVF workbook table (Finance co-approver for Samples/Marketing, Logistics Manager, RA/QA Manager, Sales Support/CTS/Commercial/Service combos). Composes with `VALUE_BAND`.
  - `NAMED_CHAIN` (Japan matrix), `COMPOSITE` (concatenate + dedupe).
  - **Generic levels** L1…Ln with regional `title` labels (productization agreement).
- **State machine** (single implementation, exhaustive tests):
```
DRAFT → SUBMITTED → IN_APPROVAL → APPROVED → CS_PROCESSED → SUPPLIED → READY_TO_CLOSE → CLOSED
   ↑        │             │         (CS_PROCESSED/SUPPLIED set manually today via gated tools;
   └─RECALLED             │          auto-verification from SAP is a dormant job — see §7)
                          └→ REJECTED → reopened | edited+resubmitted (new chain)
```
- **Snapshot pinning**: at submit, persist the master-data rows used (product, price + as-of sync date, customer) into `request.snapshot`; approvers and auditors see what the decision was based on.
- **Notifier**: transactional outbox → email/Teams adapters; reminder job (pending > SLA).
- **Audit**: append-only `audit_event` for every mutation incl. config publishes, sync runs and tool calls.

## 6. Data Model (delta from v2)

```
master_product / master_customer / master_price (region-scoped where applicable,
    payload jsonb, natural keys, status ACTIVE|DEACTIVATED, source_sync_id, synced_at)
    -- fed ONLY by the sync pipeline; UI-read-only; deactivate-never-delete
purpose_config(region_id, purpose, order_type, sales_office, bp_code, approver_roles[],
               required_fields[], conditional_rules jsonb)      -- NVF workbook 'Table' sheet
approval_matrix(region_id, group, sub_group, region_zone, requester_profile_id,
                level_users jsonb, version, active)
fx_rate(region_id, from_ccy, to_ccy, rate, effective_date, source)
request(…, snapshot jsonb, closure jsonb{cs_so, awb, invoice_no, supplied_at,
        ready_to_close_at, closed_by})
agent_session / agent_trace(…, model, tokens_in, tokens_out, cost, …)
sync_source(dataset, adapter='EXTRACT_FILE', location, mapping jsonb, schedule, checksum_last)
sync_run(source_id, status, stats{added,updated,deactivated,rejected}, report_key)
staging_row(sync_run_id, row_no, raw jsonb, outcome, message)
outbox(…)   audit_event(…)   config kv (purposes, series, mailboxes, flags) — versioned
```

## 7. Upstream Integration — the Extract-Sync Pipeline (PRIMARY)

This is the heart of the data plane now (no SAP connector):

- **Port**: `MasterDataSource.fetch(dataset) → RawRows`. **Primary adapter**: `ExtractFileAdapter` — reads the analyst's files from a configured OneDrive/SharePoint location (Graph API) or manual upload. xlsx/csv; column mapping per source (`sync_source.mapping`) with aliases and transforms; the shared LSG product list and customer general master files are the reference fixtures; Japan's Excel is a second mapping, not code.
- **No-touch runs**: scheduled (post-Friday refresh) + on-file-change; checksum to skip unchanged files; each run staged → validated → diffed → applied **transactionally**; failures never partially apply.
- **Delta semantics**: upsert by natural key (product code; customer code+kind); rows absent from a FULL extract are **deactivated, never deleted** (live requests reference them). DELTA (in/out-marked) files also supported.
- **Reconciliation report** per run in plain language ("row 14: catalog # 89603 not found — rejected"), emailed to the data steward and visible in the console; **staleness badges** per dataset (last successful run vs schedule) shown to stewards and surfaced as "price as-of" dates on drafts.
- **Dormant SAP seams** (activate only if access granted; no downstream change):
  - `SapReadAdapter` behind the same `MasterDataSource` port (replaces file reads per dataset).
  - `closure_verifier` job: match sales orders by PO field = NVF ref → auto-set CS_PROCESSED/SUPPLIED. Until then these are gated manual tools (`csr_mark_processed`, `confirm_supplied`). **Keep the NVF-ref-in-PO-field convention with CS** so the dormant job works day one.
  - `sap_write.submit_sample_order` outcome tool behind the CS queue.
- Email via SMTP/Graph adapter; Teams via our bot (Bot Framework) — both behind ports.
- **Compliance module** (regional config): PII redaction/masking in reports and exports (e.g. EU), retention windows — enforced in the query/report layer.

## 8. Product UI (full parity — the launch hero) + Assistant surfaces

React SPA consuming the same core API the tools use (never a parallel logic path). **Every action is fully performable manually**; the assistant is an accelerator layered on the same rails.

1. **Request form (first-class, not a fallback)** — generated from the template schema: purpose-first header, master-backed pickers (SKU search with list price + as-of date, ship-to), keyboard-first line grid, inline validation of the known rejection causes, live approval-chain preview, attachments, submit. This is the same `progress_request`/`review_request`/`submit_request` tool chain the assistant uses — one validation path, two clients.
2. **Inline assists inside the form** (feature-flagged, visibly AI, user-accepted): `assist_resolve_sku`, `assist_extract_document` (prefill lines from a filled NVF Excel), `assist_suggest_justification` (FOC-policy-aware wording). Implemented as assist endpoints that *propose patches*; the UI renders them as accept/reject suggestions — they never write directly.
3. **Assistant panel** (collapsible side panel) + **Teams bot**: full conversational drafting into the same review card; degradation banner when the model is unavailable (form unaffected).
4. **My requests / tracker** — timeline, waiting-on + days, closure checkpoints.
5. **Review & confirm** — the review card (web + Teams adaptive card render).
6. **Approver inbox & decision view** — 30-second decision layout.
7. **CS queue** — approved list; mark-processed (SO#, AWB, invoice no.); confirm-supplied.
8. **Steward console** — sync sources, freshness badges, run history, reconciliation reports, model-spend dashboard.
9. **Admin** — config publishes (templates, matrices, purposes, fx rates) with change history; assistant-prominence flags per region.

**Adoption telemetry (first-class):** every submission tagged with its path (manual / inline-assisted / assistant-drafted), per-suggestion accept/reject events, edit-distance between AI draft and confirmed submission, repeat-usage per user. Feeds the promotion gates in BRD §6b. Standard product analytics events, not model logs.

**MCP as progressive enhancement (later):** wrap the tool layer as an MCP server so users who live in Claude/Copilot-class surfaces can work the same rails — the Resume-Screening project is the in-house precedent for this pattern. No v1 dependency.

## 9. Testing & Evals

- Core: table-driven tests for policy engine (band edges, FX dates, purpose steps), state machine, validations (SKU resolution, list-price match, NDP flag, mandatory-by-purpose).
- Sync: fixture-driven tests using the real LSG product list & customer master shapes + Japan Excel mapping; delta/deactivation/reject cases; idempotent re-runs.
- Tools: contract tests (authz, gating, idempotency); prompt-injection suite (hostile attachment/remarks must never trigger unconfirmed mutations).
- Harness: golden conversations in CI (tool-call sequence scoring); cost regression checks.
- e2e: seeded happy paths per region; UI smoke incl. AI-down degradation.

## 10. Dev-Phase Pragmatics (zero approvals, same architecture)

- `docker compose up`: core+orchestrator, web, postgres, mailpit, minio (or local-dir storage). Model access = a single `.env` entry (Foundry endpoint + key) — or a local/stub model for offline dev (canned tool-call scripts) so the repo runs with zero cloud dependencies.
- Seeds: region IN (purpose_config from the NVF workbook, General-AFA matrix from Workflow.xlsx, NIB flow, users for every persona incl. Feargal/Beauden/Andrea/Manus/TeckSing/Raj/Niharika/Aileen), region JP skeleton; master data loaded **through the sync pipeline** from the provided files (dog-food it).
- Feature flags: `batch_feed`, `teams_bot`, `sap_read_adapter` (off), `closure_verifier` (off), `japan_region`.
- Same image deploys later to the container platform (Azure Container Apps fits; nothing may assume more).

## 11. Build Order

1. Core skeleton: compose, migrations, identity stub, region context, audit, template registry, state machine.
2. **Extract-sync pipeline** + master stores + reconciliation report; load India fixtures; freshness badges.
3. Tool layer: draft→review→submit chain with validations (rejection-reason killers).
4. **Product UI: the full request form + tracker** on that tool chain — the launch hero, complete manual parity. Adoption telemetry events from day one.
5. Policy engine (VALUE_BAND w/ FX + PURPOSE_STEPS) + approvals + inbox/decision views + gated actions + email links.
6. Inline assists (propose-patch endpoints) inside the form; then harness + india-nvf skill on Foundry; golden conversation green; assistant side panel.
7. Reminders/outbox, closure checkpoints (manual tools), CS queue, exports & report_requests.
8. Teams bot; steward/admin consoles (incl. prominence flags); observability & model-spend dashboards.
9. Japan seed + japan skill skeleton proving region-2-by-config. Dormant SAP adapters land as stubs with contract tests only. MCP wrapper when/if an external surface asks for it.

Definition of done per increment: deterministic tests + tool contract tests + golden conversation green; nothing ships UI-only or agent-only.
