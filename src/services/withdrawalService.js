const COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours

class WithdrawalError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

class WithdrawalService {
  constructor({ userRepo, withdrawalRepo, ledgerRepo, now = () => new Date() }) {
    this.userRepo = userRepo;
    this.withdrawalRepo = withdrawalRepo;
    this.ledgerRepo = ledgerRepo;
    this.now = now; // injectable clock, makes the 24h rule testable
  }

  /**
   * Initiates a withdrawal for `amount` (defaults to full available balance).
   *
   * Rules enforced:
   *  - amount must not exceed the current withdrawable balance
   *  - only one withdrawal per rolling 24h window, BUT a withdrawal that
   *    ended in failed/cancelled/rejected does not count against the
   *    cooldown (Question 2: the user must be able to retry immediately).
   */
  initiate(userId, amount = null) {
    const wallet = this.userRepo.getWallet(userId);
    if (!wallet) throw new WithdrawalError(`User ${userId} not found`, 'USER_NOT_FOUND');

    const requested = amount == null ? wallet.withdrawable_balance : amount;
    if (requested <= 0) {
      throw new WithdrawalError('Withdrawal amount must be positive', 'INVALID_AMOUNT');
    }
    if (requested > wallet.withdrawable_balance + 1e-9) {
      throw new WithdrawalError('Withdrawal amount exceeds withdrawable balance', 'INSUFFICIENT_BALANCE');
    }

    const blocking = this.withdrawalRepo.findMostRecentBlockingWithdrawal(userId);
    if (blocking) {
      const elapsed = this.now().getTime() - new Date(blocking.created_at + 'Z').getTime();
      if (elapsed < COOLDOWN_MS) {
        const retryAfterMs = COOLDOWN_MS - elapsed;
        throw new WithdrawalError(
          `Only one withdrawal allowed every 24 hours. Try again in ${Math.ceil(retryAfterMs / 3600000)}h.`,
          'COOLDOWN_ACTIVE'
        );
      }
    }

    const withdrawal = this.withdrawalRepo.create({ userId, amount: round2(requested) });

    // Debit immediately so the same funds can't be withdrawn twice while
    // this withdrawal is in flight ("initiated"). If it later fails, the
    // recovery flow below credits it back.
    this.ledgerRepo.applyEntry({
      userId,
      withdrawalId: withdrawal.id,
      type: 'WITHDRAWAL_DEBIT',
      amount: -withdrawal.amount,
    });

    return withdrawal;
  }

  /**
   * Updates a withdrawal's terminal status (simulates a payment-gateway
   * callback/webhook). If the payout fails/is cancelled/rejected, the debited
   * amount is credited back to the user's withdrawable balance so they can
   * immediately attempt another withdrawal (Question 2: Failed Payout Recovery).
   */
  updateStatus(withdrawalId, newStatus) {
    if (!['completed', 'failed', 'cancelled', 'rejected'].includes(newStatus)) {
      throw new WithdrawalError(`Invalid withdrawal status: ${newStatus}`, 'INVALID_STATUS');
    }

    const withdrawal = this.withdrawalRepo.findById(withdrawalId);
    if (!withdrawal) throw new WithdrawalError(`Withdrawal ${withdrawalId} not found`, 'NOT_FOUND');
    if (withdrawal.status !== 'initiated') {
      throw new WithdrawalError(`Withdrawal ${withdrawalId} is already ${withdrawal.status}`, 'ALREADY_FINALIZED');
    }

    const wasUpdated = this.withdrawalRepo.updateStatus(withdrawalId, newStatus);
    if (!wasUpdated) {
      throw new WithdrawalError(`Withdrawal ${withdrawalId} is already finalized`, 'ALREADY_FINALIZED');
    }

    const isRecoverable = ['failed', 'cancelled', 'rejected'].includes(newStatus);
    if (isRecoverable) {
      this.ledgerRepo.applyEntry({
        userId: withdrawal.user_id,
        withdrawalId: withdrawal.id,
        type: 'WITHDRAWAL_REFUND',
        amount: withdrawal.amount,
      });
    }

    return this.withdrawalRepo.findById(withdrawalId);
  }
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

module.exports = { WithdrawalService, WithdrawalError };
