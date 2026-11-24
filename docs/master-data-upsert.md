# Master-data upsert — every scenario, decided

The sync pipeline is the only way product and customer data enters the platform
(ERD § 7). It runs weekly against an analyst's SAP extract that nobody reviews line by
line, so its failure modes are quiet ones: a truncated export that deactivates a
catalogue, a re-run that double-applies, a "duplicate" that is really a second contact
address. This is the decision table the implementation is built from.

Statuses are `ACTIVE | DEACTIVATED`. **Records are never deleted** — live requests
reference them, and a request that cannot render its own lines is not auditable.

---

## 1. Identity

| # | Scenario | Decision |
|---|---|---|
| 1.1 | What identifies a record | Natural key per dataset, declared on `sync_source.key_fields`. Product: `product_code`. Customer: `customer_code` + `kind`. Composite because one SAP code can exist as sold-to and ship-to with different addresses (ERD § 7). |
| 1.2 | Leading zeros (`0009000001`) | Keys are **text, always**. Never parsed as a number, never trimmed of zeros. A key that loses its zeros silently points at a different customer. |
| 1.3 | Surrounding whitespace | Trimmed on both keys and values before comparison. |
| 1.4 | Letter case in keys | Preserved exactly. Compared exactly. SAP codes are case-stable; folding them risks merging two real records. |
| 1.5 | Empty or missing key | Row rejected, reported with its row number. |
| 1.6 | Key present, all other fields empty | Rejected — a bare key is almost always a stray trailing row. |

## 2. Rows that collide on the key

The India customer extract has 150 rows for 134 customers: the export carries **one row
per contact**, so a customer with two email addresses appears twice. Eleven of the
sixteen collisions are byte-identical rows.

| # | Scenario | Decision |
|---|---|---|
| 2.1 | Two rows, same key, identical content | Coalesce silently. Not an error. |
| 2.2 | Two rows, same key, differing only in a **multi-valued** field (`emails`) | Coalesce into one record, collecting the values into a de-duplicated list. This is the real shape of the data. |
| 2.3 | Two rows, same key, conflicting **scalar** field (different city) | Coalesce — first row wins — and attach a `COALESCED` note naming the conflicting fields so the steward can see it in the reconciliation. Rejecting would drop a real customer over a typo. |
| 2.4 | Same key appearing in many separated places in the file | Same as above; collision handling is key-based, not adjacency-based. |

Rejecting collisions outright (the naive reading of "duplicate") threw away 16 real
customer records and reported 16 problems that did not exist.

## 3. Change detection

| # | Scenario | Outcome |
|---|---|---|
| 3.1 | Key not in the store | `ADDED` |
| 3.2 | Key present, mapped business fields differ | `UPDATED` |
| 3.3 | Key present, nothing differs | `UNCHANGED` — **no write**. A re-run of an unchanged file must touch nothing. |
| 3.4 | Key present but `DEACTIVATED`, reappears in the file | `REACTIVATED` — its own outcome, not folded into `UPDATED`. A record coming back from the dead is exactly what a steward needs to see. |
| 3.5 | `ACTIVE` record absent from a FULL extract | `DEACTIVATED` |
| 3.6 | `DEACTIVATED` record absent from a FULL extract | Nothing. Reporting it again every week would bury the real changes. |
| 3.7 | Comparison fields | Only mapped business fields. `synced_at`, `source_sync` and `status` are bookkeeping and never make a row look changed. |

## 4. Extract modes

| # | Scenario | Decision |
|---|---|---|
| 4.1 | `FULL` (default) | The file is the whole truth; absent actives are deactivated. |
| 4.2 | `DELTA` | The file carries only changes. Absent records are **untouched**. |
| 4.3 | `DELTA` with an operation column (`_op` = `I`/`U`/`D`, or `X` in a deletion-marker column) | `D` deactivates that key. Anything else upserts. |
| 4.4 | A `FULL` file that would deactivate more than 20% of active records | Staged as normal, but the run is flagged `NEEDS_REVIEW` with the count stated plainly. A truncated or half-written export is the most likely cause and it must not be a one-click apply. |
| 4.5 | A `FULL` file with zero readable rows | Run fails. Never interpreted as "deactivate everything". |

## 5. Values

| # | Scenario | Decision |
|---|---|---|
| 5.1 | Number with thousands separators (`1,234.56`) | Accepted. |
| 5.2 | Unparseable number | Row rejected, naming the column and the offending value. |
| 5.3 | Empty string vs absent column | Both normalise to `null`. |
| 5.4 | Column present in the file but not mapped | Ignored, and listed on the run so the steward can see what was not read. |
| 5.5 | Mapped column missing from the file | If required: the run **fails as a whole**, naming the column and its accepted aliases. If optional: the field is null. |
| 5.6 | Header aliases | Each target field lists accepted headers, so the real export works unchanged. |

## 6. Applying

| # | Scenario | Decision |
|---|---|---|
| 6.1 | Staging | Writes nothing. A staged run is a proposal plus a reconciliation report. |
| 6.2 | Apply | **Atomic.** Either every change lands or none does (ERD § 7: "failures never partially apply"). Postgres uses one transaction; MemoryRepo builds the whole change set and swaps it in, so a mid-apply throw cannot leave half a catalogue. |
| 6.3 | Two applies at once | Serialised. Postgres takes a transaction-scoped advisory lock per dataset; the second waits, then re-checks the run status and refuses if the first already applied it. |
| 6.4 | Applying an already-applied run | Refused. |
| 6.5 | Applying a failed or discarded run | Refused. |
| 6.6 | Discarding an applied run | Refused. |
| 6.7 | Re-uploading a byte-identical file | Detected by content checksum and short-circuited to `NO_CHANGE` with the previous run referenced (ERD § 7: "checksum to skip unchanged files"). |

## 7. Live requests

| # | Scenario | Decision |
|---|---|---|
| 7.1 | A submitted request references a product whose price later changes | Unaffected. Master rows are pinned into `request.snapshot` at submit. |
| 7.2 | A draft references a product that this run deactivates | The draft still validates, with a warning naming the product. Blocking would strand work the requester cannot fix. |
| 7.3 | Adding a **new** line for a deactivated product | Not offered — lookups exclude inactive records — and rejected server-side if typed by hand. |
| 7.4 | A record is deactivated and later reactivated | The same row, status flipped. Its identity, and every reference to it, survives. |

## 8. Source of truth

| # | Scenario | Decision |
|---|---|---|
| 8.1 | `authority = EXTERNAL_EXCEL` (launch default) | Records are a read model. In-app edits refused; only sync runs write. |
| 8.2 | `authority = PLATFORM` | In-app CRUD for stewards, audited. Uploads refused, so a sync cannot silently overwrite hand-made edits. |
| 8.3 | Switching authority with a run still staged | Allowed. The staged run can be discarded but not applied while authority is `PLATFORM`. |
| 8.4 | Switching authority at all | Typed confirmation, audited. It changes who may edit master data everywhere in the product. |

---

## Coverage

Every row above is exercised by `tests/upsert.test.js`, and the same suite runs against
both `MemoryRepo` and `PostgresRepo` via `tests/repo-contract.test.js` — the two adapters
have to agree, or the seam is a lie.
