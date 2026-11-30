# Sample Ordering Platform

A workflow platform for raising, approving and tracking non-valued sample orders (free product samples sent to customers for evaluation). Approvers can decide safely from the email itself, and every surface renders the same description of a request.

> **About this repository.** Built for a Fortune-500 life-sciences company and running in production there after security review and change-advisory-board (CAB) approval. This public copy is anonymised: the client's name and branding are replaced with "Acme", and every person, customer, product, price, address and identifier in the seed data is synthetic. Credentials and deployment runbooks are removed. Some test fixtures that were exports of real business files were not published, so a few tests fail (see [Tests](#tests)).

## Outcomes in production

| Metric | Value |
|---|---|
| Users | 400+ |
| Orders per day | 2,000+ |

## The problem

Sample orders were raised on a paper-style form and emailed through a multi-level approval chain. Requests stalled in inboxes. Approvers lost context. Customer service checked invoices by eye at the end of a four-approval chain and sent requests back when the details did not match. Then they re-keyed every approved order into SAP. Nobody could see where a request was.

## What it does

- **Request lifecycle with rounds.** A request moves through draft, review, multi-level approval and customer-service acceptance. Anyone in the chain, including customer service after full approval, can send it back. The request keeps its number, the requester fixes it with a change note, and it goes through the chain again as a new round with a diff against what each approver last read.
- **Approval chain from one source.** The division's approval matrix decides the chain, in the sheet's own column order and value bands. Nothing else adds approvers. Gaps (an unnamed role, an order value with no agreed path) are shown as blocking issues instead of guessed.
- **Email-first approvals.** Approvers approve, reject or send back from the email. The link carries a scoped token; Easy Auth still identifies the person.
- **Invoice checks at the start.** For replacements, the app reads the referenced commercial invoice and checks sold-to, ship-to and products against the request before the chain starts, instead of at the end.
- **Master-data pipeline.** Customers and products are imported from Excel exports: parse → coalesce → stage → diff → apply → reconcile. Rows are deactivated, never deleted, and nothing applies until a person confirms.
- **Accessible UI.** Colour contrast is tested in light and dark themes.

## Architecture

```mermaid
flowchart TB
    subgraph Doors["Front doors"]
        UI[Vanilla JS SPA<br/>hash routing, no build step]
        EM[Email action links<br/>scoped, hashed, expiring tokens]
        AS[Assistant panel<br/>off and invisible by default]
    end
    subgraph Server["Express (server.js)"]
        RT[routes/<br/>validate shape, call core]
        CORE[core/<br/>deterministic: policy, state machine,<br/>rounds, review model, validation, audit]
        REV[review.js<br/>one description of a request]
        JOBS[jobs/<br/>reminders, freshness sweeps]
        subgraph Ports["providers/ (ports, each with a dormant adapter)"]
            MAIL[Mail: DevOutbox / Graph]
            MODEL[Model: Disabled / Azure AI Foundry]
            SAP[SAP: stub / live]
            DIR[Directory: seed / Entra]
            MS[Master source: upload / OneDrive]
            INV[Invoice port]
        end
        REPO[repos/<br/>MemoryRepo / PostgresRepo]
    end
    SH[shared/<br/>status map, formats, copy<br/>used by server and browser]
    UI & EM & AS --> RT --> CORE
    CORE --> REV
    REV --> UI & MAIL
    CORE --> REPO --> PG[(PostgreSQL)]
    CORE --> Ports
    JOBS --> CORE
    SH -.-> UI & CORE
```

### Ideas that carry the weight

These come from [`docs/DEVELOPER-NOTES.md`](docs/DEVELOPER-NOTES.md).

- **One validation path.** The UI, the email action links and the future assistant all call `server/core/requests.js`. Approving from a phone runs the same validation, state machine, audit and notifications as approving in the app. That is what makes email approval trustworthy rather than a shortcut.
- **One description of a request.** `server/core/review.js` builds a review model. The review card, the approver's screen, the approval email and the print view all render it, in the block order of the paper form approvers already knew. An approver deciding from their inbox sees exactly what the requester confirmed.
- **One current round, with history beside it.** `request.steps` is always the round in flight, so about forty readers (inbox filters, tokens, reminders, chain views) never need to know rounds exist. Closed rounds are stored as inert data in `request.rounds`, together with the content each approver read, which the diff compares against.
- **Centralised presentation.** One token stylesheet, one status map, one formatter and one copy file. No screen contains a colour, a status definition or a user-facing string.
- **Ports with a working adapter and a dormant one.** Mail, model, SAP, directory and master source each switch adapter by configuration, not code. The UI says plainly what is not connected.

### Email action tokens

`server/core/tokens.js` makes the link in an approver's inbox a scoped credential:

- scoped to one step of one request, so a forwarded link cannot approve anything else
- hashed at rest, so the store never holds a usable secret
- cleared once the step is decided, and expiring after a configured number of days
- bound to a content hash, so a link stops working if the request changed after the email was sent; the approver sees the new version instead
- one token per email, so a reminder does not invalidate the original link

The link only reaches a confirm page. Easy Auth still authenticates the person, and the page checks that the signed-in user is the assignee. The token carries context. It does not replace identity.

## Tech stack

| Layer | Technology |
|---|---|
| Runtime | Node.js 24, Express 4, ES modules |
| Front end | Vanilla JavaScript ES modules, hash routing, no build step; shared isomorphic modules for status, formatting and copy |
| Data | PostgreSQL through `pg` (`PostgresRepo`, `schema.sql`, migration script) or an in-memory repository with snapshot export and import; one repository contract test for both |
| Documents | A dependency-free `.xlsx` reader for matrix and master-data imports; invoice PDF reading by printed-band layout |
| Integrations | Microsoft Graph mail (`GraphMailProvider`), Entra directory, OneDrive master source, SAP port (stub until access is granted) |
| AI | `FoundryModelProvider` port for Azure AI Foundry; ships disabled |
| Identity | Azure App Service Easy Auth with Entra ID |
| Tests | Node's built-in test runner (`node:test`) |
| Delivery | `npm run package` builds a zip without `node_modules` and verifies its layout for the company's internal App Service platform |

The production dependency list is two packages: `express` and `pg`.

## AI design

v1 is deliberately UI-first. The target design ([`ERD - Global Sample Ordering Platform (AI-Native).md`](ERD%20-%20Global%20Sample%20Ordering%20Platform%20(AI-Native).md)) explains why: users expected full manual control from an IT system and did not yet trust agents end to end. The constraints recorded there are:

1. **Full action parity.** Everything the assistant could do must be possible in the UI without it.
2. **The model is a swappable, rate-limited, cost-tracked dependency** behind a port, never a place where business rules live.
3. **The assistant uses the same rails.** It would call the same governed tools and the same deterministic core as the UI and email.

What ships: the `ModelProvider` port with a disabled adapter and an Azure AI Foundry adapter. The assistant appears only when a regional flag is on **and** a model endpoint is configured, so a flag alone never produces a panel that fails on first use. When it is off it is invisible, with no disabled buttons hinting at a missing feature.

What is designed but not built: the agent harness in the target design (orchestrator, versioned skill packs, governed tool layer, transcripts and evals) and a Teams bot front door.

## Security and compliance

- **No authentication library.** Identity comes from App Service Easy Auth headers. A development identity stub is used only locally.
- **Platform rules enforced by tests.** `tests/adc.test.js` fails the build on an auth library, a GUID or placeholder identity value, a localhost URL, a missing `/health`, or a changed listen call. Generated IDs are deliberately not UUID-shaped, because the platform rejects uploads containing them.
- **Policy gaps block instead of guessing.** Missing approvers or an undefined approval path for high-value orders produce named blocking issues.
- **Master data cannot be erased by a bad export.** Deactivate, never delete; stage and confirm before an atomic apply.
- **One audit event per state change** (who, what, before and after). The tracker renders these events directly, so the audit view and the record cannot diverge.

## Running locally (synthetic data)

```bash
npm install
npm start           # http://localhost:8080, seeds itself from /seed
npm test
```

On boot you land on a populated demo built from the synthetic data in `seed/`. `npm run db:up` starts a local PostgreSQL for the database-backed tests. `npm run seed` prints the configuration gaps the app is surfacing.

## Tests

Result on this public copy: 533 passed, 4 failed and 21 cancelled, out of 560 tests.

The failing and cancelled tests need invoice PDF and Excel fixtures that were exports of real business documents and are not published. The suite covers routing, approvals, rounds, email actions over HTTP, the review model, template parity between UI and email, the repository contract, the `.xlsx` reader, invoices, contrast and the platform rules.

## Repository tour

| Path | What is there |
|---|---|
| `server/core/` | Policy engine, state machine, rounds, review model, tokens, validation, audit, master-data sync |
| `server/providers/` | The ports and their adapters |
| `server/mail/` | Email templates rendered from the review model |
| `server/repos/` | Memory and PostgreSQL repositories and the schema |
| `shared/` | Status map, formatting and copy, used by server and browser |
| `public/` | The SPA |
| `docs/` | Developer notes and the master-data upsert design |

## My role

I designed and built this platform end to end, working directly with the business through its requirement checkpoints. I built it with Claude Code and Cursor. My work included the deterministic core and the rounds model, the email-action security design, the invoice reader, the master-data pipeline, and the UI-first AI posture with its dormant model port.

## License

MIT. See [LICENSE](LICENSE). Developer notes are in [`docs/DEVELOPER-NOTES.md`](docs/DEVELOPER-NOTES.md).
