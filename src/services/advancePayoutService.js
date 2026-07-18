const ADVANCE_RATE = 0.1; // 10%

class AdvancePayoutService {
  constructor({ saleRepo, ledgerRepo }) {
    this.saleRepo = saleRepo;
    this.ledgerRepo = ledgerRepo;
  }

  /**
   * Runs the advance-payout job. Safe to call repeatedly (idempotent):
   * a sale that has already received its advance is never paid again,
   * because markAdvancePaid() only succeeds once per sale (DB-level guard).
   *
   * @param {string|null} userId - restrict the job to one user, or null for all users
   * @returns {Array} list of { saleId, amount } that were actually paid this run
   */
  run(userId = null) {
    const eligibleSales = this.saleRepo.findPendingWithoutAdvance(userId);
    const paid = [];

    for (const sale of eligibleSales) {
      const advanceAmount = round2(sale.earning * ADVANCE_RATE);

      // markAdvancePaid does an atomic UPDATE ... WHERE advance_transferred_at IS NULL.
      // If two job runs race on the same sale, only one wins here.
      const wasMarked = this.saleRepo.markAdvancePaid(sale.id, advanceAmount);
      if (!wasMarked) continue; // another run already advanced this sale

      this.ledgerRepo.applyEntry({
        userId: sale.user_id,
        saleId: sale.id,
        type: 'ADVANCE_PAYOUT',
        amount: advanceAmount,
      });

      paid.push({ saleId: sale.id, userId: sale.user_id, amount: advanceAmount });
    }

    return paid;
  }
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

module.exports = AdvancePayoutService;
