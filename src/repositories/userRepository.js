class UserRepository {
  constructor(db) {
    this.db = db;
  }

  create({ id, name }) {
    this.db.prepare('INSERT INTO users (id, name) VALUES (?, ?)').run(id, name);
    this.db.prepare('INSERT INTO wallets (user_id, withdrawable_balance) VALUES (?, 0)').run(id);
    return this.findById(id);
  }

  findById(id) {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  }

  getWallet(userId) {
    return this.db.prepare('SELECT * FROM wallets WHERE user_id = ?').get(userId);
  }
}

module.exports = UserRepository;
