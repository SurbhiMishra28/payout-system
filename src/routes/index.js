const express = require('express');

function buildRouter({ userRepo, saleRepo, ledgerRepo, advancePayoutService, reconciliationService, withdrawalService }) {
  const router = express.Router();

  const wrap = (fn) => (req, res) => {
    try {
      fn(req, res);
    } catch (err) {
      const status = err.code ? 400 : 500;
      res.status(status).json({ error: err.message, code: err.code });
    }
  };

  // ---- Users ----
  router.post('/users', wrap((req, res) => {
    const { id, name } = req.body;
    if (!id || !name) throw badRequest('id and name are required');
    res.status(201).json(userRepo.create({ id, name }));
  }));

  router.get('/users/:userId/wallet', wrap((req, res) => {
    const wallet = userRepo.getWallet(req.params.userId);
    if (!wallet) return res.status(404).json({ error: 'User not found' });
    res.json(wallet);
  }));

  router.get('/users/:userId/ledger', wrap((req, res) => {
    res.json(ledgerRepo.findByUser(req.params.userId));
  }));

  router.get('/users/:userId/sales', wrap((req, res) => {
    res.json(saleRepo.findByUser(req.params.userId));
  }));

  router.get('/users/:userId/withdrawals', wrap((req, res) => {
    res.json(withdrawalService.withdrawalRepo
      ? withdrawalService.withdrawalRepo.findByUser(req.params.userId)
      : []);
  }));

  // ---- Sales ----
  router.post('/sales', wrap((req, res) => {
    const { userId, brand, earning } = req.body;
    if (!userId || !brand || earning == null) throw badRequest('userId, brand, earning are required');
    res.status(201).json(saleRepo.create({ userId, brand, earning }));
  }));

  router.post('/sales/:saleId/reconcile', wrap((req, res) => {
    const { status } = req.body;
    if (!status) throw badRequest('status is required');
    const result = reconciliationService.reconcile(Number(req.params.saleId), status);
    res.json(result);
  }));

  // ---- Jobs ----
  // Simulates a scheduled/cron job. Safe to call repeatedly (idempotent).
  router.post('/jobs/advance-payout', wrap((req, res) => {
    const { userId = null } = req.body || {};
    const paid = advancePayoutService.run(userId);
    res.json({ paidCount: paid.length, paid });
  }));

  // ---- Withdrawals ----
  router.post('/withdrawals', wrap((req, res) => {
    const { userId, amount } = req.body;
    if (!userId) throw badRequest('userId is required');
    const withdrawal = withdrawalService.initiate(userId, amount ?? null);
    res.status(201).json(withdrawal);
  }));

  // Simulates a payment-gateway webhook / admin action updating a withdrawal's outcome.
  router.patch('/withdrawals/:id/status', wrap((req, res) => {
    const { status } = req.body;
    if (!status) throw badRequest('status is required');
    const withdrawal = withdrawalService.updateStatus(Number(req.params.id), status);
    res.json(withdrawal);
  }));

  return router;
}

function badRequest(message) {
  const err = new Error(message);
  err.code = 'BAD_REQUEST';
  return err;
}

module.exports = buildRouter;
