const express = require('express');
const { createDb, createInMemoryDb } = require('./db');
const UserRepository = require('./repositories/userRepository');
const SaleRepository = require('./repositories/saleRepository');
const LedgerRepository = require('./repositories/ledgerRepository');
const WithdrawalRepository = require('./repositories/withdrawalRepository');
const AdvancePayoutService = require('./services/advancePayoutService');
const { ReconciliationService } = require('./services/reconciliationService');
const { WithdrawalService } = require('./services/withdrawalService');
const buildRouter = require('./routes');

function createApp({ inMemory = false } = {}) {
  const db = inMemory ? createInMemoryDb() : createDb();

  const userRepo = new UserRepository(db);
  const saleRepo = new SaleRepository(db);
  const ledgerRepo = new LedgerRepository(db);
  const withdrawalRepo = new WithdrawalRepository(db);

  const advancePayoutService = new AdvancePayoutService({
    saleRepo,
    ledgerRepo,
  });

  const reconciliationService = new ReconciliationService({
    saleRepo,
    ledgerRepo,
  });

  const withdrawalService = new WithdrawalService({
    userRepo,
    withdrawalRepo,
    ledgerRepo,
  });

  withdrawalService.withdrawalRepo = withdrawalRepo;

  const app = express();

  app.use(express.json());

  // Home Route
  app.get('/', (req, res) => {
    res.json({
      success: true,
      message: 'Payout System API is running successfully!',
      health: 'http://localhost:3000/health',
      api: 'http://localhost:3000/api'
    });
  });

  // Health Check
  app.get('/health', (req, res) => {
    res.json({
      status: 'ok',
      message: 'Server is healthy'
    });
  });

  // API Routes
  app.use(
    '/api',
    buildRouter({
      userRepo,
      saleRepo,
      ledgerRepo,
      advancePayoutService,
      reconciliationService,
      withdrawalService,
    })
  );

  return {
    app,
    db,
    repos: {
      userRepo,
      saleRepo,
      ledgerRepo,
      withdrawalRepo,
    },
    services: {
      advancePayoutService,
      reconciliationService,
      withdrawalService,
    },
  };
}

module.exports = {
  createApp,
};