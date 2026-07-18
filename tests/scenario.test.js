/**
 * Lightweight assertion-based test runner (no external test framework needed).
 * Run with: node tests/scenario.test.js
 */
const assert = require('assert');
const { createApp } = require('../src/app');

let passed = 0;
function check(label, actual, expected) {
  assert.strictEqual(actual, expected, `${label}: expected ${expected}, got ${actual}`);
  passed++;
  console.log(`  ✓ ${label}`);
}

function freshApp() {
  return createApp({ inMemory: true });
}

// -----------------------------------------------------------------------
// Scenario 1: Exact example from the assignment PDF
// 3 pending sales of ₹40 each -> advance job -> reconcile (1 rejected, 2 approved)
// Expected final payout total = ₹68, matching wallet balance.
// -----------------------------------------------------------------------
(function scenarioFromPdf() {
  console.log('Scenario: PDF worked example');
  const { repos, services } = freshApp();
  const { userRepo, saleRepo } = repos;
  const { advancePayoutService, reconciliationService } = services;

  userRepo.create({ id: 'john_doe', name: 'John Doe' });
  const s1 = saleRepo.create({ userId: 'john_doe', brand: 'brand_1', earning: 40 });
  const s2 = saleRepo.create({ userId: 'john_doe', brand: 'brand_1', earning: 40 });
  const s3 = saleRepo.create({ userId: 'john_doe', brand: 'brand_1', earning: 40 });

  const paid = advancePayoutService.run();
  check('advance payouts issued', paid.length, 3);
  check('each advance is 10%', paid[0].amount, 4);

  let wallet = userRepo.getWallet('john_doe');
  check('balance after advances = 12', wallet.withdrawable_balance, 12);

  const r1 = reconciliationService.reconcile(s1.id, 'rejected');
  const r2 = reconciliationService.reconcile(s2.id, 'approved');
  const r3 = reconciliationService.reconcile(s3.id, 'approved');

  // The PDF's "Final Payout = ₹68" is the sum of reconciliation-time
  // adjustments (-4 + 36 + 36) -- the amount disbursed AT reconciliation,
  // not counting the ₹12 already advanced earlier.
  const reconciliationDelta = round2(r1.adjustment + r2.adjustment + r3.adjustment);
  check('reconciliation-time payout matches PDF (₹68)', reconciliationDelta, 68);

  // Cumulative wallet balance = advance already paid (12) + reconciliation
  // delta (68) = 80, which correctly equals the value of the 2 approved
  // ₹40 sales (the rejected sale nets to ₹0: advanced ₹4, then debited ₹4 back).
  wallet = userRepo.getWallet('john_doe');
  check('cumulative wallet balance = 80 (2 approved sales worth ₹40 each)', wallet.withdrawable_balance, 80);
})();

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

// -----------------------------------------------------------------------
// Scenario 2: Advance payout job is idempotent — running it twice must not
// double-pay the same sale.
// -----------------------------------------------------------------------
(function scenarioIdempotentAdvance() {
  console.log('Scenario: advance job idempotency');
  const { repos, services } = freshApp();
  const { userRepo, saleRepo } = repos;
  const { advancePayoutService } = services;

  userRepo.create({ id: 'u2', name: 'User Two' });
  saleRepo.create({ userId: 'u2', brand: 'brand_1', earning: 30 });

  const firstRun = advancePayoutService.run();
  const secondRun = advancePayoutService.run(); // simulate the cron firing again

  check('first run pays 1 sale', firstRun.length, 1);
  check('second run pays 0 (already advanced)', secondRun.length, 0);

  const wallet = userRepo.getWallet('u2');
  check('balance is ₹3, not ₹6', wallet.withdrawable_balance, 3);
})();

// -----------------------------------------------------------------------
// Scenario 3: Cannot reconcile the same sale twice.
// -----------------------------------------------------------------------
(function scenarioNoDoubleReconcile() {
  console.log('Scenario: reconciliation cannot be double-applied');
  const { repos, services } = freshApp();
  const { userRepo, saleRepo } = repos;
  const { advancePayoutService, reconciliationService } = services;

  userRepo.create({ id: 'u3', name: 'User Three' });
  const sale = saleRepo.create({ userId: 'u3', brand: 'brand_1', earning: 50 });
  advancePayoutService.run();

  reconciliationService.reconcile(sale.id, 'approved');
  let threw = false;
  try {
    reconciliationService.reconcile(sale.id, 'approved');
  } catch (e) {
    threw = true;
  }
  check('second reconcile attempt throws', threw, true);
})();

// -----------------------------------------------------------------------
// Scenario 4: Withdrawal cooldown — only one successful/pending withdrawal
// allowed per 24h, but a failed one does not count against the cooldown.
// -----------------------------------------------------------------------
(function scenarioWithdrawalCooldownAndRecovery() {
  console.log('Scenario: 24h cooldown + failed payout recovery');
  const { repos, services } = freshApp();
  const { userRepo, saleRepo } = repos;
  const { advancePayoutService, withdrawalService } = services;

  userRepo.create({ id: 'u4', name: 'User Four' });
  saleRepo.create({ userId: 'u4', brand: 'brand_1', earning: 100 });
  advancePayoutService.run(); // balance = 10

  const w1 = withdrawalService.initiate('u4'); // withdraws full 10
  check('balance debited immediately', userRepo.getWallet('u4').withdrawable_balance, 0);

  let blockedBySecondWithdrawal = false;
  try {
    withdrawalService.initiate('u4', 1);
  } catch (e) {
    blockedBySecondWithdrawal = e.code === 'INSUFFICIENT_BALANCE'; // balance is 0 anyway
  }
  check('second withdrawal blocked (no balance left)', blockedBySecondWithdrawal, true);

  // Now the gateway reports the withdrawal failed -> money should return.
  withdrawalService.updateStatus(w1.id, 'failed');
  check('balance refunded after failure', userRepo.getWallet('u4').withdrawable_balance, 10);

  // User should be able to withdraw again immediately (failed withdrawal
  // does not count against the 24h cooldown).
  const w2 = withdrawalService.initiate('u4');
  check('retry succeeds immediately after failure', w2.amount, 10);

  // But now that w2 is 'initiated' (live), a further withdrawal within 24h
  // must be blocked by the cooldown rule specifically.
  saleRepo.create({ userId: 'u4', brand: 'brand_1', earning: 100 });
  advancePayoutService.run();
  let cooldownBlocked = false;
  try {
    withdrawalService.initiate('u4', 5);
  } catch (e) {
    cooldownBlocked = e.code === 'COOLDOWN_ACTIVE';
  }
  check('cooldown blocks a second live withdrawal within 24h', cooldownBlocked, true);
})();

console.log(`\nAll ${passed} checks passed.`);
