class ReconciliationError extends Error {}

class ReconciliationService {
  constructor({ saleRepo, ledgerRepo }) {
    this.saleRepo = saleRepo;
    this.ledgerRepo = ledgerRepo;
  }

  /**
   * Admin reconciles a single sale to 'approved' or 'rejected'.
   *
   *  Approved -> user is owed (earning - advance_paid) more. Credit the difference.
   *  Rejected -> user was never entitled to the advance. Debit advance_paid back.
   *
   * Guarded so a sale can only be reconciled once (reconciled_at check inside
   * saleRepo.reconcile's UPDATE), which prevents duplicate adjustments if the
   * admin endpoint is called twice (e.g. retried webhook, double click).
   */
  reconcile(saleId, newStatus) {
    if (!['approved', 'rejected'].includes(newStatus)) {
      throw new ReconciliationError(`Invalid reconciliation status: ${newStatus}`);
    }

    const sale = this.saleRepo.findById(saleId);
    if (!sale) throw new ReconciliationError(`Sale ${saleId} not found`);
    if (sale.status !== 'pending' || sale.reconciled_at) {
      throw new ReconciliationError(`Sale ${saleId} has already been reconciled`);
    }

    const wasReconciled = this.saleRepo.reconcile(saleId, newStatus);
    if (!wasReconciled) {
      // Lost a race to another concurrent reconciliation call.
      throw new ReconciliationError(`Sale ${saleId} has already been reconciled`);
    }

    let adjustment;
    let ledgerType;

    if (newStatus === 'approved') {
      adjustment = round2(sale.earning - sale.advance_paid);
      ledgerType = 'RECONCILIATION_APPROVED';
    } else {
      adjustment = round2(-sale.advance_paid);
      ledgerType = 'RECONCILIATION_REJECTED';
    }

    const newBalance = this.ledgerRepo.applyEntry({
      userId: sale.user_id,
      saleId: sale.id,
      type: ledgerType,
      amount: adjustment,
    });

    return { saleId, newStatus, adjustment, newBalance };
  }
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

module.exports = { ReconciliationService, ReconciliationError };
