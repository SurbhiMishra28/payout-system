class LedgerRepository {
  constructor(db) {
    this.db = db;
  }

  // Applies a signed amount to a user's wallet and writes an audit entry,
  // atomically, in one transaction. Returns the new balance.
  // amount > 0 => credit, amount < 0 => debit.
  applyEntry({ userId, saleId = null, withdrawalId = null, type, amount }) {
    const txn = this.db.transaction(() => {
      const wallet = this.db.prepare('SELECT * FROM wallets WHERE user_id = ?').get(userId);
      if (!wallet) throw new Error(`No wallet for user ${userId}`);

      const newBalance = round2(wallet.withdrawable_balance + amount);

      this.db
        .prepare(`UPDATE wallets SET withdrawable_balance = ?, updated_at = datetime('now') WHERE user_id = ?`)
        .run(newBalance, userId);

      this.db
        .prepare(
          `INSERT INTO ledger_entries (user_id, sale_id, withdrawal_id, type, amount, balance_after)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(userId, saleId, withdrawalId, type, round2(amount), newBalance);

      return newBalance;
    });

    return txn();
  }

  findByUser(userId) {
    return this.db
      .prepare('SELECT * FROM ledger_entries WHERE user_id = ? ORDER BY id')
      .all(userId);
  }
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

module.exports = LedgerRepository;
module.exports.round2 = round2;
