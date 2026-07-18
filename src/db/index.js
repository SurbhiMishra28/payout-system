const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

function createDb(dbPath = path.join(__dirname, '..', '..', 'data', 'payouts.db')) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  db.exec(schema);

  return db;
}

// In-memory DB factory — used by tests so runs don't collide with each other.
function createInMemoryDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  db.exec(schema);
  return db;
}

module.exports = { createDb, createInMemoryDb };
