# Hospital ERP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** A complete, separately installable hospital system with demo data.

**Architecture:** One Fastify process serves a JSON API and the built React app. PostgreSQL holds everything; hand-written
modules own the risky workflows and a declarative register engine owns the simple ones. Billing, stock and payroll post to
one general ledger inside the same transaction.

**Tech Stack:** Node 22 (runs TypeScript directly), Fastify 5, PostgreSQL 16 / PGlite, zod, React 19, Vite, TanStack Query.

**Spec:** docs/superpowers/specs/2026-12-28-hospital-erp-design.md

## Global Constraints
- Footer text "Powered by Pizza Technologies" linking to https://pizzatechnologies.dpdns.org on every screen and printout.
- No request to another site at run time. Fonts are bundled.
- Money is integer cents. Times are stored with time zone; "today" is the hospital's day (default Africa/Nairobi).
- No default password outside demo mode; first run asks for the administrator.
- Every endpoint names a permission. Every change writes an audit row; opening a chart writes one too.
- Statutory rates live in settings, not code paths.

## Review Focus
1. Two people dispense the last stock at once: one succeeds, one is told there is not enough. (Task 4)
2. A payment is sent twice after a network drop: one receipt. (Task 3)
3. The date of birth is unknown: an age can be given and is marked as estimated. (Task 2)
4. Work after midnight but before 03:00 Nairobi time counts to the Nairobi day, not the UTC one. (Task 5)
5. A discharged patient returns the same day: a new visit and bill open normally. (Task 5)

## Files
- `server/db/` connection, migrations · `server/core/` auth, permissions, audit, numbering, route helper
- `server/registers/` engine and declarations · `server/modules/` one file per workflow · `server/seed/` base and demo data
- `web/src/ui/` shared parts · `web/src/pages/` screens · `test/` one file per task below

## Tasks

### Task 1: Foundation
Produces `connect(opts): Promise<Db>`, `migrate(db)`, `buildApp(db, opts): FastifyInstance`,
`api(method, path, perm, schema, handler(t: Tx, input, ctx))`, `audit(t, ctx, action, entity, id, detail?, patientId?)`,
`nextNumber(t, key, prefix)`.
- [ ] Tests: first-run setup creates the administrator once and then refuses; wrong password five times locks the account;
      a request without the permission gets 403; audit rows cannot be updated or deleted; a cross-site POST is refused;
      a switched-off department's endpoints answer 404
- [ ] Implement, run `npm test`, commit

### Task 2: Patients, front desk and clinical
Produces `openVisit(t, ctx, input)`, `requireOpenVisit(t, patientId)`, `enqueue(t, ctx, visitId, station)`, `news2(vitals)`.
- [ ] Tests: age in years gives an estimated birth date; the same national ID is refused; overlapping appointments for one
      doctor are refused; NEWS2 published cut-offs; signed notes cannot be edited, only amended; opening a chart is logged
- [ ] Implement, run, commit

### Task 3: Ledger, billing and claims
Produces `post(t, ctx, {memo, lines, source})`, `addCharge(t, ctx, input)`, `voidCharge`, `takePayment`, `invoiceTotals(t, id)`.
- [ ] Tests: an unbalanced entry is refused by the database; receivables in the ledger equal the sum of open bills after
      charges, discount, payment, refund and void; the same request ID gives one receipt; an M-Pesa code cannot be reused;
      paying more than the balance is refused; a short-paid claim moves the rest to the patient or to write-off
- [ ] Implement, run, commit

### Task 4: Orders, laboratory, imaging, pharmacy, stock, blood bank
Produces `placeOrder`, `issueStock(t, ctx, {itemId, storeId, qty})` (earliest expiry first, never expired).
- [ ] Tests: ordering charges the bill; cancelling before work starts removes the charge; results are flagged against the
      range for sex and age, and hidden from the chart until verified; allergy match needs a reason; expired batches are
      skipped; simultaneous dispensing never goes below zero; incompatible blood is refused; stock value equals the ledger
- [ ] Implement, run, commit

### Task 5: Wards, theatre and care registers
Produces `admit`, `transferBed`, `discharge`, `accrueBedDays(t, ctx, admissionId, today)`.
- [ ] Tests: one patient per bed; bed days are charged once per night with a minimum of one; discharge sends the bed for
      cleaning; same-day return works; Nairobi day boundary; a dialysis session charges the open bill
- [ ] Implement, run, commit

### Task 6: People, purchasing, reports, settings
Produces `payslip(gross, rates)`, report endpoints, role and user management.
- [ ] Tests: KSh 50,000 and KSh 200,000 gross payslips match hand-worked figures; payroll posts balanced entries; trial
      balance is zero; MOH counts; the last administrator cannot be removed
- [ ] Implement, run, commit

### Task 7: Demo data
- [ ] Test: the demo loads through the same functions staff use, and ledger, bills and stock agree afterwards

### Task 8: Screens
Shell, sign-in, first-run setup, home, patient chart, queues, all department worklists, registers, billing, reports,
settings, printouts, waiting-room display.
- [ ] Browser check: every screen opens without a console error for every role; the main patient journey works end to end;
      phone width has no sideways scroll; no request leaves the host

### Task 9: Packaging
Dockerfile, Compose file, backup and restore commands, README.
- [ ] Check: the image builds and serves; a backup restores into an empty database
