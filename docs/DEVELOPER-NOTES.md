# Sample Ordering Platform — India

Raise, approve and track non-valued sample orders (NVF). Built to the
`DEV HANDOFF - Sample Ordering Platform.md` in this repository.

**Posture:** a UI-first product with complete manual parity. The assistant is a side
feature and ships off. Approvals also work entirely from email — an approver never has to
open the app. The deterministic core owns every rule.

---

## Running it

```bash
npm install
```

```bash
npm start
```

The app serves on the port printed at startup (8080 unless `PORT` says otherwise). It
hydrates itself from `/seed` on boot, so there is nothing to run first — you land on a
populated demo of six requests: a draft, one in round 2 after the reviewer sent it back, a
rejection, one waiting in the customer-service queue, one customer service has accepted, and
one they sent back after the whole chain had signed it.

```bash
npm test
```

The tests cover the deterministic core, the full request lifecycle including rounds, the
master-data pipeline, the .xlsx reader, colour contrast in both themes, and
ADC compliance. Sixteen of them run against a real PostgreSQL and are skipped without one —
`npm run db:up` first if you want the whole suite.

### Signing in

Sign-in belongs to Azure App Service Easy Auth, which runs in front of the app in
production. Locally there is no Easy Auth, so a development identity stub presents a
seeded user in the same header shape. Use **Viewing as** in the top-right to switch
persona — that is how you walk a request from requester to approver to customer service
as one person.

Personas worth trying:

| Persona | Role | What they see |
|---|---|---|
| Jairaj Ware | Requester | Raise, track, recall |
| Ranbir Barrqushi / Feargal Butala | Approver | The inbox and the decision view |
| MSri Kirstin | Reviewer | The first detailed read: OK to proceed, or send it back |
| Nikita Butala | CSR | The customer-service queue: OK to process, or send it back |
| Aileen Goel | Data steward | Master data, uploads, reconciliation, snapshots |
| Niharika Vohra | Region admin | Configuration, staged then published |
| Shashank Srivastava | Platform admin | Everything |

---

## A five-minute walkthrough

1. **Raise one.** New request → pick **Samples**. Sections appear as the purpose requires
   them; nothing else is on screen. Search a customer to fill the ship-to block (values
   filled from the master carry a ✓ master mark). Add a line — typing a product code fills
   the description and the list price. The checklist rail on the right lists what is still
   missing; each item jumps to the field.
2. **Review and submit.** The review card is exactly what approvers receive. The button
   states the consequence: *Submitting will route to: L1 Ranbir Barrqushi → L2 Feargal Butala →
   …*
3. **Approve from "email".** Mail is not connected, so everything lands in
   **Dev outbox**. Open the approval message — it is the real rendered email — and click
   **Approve**. You will be told the decision belongs to someone else; switch persona to
   that approver and click again. The confirm page is what an approver sees on their
   phone.
4. **Send it back.** As the reviewer or any approver, choose **Send back for edits** with a
   reason. The requester gets it back with its number, writes a note saying what they
   changed, and submits again — and it walks the whole chain a second time. Everyone asked
   in round 2 sees the note and a field-by-field diff before the form, in the app and in the
   mail. Earlier rounds are kept, with their approvals, on the tracker.
5. **Process it.** Once the chain completes, the request appears in the **CS queue**, which
   opens on what the approval matrix assigned to you. Two answers: **OK to process**, which
   ends it in the app and emails everyone involved once, or send it back. There is no SAP
   order number to type — the order is punched in SAP and this app never hears about it.
6. **Sync master data.** Master data → upload a CSV or .xlsx. Read the reconciliation
   before applying: it shows exactly what would be added, updated and deactivated.

---

## How it is put together

```
server.js                    ADC entrypoint: identity helpers, /health, static, routes
shared/                      isomorphic — imported by Node *and* fetched by the browser
  status-map.js              every status: glyph + colour + label, in one place
  format.js                  every number, currency and date
  copy.js                    every user-facing string
server/
  core/                      the deterministic core — no HTTP, no DOM
  repos/                     MemoryRepo today, PostgresRepo behind DATABASE_URL
  providers/                 the seams: mail, model, SAP, directory, master source
  mail/                      templates rendered from the same review model as the UI
  routes/                    thin: validate the shape, call core, return
  jobs/                      in-process reminder and freshness sweeps
public/                      vanilla ES modules, hash routing, no build step
scripts/                     seed, snapshot, package, migrate-pg
tests/                       node:test
```

Four ideas carry most of the weight:

**One validation path.** The UI, the email action links and (later) the assistant all call
`server/core/requests.js`. Approving from a phone runs the same code as approving in the
app — same validation, same state machine, same audit, same notifications. That is what
makes email approval trustworthy rather than a shortcut.

**One description of a request.** `server/core/review.js` builds a review model. The
review card, the tracker, the approval email and the print view all render *that*. An
approver deciding from their inbox sees exactly what the requester confirmed, because
there is only one layout described once.

**One current round, and history beside it.** `request.steps` is always the round in flight,
so every inbox filter, token, reminder and chain view reads it without knowing rounds exist.
What came before is inert data in `request.rounds` — the steps, and the content those people
actually read, which is what the diff compares against.

**Centralised everything.** One `tokens.css`, one `status-map.js`, one `format.js`, one
`copy.js`. No screen contains a colour, a status definition or a user-facing string, and
`STATUS_GROUPS` is the one place a question like "is this still open?" is answered.

---

## The seams

Nothing here pretends to work. Each port has a working v1 adapter and a dormant one;
activation is configuration, not code.

| Port | Today | When granted | Blocked on |
|---|---|---|---|
| Mail | **DevOutbox** — rendered, stored, action links live at `/dev/outbox` | Graph `sendMail` | Mailbox + consent (H9) |
| Database | **MemoryRepo** + `/seed` + snapshot export/import | `PostgresRepo` via `DATABASE_URL` | Azure PostgreSQL (H9) |
| Master data | **Manual upload**, full stage → diff → apply → reconcile | OneDrive watcher on the same pipeline | Files.Read consent (H9) |
| SAP (read) | **Stub**, 501 — orders are punched in SAP outside this app | Order/outbound status by PO ref | SAP access, earliest Q4 (H9) |
| Assistant | **Off**, and invisible — no disabled affordances | Azure AI Foundry | Foundry key (H9) |
| Directory | Roles from seeded `users.json`, editable in Admin | Entra groups → roles | Security approval (H9) |

The UI states each of these plainly where it matters — "Orders are punched in SAP outside
this app, and the app does not read them back", "Data is held in memory", "Mail is not
connected".

---

## What is not decided yet

These are configuration gaps, not bugs, and the app surfaces each one where it bites
rather than guessing:

- **Five approver roles have no named person** (Sales support manager, CTS manager,
  Logistics manager, Marketing head, Service head). The five purposes that use them show
  the gap on the purpose picker and cannot be submitted. Fill them in
  **Admin › Purpose roles**. Checkpoints **H1** and **H2**.
- **Orders above $100,000 have no agreed approval path.** The policy engine returns a
  blocking issue naming checkpoint **H2** rather than inventing an approver.
- **The FX rate is a placeholder.** Every request carrying it shows a warning; the
  official source is checkpoint **H2**.
- **The demo-inventory purpose has no confirmed order type or sales office** (H1).
- **The customer sample file contains 16 duplicate customer codes.** The pipeline rejects
  the repeats and reports them rather than silently keeping the last row — worth
  confirming whether the real master has one row per ship-to address (H8).
- **The India CS mailbox address is not set.** Until `CS_MAILBOX` is configured the
  hand-off goes to the seeded CSR users individually.
- **The brand green differs between the handoff and the design system.** `tokens.css`
  uses the handoff's `#007A33` / `#005A26`, because § 9 gives that block to implement
  verbatim. The Acme DS in `Sample Ordering Application Design.zip` anchors on
  `#00A651` with `#008943` for emphasis. The DS's own rule — "green is reserved for
  emphasis and brand anchoring, never for body text" — is why the handoff's darker value
  works here: `#00A651` reaches only 2.6:1 on white and cannot carry a button label.
  One for the design checkpoint (**H7**) to settle; changing it is a one-line edit in
  `tokens.css`, and `tests/contrast.test.js` will say immediately whether the new value
  holds up. Everything else in the palette matches the DS, including its `#C8920A`
  warning tone and the Arial lock.

`npm run seed` prints the current state of all of this.

---

## Deploying

```bash
npm run package
```

Produces `app.zip` without `node_modules`, then verifies `server.js` is at the archive
root and the archive is well-formed. Upload that to ADC.

The constraints ADC enforces are in `CLAUDE.md` and `.cursorrules`, and
`tests/adc.test.js` fails the build if any of them is broken — no auth library, no GUID or
placeholder identity value, no local URLs, `server.js` at the root, the listen call
unmodified, `/health` working. They are invisible when reading the code, which is exactly
why they are tested.

Identifiers are deliberately not UUIDs (`server/core/ids.js`): generated ids end up in
seed and snapshot files, and ADC rejects any upload containing a GUID-shaped string.

---

## Scripts

| Command | What it does |
|---|---|
| `npm start` | Run the app |
| `npm test` | Full suite |
| `npm run seed` | Rebuild the demo state and report it; `-- --out snapshots/demo.json` writes a snapshot |
| `npm run snapshot <file>` | Verify a snapshot actually restores, and summarise it |
| `npm run package` | Build and check `app.zip` |
| `node scripts/migrate-pg.js --print` | Print the PostgreSQL schema |

---

## Notes for whoever picks this up

- `shared/` is fetched by the browser and imported by Node from the same file. No Node
  built-ins, no DOM.
- Screens build DOM with `h()` from `public/js/dom.js`, never HTML strings — user data is
  assigned through `textContent` and can never be parsed as markup. Use `mount()` rather
  than `Node.append()`: raw `append` renders the literal text "false" for a conditional
  child that did not match.
- Validation is entirely server-side. The client renders the answer and never decides.
- `.xlsx` is read by `server/core/xlsx.js` — a dependency-free reader for the subset of
  SpreadsheetML a flat data export uses. It is tested against a workbook written by .NET,
  not by this codebase.
- The reminder scheduler runs in-process. If this is ever scaled beyond one instance,
  every instance would run it — it needs a queue or a leader election at that point.
