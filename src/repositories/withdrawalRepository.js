class WithdrawalRepository {
  constructor(db) {
    this.db = db;
  }

  create({ userId, amount }) {
    const result = this.db
      .prepare('INSERT INTO withdrawals (user_id, amount) VALUES (?, ?)')
      .run(userId, amount);
    return this.findById(result.lastInsertRowid);
  }

  findById(id) {
    return this.db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(id);
  }

  findByUser(userId) {
    return this.db
      .prepare('SELECT * FROM withdrawals WHERE user_id = ? ORDER BY id')
      .all(userId);
  }

  // The 24h cooldown only counts withdrawals that are still "live"
  // (initiated) or that succeeded (completed). A withdrawal that ended in
  // failed/cancelled/rejected must NOT block the next attempt — see
  // Question 2 (Failed Payout Recovery).
  findMostRecentBlockingWithdrawal(userId) {
    return this.db
      .prepare(
        `SELECT * FROM withdrawals
         WHERE user_id = ? AND status IN ('initiated','completed')
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(userId);
  }

  // Atomic status transition guard: only allow moving out of 'initiated'.
  // Prevents double-processing the same webhook/status update twice.
  updateStatus(id, newStatus) {
    const result = this.db
      .prepare(`UPDATE withdrawals SET status = ?, updated_at = datetime('now') WHERE id = ? AND status = 'initiated'`)
      .run(newStatus, id);
    return result.changes === 1;
  }
}

module.exports = WithdrawalRepository;
