-- =====================================================================
-- User Payout Management System — Schema
-- =====================================================================

CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per user holding their current withdrawable balance.
-- Kept as a materialized value (derived from ledger_entries) for O(1) reads.
CREATE TABLE IF NOT EXISTS wallets (
  user_id               TEXT PRIMARY KEY REFERENCES users(id),
  withdrawable_balance  REAL NOT NULL DEFAULT 0,
  updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sales (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id                 TEXT NOT NULL REFERENCES users(id),
  brand                   TEXT NOT NULL,
  earning                 REAL NOT NULL CHECK (earning >= 0),
  status                  TEXT NOT NULL CHECK (status IN ('pending','approved','rejected')) DEFAULT 'pending',
  advance_paid            REAL NOT NULL DEFAULT 0,        -- amount already advanced (0 or 10% of earning)
  advance_transferred_at  TEXT,                            -- NULL until advance job pays it out; guards double-advance
  reconciled_at           TEXT,                            -- NULL until admin reconciles; guards double-reconciliation
  created_at              TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sales_user_status ON sales(user_id, status);
CREATE INDEX IF NOT EXISTS idx_sales_advance_pending
  ON sales(status, advance_transferred_at);

-- Append-only audit trail. Every balance-affecting event is recorded here.
-- The wallet.withdrawable_balance is always reconstructible by summing this table.
CREATE TABLE IF NOT EXISTS ledger_entries (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       TEXT NOT NULL REFERENCES users(id),
  sale_id       INTEGER REFERENCES sales(id),
  withdrawal_id INTEGER REFERENCES withdrawals(id),
  type          TEXT NOT NULL CHECK (type IN (
                  'ADVANCE_PAYOUT',
                  'RECONCILIATION_APPROVED',
                  'RECONCILIATION_REJECTED',
                  'WITHDRAWAL_DEBIT',
                  'WITHDRAWAL_REFUND'
                )),
  amount        REAL NOT NULL,          -- signed: +credit, -debit
  balance_after REAL NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ledger_user ON ledger_entries(user_id, created_at);

CREATE TABLE IF NOT EXISTS withdrawals (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL REFERENCES users(id),
  amount      REAL NOT NULL CHECK (amount > 0),
  status      TEXT NOT NULL CHECK (status IN (
                'initiated','completed','failed','cancelled','rejected'
              )) DEFAULT 'initiated',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_withdrawals_user_created ON withdrawals(user_id, created_at);
