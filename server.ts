import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import {
  calculateDepositBonusInr,
  inrToPaise,
  MAX_DEPOSIT_INR,
  MIN_DEPOSIT_INR,
  validateDepositAmountInr,
} from './src/utils/paymentLogic.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface FirebaseWebConfig {
  apiKey?: string;
  projectId?: string;
}

interface PendingOrderRecord {
  orderId: string;
  uid: string;
  email: string;
  amountInr: number;
  amountPaise: number;
  bonusRate: number;
  bonusInr: number;
  totalCreditInr: number;
  createdAt: number;
}

interface VerifiedUser {
  uid: string;
  email: string;
}

function loadFirebaseWebConfig(): FirebaseWebConfig {
  try {
    const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) return {};
    return JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseWebConfig;
  } catch {
    return {};
  }
}

const firebaseConfig = loadFirebaseWebConfig();
const pendingOrders = new Map<string, PendingOrderRecord>();
const verifiedPaymentIds = new Set<string>();

function getRazorpayCredentials(): { keyId: string; keySecret: string } | null {
  const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  if (!keyId || !keySecret) return null;
  return { keyId, keySecret };
}

function cleanupExpiredOrders(): void {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [id, record] of pendingOrders.entries()) {
    if (record.createdAt < cutoff) {
      pendingOrders.delete(id);
    }
  }
}

async function verifyFirebaseBearerToken(req: Request): Promise<VerifiedUser | null> {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const idToken = authHeader.slice(7).trim();
  if (!idToken || idToken.length > 4096) return null;

  const apiKey = firebaseConfig.apiKey;
  if (!apiKey) return null;

  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
    };
    const user = data.users?.[0];
    if (!user?.localId || !user.email || !user.emailVerified) return null;
    return { uid: user.localId, email: user.email };
  } catch {
    return null;
  }
}

function verifyRazorpaySignature(
  orderId: string,
  paymentId: string,
  signature: string,
  keySecret: string
): boolean {
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

app.get('/api/payments/config', (_req: Request, res: Response) => {
  const creds = getRazorpayCredentials();
  res.json({
    configured: Boolean(creds),
    provider: 'razorpay',
    keyId: creds ? creds.keyId : null,
    currency: 'INR',
    minAmountInr: MIN_DEPOSIT_INR,
    maxAmountInr: MAX_DEPOSIT_INR,
  });
});

app.post('/api/payments/razorpay/order', async (req: Request, res: Response) => {
  cleanupExpiredOrders();
  const creds = getRazorpayCredentials();
  if (!creds) {
    res.status(503).json({
      error: 'Razorpay is not configured yet. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Settings → Secrets.',
    });
    return;
  }

  const user = await verifyFirebaseBearerToken(req);
  if (!user) {
    res.status(401).json({ error: 'Please sign in with Google to make a live payment.' });
    return;
  }

  const rawAmount = Number((req.body as { amountInr?: unknown } | undefined)?.amountInr);
  const validation = validateDepositAmountInr(rawAmount);
  if (!validation.valid) {
    res.status(400).json({ error: validation.error || 'Invalid deposit amount.' });
    return;
  }

  const breakdown = calculateDepositBonusInr(rawAmount);
  const amountPaise = inrToPaise(breakdown.amountInr);
  const receipt = `psm_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`.slice(0, 40);

  try {
    const basicAuth = Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString('base64');
    const rzpResp = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt,
        notes: {
          uid: user.uid,
          email: user.email,
        },
      }),
    });

    if (!rzpResp.ok) {
      const errText = await rzpResp.text();
      console.error('Razorpay order error:', rzpResp.status, errText);
      res.status(502).json({ error: 'Could not create payment order with Razorpay.' });
      return;
    }

    const rzpOrder = (await rzpResp.json()) as { id: string; amount: number; currency: string };
    pendingOrders.set(rzpOrder.id, {
      orderId: rzpOrder.id,
      uid: user.uid,
      email: user.email,
      amountInr: breakdown.amountInr,
      amountPaise: rzpOrder.amount,
      bonusRate: breakdown.bonusRate,
      bonusInr: breakdown.bonusInr,
      totalCreditInr: breakdown.totalCreditInr,
      createdAt: Date.now(),
    });

    res.json({
      orderId: rzpOrder.id,
      amountPaise: rzpOrder.amount,
      currency: rzpOrder.currency,
      keyId: creds.keyId,
      bonusRate: breakdown.bonusRate,
      bonusInr: breakdown.bonusInr,
      totalCreditInr: breakdown.totalCreditInr,
    });
  } catch (err) {
    console.error('Razorpay order request failed:', err);
    res.status(502).json({ error: 'Payment gateway temporarily unreachable.' });
  }
});

app.post('/api/payments/razorpay/verify', async (req: Request, res: Response) => {
  const creds = getRazorpayCredentials();
  if (!creds) {
    res.status(503).json({ error: 'Razorpay is not configured on this server.' });
    return;
  }

  const user = await verifyFirebaseBearerToken(req);
  if (!user) {
    res.status(401).json({ error: 'Authentication required to verify payment.' });
    return;
  }

  const body = (req.body || {}) as {
    razorpay_order_id?: unknown;
    razorpay_payment_id?: unknown;
    razorpay_signature?: unknown;
  };

  const orderId = typeof body.razorpay_order_id === 'string' ? body.razorpay_order_id.trim() : '';
  const paymentId = typeof body.razorpay_payment_id === 'string' ? body.razorpay_payment_id.trim() : '';
  const signature = typeof body.razorpay_signature === 'string' ? body.razorpay_signature.trim() : '';

  if (!orderId || !paymentId || !signature || orderId.length > 100 || paymentId.length > 100 || signature.length > 256) {
    res.status(400).json({ error: 'Invalid payment verification payload.' });
    return;
  }

  if (verifiedPaymentIds.has(paymentId)) {
    res.status(409).json({ error: 'This payment has already been credited.' });
    return;
  }

  const pending = pendingOrders.get(orderId);
  if (!pending) {
    res.status(404).json({ error: 'Payment order not found or expired.' });
    return;
  }

  if (pending.uid !== user.uid) {
    res.status(403).json({ error: 'Payment order does not belong to the signed-in account.' });
    return;
  }

  if (!verifyRazorpaySignature(orderId, paymentId, signature, creds.keySecret)) {
    res.status(400).json({ error: 'Payment signature verification failed.' });
    return;
  }

  pendingOrders.delete(orderId);
  verifiedPaymentIds.add(paymentId);

  res.json({
    verified: true,
    orderId,
    paymentId,
    amountInr: pending.amountInr,
    bonusRate: pending.bonusRate,
    bonusInr: pending.bonusInr,
    totalCreditInr: pending.totalCreditInr,
  });
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  const port = Number(process.env.PORT) || 3000;

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found.' });
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`PulseSMM server listening on http://localhost:${port}`);
  });
}

void startServer();
