class SaleRepository {
  constructor(db) {
    this.db = db;
  }

  create({ userId, brand, earning }) {
    const result = this.db
      .prepare('INSERT INTO sales (user_id, brand, earning) VALUES (?, ?, ?)')
      .run(userId, brand, earning);
    return this.findById(result.lastInsertRowid);
  }

  findById(id) {
    return this.db.prepare('SELECT * FROM sales WHERE id = ?').get(id);
  }

  findByUser(userId) {
    return this.db.prepare('SELECT * FROM sales WHERE user_id = ? ORDER BY id').all(userId);
  }

  // Sales that are pending and have never received an advance payout.
  // Optionally scoped to one user (advance job can run globally or per-user).
  findPendingWithoutAdvance(userId = null) {
    if (userId) {
      return this.db
        .prepare(
          `SELECT * FROM sales
           WHERE status = 'pending' AND advance_transferred_at IS NULL AND user_id = ?`
        )
        .all(userId);
    }
    return this.db
      .prepare(
        `SELECT * FROM sales WHERE status = 'pending' AND advance_transferred_at IS NULL`
      )
      .all();
  }

  // Atomically marks a sale as advanced. The WHERE clause re-checks the
  // guard condition inside the UPDATE itself, so even if this function is
  // called twice concurrently for the same sale, only one call will affect
  // a row (changes === 1); the other gets changes === 0 and must skip it.
  // This is what makes the advance job safe to run multiple times.
  markAdvancePaid(saleId, advanceAmount) {
    const result = this.db
      .prepare(
        `UPDATE sales
         SET advance_paid = ?, advance_transferred_at = datetime('now')
         WHERE id = ? AND status = 'pending' AND advance_transferred_at IS NULL`
      )
      .run(advanceAmount, saleId);
    return result.changes === 1;
  }

  // Atomically reconciles a sale. Guards against double-reconciliation the
  // same way markAdvancePaid guards against double-advance.
  reconcile(saleId, newStatus) {
    const result = this.db
      .prepare(
        `UPDATE sales
         SET status = ?, reconciled_at = datetime('now')
         WHERE id = ? AND status = 'pending' AND reconciled_at IS NULL`
      )
      .run(newStatus, saleId);
    return result.changes === 1;
  }
}

module.exports = SaleRepository;
