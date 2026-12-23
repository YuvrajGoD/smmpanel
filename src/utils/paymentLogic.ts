export const MIN_DEPOSIT_INR = 10;
export const MAX_DEPOSIT_INR = 500000;

export const QUICK_DEPOSIT_AMOUNTS_INR = [500, 1000, 2000, 5000, 10000] as const;

export interface DepositBonusBreakdown {
  amountInr: number;
  bonusRate: number;
  bonusInr: number;
  totalCreditInr: number;
}

export function validateDepositAmountInr(amount: number): { valid: boolean; error?: string } {
  if (!Number.isFinite(amount)) {
    return { valid: false, error: 'Enter a valid numeric deposit amount.' };
  }
  const rounded = Math.round(amount * 100) / 100;
  if (rounded < MIN_DEPOSIT_INR) {
    return { valid: false, error: `Minimum deposit is ₹${MIN_DEPOSIT_INR}.` };
  }
  if (rounded > MAX_DEPOSIT_INR) {
    return { valid: false, error: `Maximum single deposit is ₹${MAX_DEPOSIT_INR.toLocaleString('en-IN')}.` };
  }
  return { valid: true };
}

export function calculateDepositBonusInr(amountInr: number): DepositBonusBreakdown {
  const cleanAmount = Number.isFinite(amountInr) && amountInr > 0 ? Math.round(amountInr * 100) / 100 : 0;
  const bonusRate = cleanAmount >= 10000 ? 5 : cleanAmount >= 2000 ? 3 : 0;
  const bonusInr = Math.round(cleanAmount * (bonusRate / 100) * 100) / 100;
  const totalCreditInr = Math.round((cleanAmount + bonusInr) * 100) / 100;
  return {
    amountInr: cleanAmount,
    bonusRate,
    bonusInr,
    totalCreditInr,
  };
}

export function inrToPaise(amountInr: number): number {
  return Math.round(amountInr * 100);
}
