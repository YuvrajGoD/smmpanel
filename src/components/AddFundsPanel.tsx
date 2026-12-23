import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  CreditCard,
  Loader2,
  Lock,
  ShieldCheck,
  Smartphone,
  Wallet,
} from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import { auth } from '../lib/firebase';
import type { WalletDeposit } from '../types/smm';
import { formatCurrency } from '../utils/panelLogic';
import {
  calculateDepositBonusInr,
  MAX_DEPOSIT_INR,
  MIN_DEPOSIT_INR,
  QUICK_DEPOSIT_AMOUNTS_INR,
  validateDepositAmountInr,
} from '../utils/paymentLogic';

interface PaymentConfigResponse {
  configured: boolean;
  provider: string;
  keyId: string | null;
  currency: string;
  minAmountInr: number;
  maxAmountInr: number;
}

interface RazorpayHandlerPayload {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: {
    name?: string;
    email?: string;
    contact?: string;
  };
  theme?: {
    color?: string;
  };
  modal?: {
    ondismiss?: () => void;
  };
  handler: (response: RazorpayHandlerPayload) => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => { open: () => void };
  }
}

const MANUAL_METHODS: WalletDeposit['method'][] = [
  'UPI / Paytm QR',
  'PhonePe / GPay',
  'Binance Pay / USDT',
  'JazzCash / Easypaisa',
];

function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);

  return new Promise((resolve) => {
    const existing = document.querySelector('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.Razorpay)), { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

export const AddFundsPanel: React.FC = () => {
  const { user, currency, deposits, addDeposit } = usePanel();
  const [mode, setMode] = useState<'razorpay' | 'manual'>('razorpay');
  const [amountInr, setAmountInr] = useState<number>(1000);
  const [manualMethod, setManualMethod] = useState<WalletDeposit['method']>('UPI / Paytm QR');
  const [manualRef, setManualRef] = useState('');
  const [config, setConfig] = useState<PaymentConfigResponse | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const fetchConfig = async () => {
      try {
        const res = await fetch('/api/payments/config');
        if (!res.ok) throw new Error('Unable to load payment config.');
        const data = (await res.json()) as PaymentConfigResponse;
        if (active) setConfig(data);
      } catch {
        if (active) {
          setConfig({
            configured: false,
            provider: 'razorpay',
            keyId: null,
            currency: 'INR',
            minAmountInr: MIN_DEPOSIT_INR,
            maxAmountInr: MAX_DEPOSIT_INR,
          });
        }
      } finally {
        if (active) setConfigLoading(false);
      }
    };
    void fetchConfig();
    return () => {
      active = false;
    };
  }, []);

  const breakdown = calculateDepositBonusInr(amountInr);
  const validation = validateDepositAmountInr(amountInr);

  const handleRazorpayCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!validation.valid) {
      setError(validation.error || 'Enter a valid amount.');
      return;
    }

    if (!config?.configured || !config.keyId) {
      setError(
        'Live Razorpay payments are not enabled yet. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Settings → Secrets.'
      );
      return;
    }

    const fbUser = auth.currentUser;
    if (!fbUser) {
      setError('Please sign in with Google to make a verified Razorpay payment.');
      return;
    }

    setSubmitting(true);
    try {
      const idToken = await fbUser.getIdToken();
      const loaded = await loadRazorpayCheckoutScript();
      if (!loaded || !window.Razorpay) {
        throw new Error('Could not load Razorpay Checkout. Check your internet connection and try again.');
      }

      const orderRes = await fetch('/api/payments/razorpay/order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ amountInr: breakdown.amountInr }),
      });
      const orderData = (await orderRes.json()) as {
        orderId?: string;
        amountPaise?: number;
        currency?: string;
        keyId?: string;
        error?: string;
      };
      if (!orderRes.ok || !orderData.orderId || !orderData.keyId || !orderData.amountPaise) {
        throw new Error(orderData.error || 'Failed to start payment checkout.');
      }

      const rzp = new window.Razorpay({
        key: orderData.keyId,
        amount: orderData.amountPaise,
        currency: orderData.currency || 'INR',
        name: 'PulseSMM',
        description: `Wallet top-up (${formatCurrency(breakdown.amountInr, 'INR')})`,
        order_id: orderData.orderId,
        prefill: {
          name: user?.username || fbUser.displayName || '',
          email: user?.email || fbUser.email || '',
          contact: user?.whatsapp || '',
        },
        theme: { color: '#7c3aed' },
        modal: {
          ondismiss: () => {
            setSubmitting(false);
          },
        },
        handler: async (paymentResponse) => {
          try {
            const verifyRes = await fetch('/api/payments/razorpay/verify', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify(paymentResponse),
            });
            const verifyData = (await verifyRes.json()) as {
              verified?: boolean;
              paymentId?: string;
              amountInr?: number;
              error?: string;
            };
            if (!verifyRes.ok || !verifyData.verified) {
              setError(verifyData.error || 'Payment verification failed.');
              return;
            }
            addDeposit(
              'Razorpay (UPI / Card / QR)',
              verifyData.amountInr || breakdown.amountInr,
              verifyData.paymentId || paymentResponse.razorpay_payment_id,
              'Completed'
            );
            setError('');
          } catch {
            setError('Network error while verifying your payment. Please contact support with your payment ID.');
          } finally {
            setSubmitting(false);
          }
        },
      });

      rzp.open();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start checkout.');
      setSubmitting(false);
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!validation.valid) {
      setError(validation.error || 'Enter a valid amount.');
      return;
    }
    if (manualRef.trim().length < 6) {
      setError('Enter your transaction / UTR reference ID (at least 6 characters).');
      return;
    }

    addDeposit(manualMethod, breakdown.amountInr, manualRef.trim(), 'Pending');
    setManualRef('');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-extrabold text-slate-900">Add Funds (0% Gateway Fee)</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Top up via Razorpay for UPI, PhonePe, Google Pay, Cards &amp; Netbanking. Deposit ₹2,000+ for 3% bonus or ₹10,000+ for 5% bonus.
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 shrink-0">
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          <span>256-bit Secured</span>
        </div>
      </div>

      {/* Mode Switcher */}
      <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1 gap-1">
        <button
          type="button"
          onClick={() => {
            setMode('razorpay');
            setError('');
          }}
          className={`px-4 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 ${
            mode === 'razorpay' ? 'bg-white text-violet-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Instant Pay (Razorpay)</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('manual');
            setError('');
          }}
          className={`px-4 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 ${
            mode === 'manual' ? 'bg-white text-violet-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Manual Transfer (UTR)</span>
        </button>
      </div>

      {error && (
        <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-medium text-red-700 flex items-start gap-2.5">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {mode === 'razorpay' ? (
        <form
          onSubmit={handleRazorpayCheckout}
          className="rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:p-5 space-y-4"
        >
          {/* Setup Status Banner if Razorpay server keys aren't configured yet */}
          {!configLoading && !config?.configured && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
              <Lock className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-bold">Razorpay keys not configured yet</p>
                <p className="text-amber-800">
                  Add <code className="font-mono bg-amber-100 px-1 rounded">RAZORPAY_KEY_ID</code> and{' '}
                  <code className="font-mono bg-amber-100 px-1 rounded">RAZORPAY_KEY_SECRET</code> in{' '}
                  <strong>Settings → Secrets</strong> to turn on real live UPI, Card &amp; Netbanking payments.
                </p>
              </div>
            </div>
          )}

          {/* Quick Amounts */}
          <div>
            <div className="text-xs font-bold text-slate-700 mb-2">Choose Amount (INR)</div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {QUICK_DEPOSIT_AMOUNTS_INR.map((amt) => {
                const info = calculateDepositBonusInr(amt);
                const selected = amountInr === amt;
                return (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setAmountInr(amt)}
                    className={`rounded-xl border px-3 py-2.5 text-center transition-colors cursor-pointer ${
                      selected
                        ? 'border-violet-600 bg-violet-600 text-white shadow-xs'
                        : 'border-slate-200 bg-white text-slate-800 hover:border-violet-300'
                    }`}
                  >
                    <div className="text-sm font-extrabold font-mono tabular-nums">₹{amt.toLocaleString('en-IN')}</div>
                    {info.bonusRate > 0 ? (
                      <div className={`text-[10px] font-bold mt-0.5 ${selected ? 'text-violet-100' : 'text-emerald-700'}`}>
                        +{info.bonusRate}% Bonus
                      </div>
                    ) : (
                      <div className={`text-[10px] mt-0.5 ${selected ? 'text-violet-100' : 'text-slate-400'}`}>
                        Instant
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Custom Amount + Supported Channels */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-end">
            <div className="md:col-span-5">
              <label htmlFor="rzp-amount" className="block text-xs font-bold text-slate-700 mb-1.5">
                Custom Amount (INR ₹)
              </label>
              <input
                id="rzp-amount"
                type="number"
                min={MIN_DEPOSIT_INR}
                max={MAX_DEPOSIT_INR}
                step="1"
                value={amountInr}
                onChange={(e) => setAmountInr(Number(e.target.value) || 0)}
                className="w-full px-3.5 py-2.5 text-sm font-mono font-bold rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-violet-500"
              />
            </div>

            <div className="md:col-span-7 flex flex-wrap items-center gap-3 text-[11px] font-semibold text-slate-600 pb-1">
              <span className="inline-flex items-center gap-1.5">
                <Smartphone className="h-3.5 w-3.5 text-violet-600" aria-hidden="true" />
                UPI / PhonePe / GPay / Paytm QR
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CreditCard className="h-3.5 w-3.5 text-violet-600" aria-hidden="true" />
                Visa / Mastercard / RuPay
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-violet-600" aria-hidden="true" />
                Netbanking &amp; Wallets
              </span>
            </div>
          </div>

          {/* Order Summary */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
            <div className="flex items-center justify-between text-slate-600">
              <span>Deposit Amount</span>
              <span className="font-mono font-semibold text-slate-900 tabular-nums">
                ₹{breakdown.amountInr.toFixed(2)}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-600">
              <span>Bonus Credit {breakdown.bonusRate > 0 ? `(${breakdown.bonusRate}%)` : ''}</span>
              <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                +₹{breakdown.bonusInr.toFixed(2)}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-600">
              <span>Gateway Fee</span>
              <span className="font-mono font-semibold text-slate-900">₹0.00</span>
            </div>
            <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-sm font-extrabold">
              <span className="text-slate-900">Total Wallet Credit</span>
              <span className="font-mono text-violet-700 tabular-nums">
                ₹{breakdown.totalCreditInr.toFixed(2)}
              </span>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting || configLoading || !config?.configured || !validation.valid}
            className="w-full inline-flex items-center justify-center gap-2 py-3 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 text-white text-sm font-bold hover:from-violet-700 hover:to-indigo-700 transition-colors disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Opening Razorpay Checkout...</span>
              </>
            ) : (
              <>
                <Lock className="h-4 w-4" aria-hidden="true" />
                <span>
                  Pay ₹{breakdown.amountInr.toFixed(2)} Securely with Razorpay
                </span>
              </>
            )}
          </button>

          {user?.authProvider !== 'google' && (
            <p className="text-[11px] text-center text-slate-500">
              Live Razorpay checkout requires signing in with Google so your payment is tied to a verified account.
            </p>
          )}
        </form>
      ) : (
        <form
          onSubmit={handleManualSubmit}
          className="grid grid-cols-1 md:grid-cols-12 gap-5 rounded-2xl border border-slate-200 bg-slate-50 p-5 sm:p-6"
        >
          <div className="md:col-span-12 text-xs text-slate-600 bg-white border border-slate-200 rounded-xl px-4 py-3 flex items-start gap-2.5">
            <Clock className="h-4 w-4 text-violet-600 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Submit your external transfer reference below (for Binance Pay / USDT, JazzCash / Easypaisa, or direct UPI). Manual submissions stay marked <strong>Pending</strong> until verified.
            </span>
          </div>
          <div className="md:col-span-5">
            <label htmlFor="fund-method" className="block text-xs font-bold text-slate-700 mb-1.5">
              Payment Method
            </label>
            <select
              id="fund-method"
              value={manualMethod}
              onChange={(e) => setManualMethod(e.target.value as WalletDeposit['method'])}
              className="w-full px-3 py-2.5 text-sm rounded-xl border border-slate-200 bg-white"
            >
              {MANUAL_METHODS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-3">
            <label htmlFor="fund-amt" className="block text-xs font-bold text-slate-700 mb-1.5">
              Amount (INR ₹)
            </label>
            <input
              id="fund-amt"
              type="number"
              min={MIN_DEPOSIT_INR}
              max={MAX_DEPOSIT_INR}
              value={amountInr}
              onChange={(e) => setAmountInr(Number(e.target.value) || 0)}
              className="w-full px-3 py-2.5 text-sm font-mono rounded-xl border border-slate-200 bg-white"
            />
          </div>
          <div className="md:col-span-4">
            <label htmlFor="fund-ref" className="block text-xs font-bold text-slate-700 mb-1.5">
              UTR / Transaction Reference *
            </label>
            <input
              id="fund-ref"
              type="text"
              value={manualRef}
              onChange={(e) => setManualRef(e.target.value)}
              placeholder="Enter UTR / TxHash"
              className="w-full px-3 py-2.5 text-sm font-mono rounded-xl border border-slate-200 bg-white"
            />
          </div>

          <div className="md:col-span-12 flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-200">
            <div className="text-xs text-slate-600">
              Expected Credit After Approval:{' '}
              <strong className="font-mono text-violet-700">₹{breakdown.totalCreditInr.toFixed(2)}</strong>
            </div>
            <button
              type="submit"
              className="px-6 py-2.5 rounded-xl bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 cursor-pointer"
            >
              Submit for Verification
            </button>
          </div>
        </form>
      )}

      {/* Deposit History */}
      <div>
        <h3 className="text-sm font-bold text-slate-900 mb-3">Deposit History</h3>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 font-bold text-slate-500 border-b border-slate-200">
                <th className="py-2.5 px-4">ID</th>
                <th className="py-2.5 px-4">Method</th>
                <th className="py-2.5 px-4">Reference</th>
                <th className="py-2.5 px-4 text-right">Amount</th>
                <th className="py-2.5 px-4 text-right">Bonus</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4">Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {deposits.map((d) => (
                <tr key={d.id}>
                  <td className="py-3 px-4 font-mono font-bold text-slate-900">{d.id}</td>
                  <td className="py-3 px-4 font-semibold text-slate-700">{d.method}</td>
                  <td className="py-3 px-4 font-mono text-slate-500">{d.reference}</td>
                  <td className="py-3 px-4 text-right font-mono font-bold text-slate-900 tabular-nums">
                    {formatCurrency(d.amountInr, currency)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono font-bold text-emerald-700 tabular-nums">
                    +{formatCurrency(d.bonusInr, currency)}
                  </td>
                  <td className="py-3 px-4 font-bold whitespace-nowrap">
                    <span className={d.status === 'Completed' ? 'text-emerald-700' : 'text-amber-700'}>
                      {d.status === 'Completed' ? 'Verified' : 'Pending'}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-slate-500 whitespace-nowrap">{d.createdAt}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {deposits.length === 0 && (
            <div className="p-8 text-center text-slate-500">No deposits recorded yet.</div>
          )}
        </div>
      </div>
    </div>
  );
};
