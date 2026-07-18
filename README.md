# User Payout Management System

A low-level design + working implementation of an affiliate payout system that:
1. Advances 10% of earnings on every pending sale.
2. Reconciles sales to `approved` / `rejected` and settles the remainder.
3. Enforces one withdrawal per 24 hours.
4. Recovers failed/cancelled/rejected payouts back into the user's balance.

Stack: **Node.js + Express + SQLite (better-sqlite3)**.

---

## 1. Core Idea

Every event that changes how much money a user is owed is written to an
**append-only ledger** (`ledger_entries`). The wallet balance
(`wallets.withdrawable_balance`) is a materialized cache of "sum of all
ledger entries for this user" — kept in sync transactionally, but always
re-derivable and auditable. This gives us a full audit trail for free and
makes every money-movement bug debuggable after the fact.

The two trickiest correctness requirements in the brief are both solved the
same way — a **conditional atomic UPDATE**, not "read, check in app code, then
write":

- *"the same sale must never receive another advance payout, even if the job
  runs multiple times"* → `UPDATE sales SET ... WHERE advance_transferred_at IS NULL`.
  Two concurrent job runs racing on the same row: only one `UPDATE` affects a
  row (`changes === 1`); the other sees `changes === 0` and backs off. No
  distributed lock needed.
- Same pattern for reconciliation (`WHERE reconciled_at IS NULL`) and for
  withdrawal status transitions (`WHERE status = 'initiated'`).

---

## 2. Data Model / ERD

```
 users (1) ───< sales (N)
   │
   ├──< wallets (1:1)
   │
   ├──< withdrawals (N)
   │
   └──< ledger_entries (N)  ── references sale_id (nullable)
                             ── references withdrawal_id (nullable)
```

**users** — `id (PK)`, `name`, `created_at`

**sales** — `id (PK)`, `user_id (FK)`, `brand`, `earning`, `status
[pending|approved|rejected]`, `advance_paid`, `advance_transferred_at`
(NULL until advanced — the idempotency guard), `reconciled_at` (NULL until
reconciled — the double-reconciliation guard), `created_at`

**wallets** — `user_id (PK, FK)`, `withdrawable_balance`, `updated_at`

**withdrawals** — `id (PK)`, `user_id (FK)`, `amount`, `status
[initiated|completed|failed|cancelled|rejected]`, `created_at`, `updated_at`

**ledger_entries** (audit trail, append-only) — `id (PK)`, `user_id (FK)`,
`sale_id (FK, nullable)`, `withdrawal_id (FK, nullable)`, `type
[ADVANCE_PAYOUT|RECONCILIATION_APPROVED|RECONCILIATION_REJECTED|
WITHDRAWAL_DEBIT|WITHDRAWAL_REFUND]`, `amount` (signed), `balance_after`,
`created_at`

Indexes: `sales(user_id, status)`, `sales(status, advance_transferred_at)`
(fast lookup of the advance-payout job's target set), `ledger_entries(user_id,
created_at)`, `withdrawals(user_id, created_at)`.

Full SQL: [`src/db/schema.sql`](src/db/schema.sql).

---

## 3. Class / Module Design

```
repositories/          -- pure data access, one class per table
  userRepository.js
  saleRepository.js
  ledgerRepository.js       (applyEntry() = the only place balance mutates)
  withdrawalRepository.js

services/               -- business rules, depend only on repositories
  advancePayoutService.js   -- Question 1, rule 1
  reconciliationService.js  -- Question 1, rule 2
  withdrawalService.js      -- Question 1 rule 3 + Question 2

routes/index.js          -- thin HTTP layer, translates req/res <-> services
app.js                    -- composition root (dependency injection)
server.js                 -- process entrypoint
```

Each service takes its repository dependencies via constructor injection,
so the whole stack can be tested against an in-memory SQLite DB with zero
mocking (see `tests/scenario.test.js`).

---

## 4. Business Logic

### 4.1 Advance Payout (`AdvancePayoutService.run`)
- Selects sales where `status = 'pending' AND advance_transferred_at IS NULL`.
- For each: `advance = round2(earning * 0.10)`.
- Atomically flips the guard column; only proceeds to credit the ledger if
  the flip succeeded. **Idempotent by construction** — rerunning the job
  (cron misfire, manual retry) is always safe.

### 4.2 Reconciliation (`ReconciliationService.reconcile`)
- Only allowed from `pending`; guarded by `reconciled_at IS NULL`.
- `approved` → credit `earning - advance_paid` (the remainder owed).
- `rejected` → debit `advance_paid` (claw back the advance the user was never
  entitled to). This is allowed to take the ledger contribution for that sale
  negative — the user's *overall* wallet balance is protected because it
  only ever reflects sales that were validly advanced.

### 4.3 Withdrawals + 24h Cooldown (`WithdrawalService.initiate`)
- Defaults to withdrawing the full available balance, or an explicit amount
  bounded by it.
- Cooldown is evaluated against the **most recent withdrawal whose status is
  `initiated` or `completed`** — i.e. a still-live or successful withdrawal.
  A `failed` / `cancelled` / `rejected` withdrawal is deliberately excluded
  from that check (see 4.4), so it never blocks a retry.
- On initiation, the amount is **debited immediately** (`WITHDRAWAL_DEBIT`)
  so the same funds can't be withdrawn twice while a payout is in flight.

### 4.4 Failed Payout Recovery (`WithdrawalService.updateStatus`)
- Simulates a payment-gateway webhook moving a withdrawal out of `initiated`.
- If the new status is `failed` / `cancelled` / `rejected`, the previously
  debited amount is credited back (`WITHDRAWAL_REFUND`), and — because that
  withdrawal no longer counts as "live" — the user can call `initiate` again
  immediately, with no 24h wait.
- Guarded by `WHERE status = 'initiated'` so a webhook delivered twice can't
  double-refund.

---

## 5. API Reference

All bodies/responses are JSON. Base path: `/api`.

| Method | Path | Body | Purpose |
|---|---|---|---|
| POST | `/users` | `{id, name}` | Create a user (+ zero-balance wallet) |
| GET | `/users/:userId/wallet` | – | Current withdrawable balance |
| GET | `/users/:userId/ledger` | – | Full audit trail for the user |
| GET | `/users/:userId/sales` | – | All sales for the user |
| GET | `/users/:userId/withdrawals` | – | All withdrawals for the user |
| POST | `/sales` | `{userId, brand, earning}` | Record a new pending sale |
| POST | `/sales/:saleId/reconcile` | `{status: "approved"\|"rejected"}` | Admin reconciliation |
| POST | `/jobs/advance-payout` | `{userId?}` | Run the advance-payout job (idempotent; omit `userId` to run for all users) |
| POST | `/withdrawals` | `{userId, amount?}` | Initiate a withdrawal (defaults to full balance) |
| PATCH | `/withdrawals/:id/status` | `{status: "completed"\|"failed"\|"cancelled"\|"rejected"}` | Simulated gateway webhook |

Error responses: `{error, code}` with HTTP 400 for business-rule violations
(e.g. `code: "COOLDOWN_ACTIVE"`, `"INSUFFICIENT_BALANCE"`,
`"ALREADY_FINALIZED"`) and 500 for unexpected failures.

---

## 6. Edge Cases Handled

- **Advance job runs twice / concurrently** → second run pays nothing (DB-level guard, not app-level `if`).
- **Reconciliation called twice on the same sale** (double click, retried webhook) → second call throws `ReconciliationError`, no double adjustment.
- **Withdrawal exceeds available balance** → rejected with `INSUFFICIENT_BALANCE` before any row is written.
- **Withdrawal attempted inside the 24h cooldown** → rejected with `COOLDOWN_ACTIVE` and a computed retry-after time.
- **A failed/cancelled/rejected withdrawal does not block the next attempt** — explicitly excluded from the cooldown lookup, and its funds are refunded first.
- **Withdrawal status updated twice** (e.g. webhook redelivery) → second update throws `ALREADY_FINALIZED`, so funds are never refunded twice.
- **Rejected sale after advance** → advance is clawed back via a negative ledger entry, never allowed to silently vanish.
- **Money rounding** — all amounts are rounded to 2 decimals (`round2`) at the point they're written to the ledger, so repeated 10% calculations don't accumulate floating-point drift. *(Production note: for a real money system I'd store amounts as integer paise/cents rather than floats — noted here as a known simplification for this assignment.)*

---

## 7. Design Decisions & Trade-offs

- **SQLite (better-sqlite3) over an in-memory JS object store**: gives real
  schema constraints, indexes, and — most importantly — actual atomic
  `UPDATE ... WHERE` guards, which is the mechanism the whole idempotency
  story rests on. Swapping to Postgres/MySQL later is a small change since
  no ORM lock-in was introduced; the same guarded-UPDATE pattern works
  identically with `SELECT ... FOR UPDATE` if you wanted row locks instead.
- **Ledger table instead of just mutating `wallet.balance`**: costs a bit more
  write I/O per operation, but buys a complete, replayable audit trail —
  essential for anything touching real payouts (disputes, reconciliation of
  reconciliation, support debugging).
- **Debit-on-initiate, refund-on-failure** (rather than debit-on-completion):
  prevents a user from initiating two withdrawals against the same balance
  while the first is still in flight, at the cost of needing the explicit
  recovery flow in Question 2 — which the brief asks for anyway.
- **Cooldown keyed off "live or completed" withdrawals**: this was the one
  genuinely ambiguous rule in the brief. I read "one withdrawal every 24
  hours" together with the Failed Payout Recovery requirement and concluded
  a failed attempt shouldn't cost the user their daily window. An
  alternative, stricter reading (cooldown starts the moment *any* withdrawal
  is initiated, full stop) is a one-line change in
  `findMostRecentBlockingWithdrawal` if that's the intended behavior.
- **No auth/admin-role middleware**: out of scope for an LLD exercise, but
  `POST /sales/:saleId/reconcile` is the obvious place to add an
  admin-only guard in a real deployment.

---

## 8. Running It

```bash
npm install
npm start          # starts the HTTP server on :3000 (data/payouts.db)
npm test           # runs tests/scenario.test.js — reproduces the PDF's
                    # worked example (₹68 reconciliation payout, ₹80
                    # cumulative balance) plus idempotency & cooldown checks
```

### Verifying against the assignment's worked example

`tests/scenario.test.js` reproduces the exact numbers from the PDF: 3 pending
₹40 sales → ₹4 advance each → 1 rejected, 2 approved → reconciliation-time
payout of **₹68** (`-4 + 36 + 36`, matching the PDF exactly), with the
cumulative wallet balance correctly settling at **₹80** (the value of the two
approved sales; the rejected one nets to ₹0 once its advance is clawed back).

---

## 9. Project Structure

```
payout-system/
├── src/
│   ├── db/
│   │   ├── schema.sql
│   │   └── index.js
│   ├── repositories/
│   │   ├── userRepository.js
│   │   ├── saleRepository.js
│   │   ├── ledgerRepository.js
│   │   └── withdrawalRepository.js
│   ├── services/
│   │   ├── advancePayoutService.js
│   │   ├── reconciliationService.js
│   │   └── withdrawalService.js
│   ├── routes/index.js
│   ├── app.js
│   └── server.js
├── tests/
│   └── scenario.test.js
├── package.json
└── README.md
```
