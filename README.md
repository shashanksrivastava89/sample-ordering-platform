# Sample Ordering Platform

A platform for raising, approving and tracking non-valued sample orders: free product samples sent to customers for evaluation. Approvers can act entirely from email.

> **About this repository.** Built for a Fortune-500 life-sciences company and running in production there after security review and change-advisory-board (CAB) approval. This public copy is anonymised: the client's name and branding are replaced with the placeholder "Acme", and every person, customer, product, price, address and identifier in the seed data is synthetic. Internal hostnames, cloud resource names, credentials and deployment runbooks have been removed. Some test fixtures that were exports of real business files were not published, so a few tests are expected to fail (listed under **Tests**).

## Outcomes in production

- **400+ users**
- **2,000+ orders a day**
- Live in production after security review and CAB approval

## The problem

Sample orders were raised on forms and emailed through a multi-level approval chain. Requests stalled in inboxes, approvers lost the context, and customer service re-keyed every approved order into the ERP. Nobody could see where a request was.

## What it does

- **Request lifecycle with rounds.** A request moves through draft, review, multi-level approval and customer-service acceptance. Any step can send it back, which opens a new round with the history kept.
- **Approval matrix.** Approvers are resolved from an imported matrix by division, region, value and product. The matrix is validated on import.
- **Email-first approvals.** Approvers can approve, reject or send back from the email itself, so they never have to open the app.
- **Master-data pipeline.** Customers and products are imported from Excel exports through a built-in .xlsx reader, with validation and diffing.
- **Invoice handling.** Reads the invoice PDF that goes with a return or claim and links it to the request.
- **Accessible UI.** Colour contrast is tested in both light and dark themes, and an optional assistant panel is off by default.

## Architecture

```
Vanilla JS SPA (public/)  ──►  Express (server.js, server/)  ──►  deterministic core (shared/, server/core)
                                     │                                   │
                                     ├─► mail rendering + email actions  └─► PostgreSQL or in-memory store
                                     └─► Easy Auth identity (production) / dev identity stub (local)
```

## Stack

Node.js, Express, PostgreSQL (`pg`), vanilla JavaScript, Node's built-in test runner, Docker Compose, Azure App Service with Entra ID Easy Auth.

## Running locally (synthetic data)

```bash
npm install
npm start           # http://localhost:8080 and seeds itself from /seed
npm test
```

On boot you land on a populated demo built from the synthetic data in `seed/`. `npm run db:up` starts a local PostgreSQL for the database-backed tests.

## Tests

Result on this public copy: 533 passed, 4 failed, 21 cancelled (560 tests)

The failing tests need invoice PDF and Excel fixtures that were exports of real business documents and are not published.

## License

MIT. See [LICENSE](LICENSE). Developer notes are in [`docs/DEVELOPER-NOTES.md`](docs/DEVELOPER-NOTES.md).
