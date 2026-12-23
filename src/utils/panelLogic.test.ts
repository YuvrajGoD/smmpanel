import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateOrderCharge,
  convertCurrency,
  filterAndSortServices,
  formatCurrency,
  normalizePath,
  parseMassOrderLines,
  validateNewOrder,
  validateSignupForm,
} from './panelLogic';
import {
  calculateDepositBonusInr,
  inrToPaise,
  validateDepositAmountInr,
} from './paymentLogic';
import type { SmmService } from '../types/smm';

const MOCK_SERVICES: SmmService[] = [
  {
    id: 101,
    platform: 'Instagram',
    category: 'Instagram Indian Followers',
    name: 'Instagram Indian Real Followers - Non Drop',
    type: 'Default',
    ratePer1kInr: 42.1,
    min: 100,
    max: 50000,
    avgTime: '18 mins',
    startTime: '0-10 mins',
    speed: '5K/day',
    refill: true,
    refillLabel: '365 Days',
    cancel: true,
    dropRate: '0-2%',
    description: 'High retention Indian followers.',
  },
  {
    id: 202,
    platform: 'YouTube',
    category: 'YouTube Watch Time & Views',
    name: 'YouTube Views (High Retention) - Non Drop',
    type: 'Default',
    ratePer1kInr: 54.93,
    min: 500,
    max: 500000,
    avgTime: '42 mins',
    startTime: '0-1 hour',
    speed: '20K/day',
    refill: true,
    refillLabel: 'Lifetime',
    cancel: false,
    dropRate: '0%',
    description: 'Monetizable retention views.',
  },
  {
    id: 303,
    platform: 'Telegram',
    category: 'Telegram Members',
    name: 'Telegram Channel Members - Fast Start',
    type: 'Default',
    ratePer1kInr: 18.5,
    min: 100,
    max: 100000,
    avgTime: '5 mins',
    startTime: '0-2 mins',
    speed: '50K/day',
    refill: false,
    refillLabel: 'No Refill',
    cancel: true,
    dropRate: '3-5%',
    description: 'Fast broadcast channel members.',
  },
];

test('calculateOrderCharge handles single and drip-feed runs accurately', () => {
  assert.equal(calculateOrderCharge(42.1, 1000), 42.1);
  assert.equal(calculateOrderCharge(54.93, 5000), 274.65);
  assert.equal(calculateOrderCharge(20, 500, 4), 40);
  assert.equal(calculateOrderCharge(50, 0), 0);
});

test('convertCurrency and formatCurrency support INR, USD, EUR, PKR', () => {
  assert.equal(convertCurrency(100, 'INR'), 100);
  assert.ok(convertCurrency(100, 'USD') > 1 && convertCurrency(100, 'USD') < 2);
  assert.equal(formatCurrency(1000, 'INR'), '₹1,000.00');
  assert.ok(formatCurrency(100, 'USD').startsWith('$'));
  assert.ok(formatCurrency(100, 'PKR').startsWith('₨'));
});

test('filterAndSortServices filters by platform, search, refill, cancel, and sorts', () => {
  const igOnly = filterAndSortServices(MOCK_SERVICES, { platform: 'Instagram' });
  assert.equal(igOnly.length, 1);
  assert.equal(igOnly[0].id, 101);

  const bySearch = filterAndSortServices(MOCK_SERVICES, { search: '202' });
  assert.equal(bySearch.length, 1);
  assert.equal(bySearch[0].platform, 'YouTube');

  const refillAndCancel = filterAndSortServices(MOCK_SERVICES, { refillOnly: true, cancelOnly: true });
  assert.equal(refillAndCancel.length, 1);
  assert.equal(refillAndCancel[0].id, 101);

  const cheapestFirst = filterAndSortServices(MOCK_SERVICES, { sort: 'price_asc' });
  assert.deepEqual(cheapestFirst.map((s) => s.id), [303, 101, 202]);
});

test('validateNewOrder enforces link, min/max quantity, drip-feed runs, and balance', () => {
  const svc = MOCK_SERVICES[0];
  assert.equal(validateNewOrder(svc, '', 500, 1000).valid, false);
  assert.equal(validateNewOrder(svc, 'not-a-url', 500, 1000).valid, false);
  assert.equal(validateNewOrder(svc, 'https://instagram.com/luvsmm', 50, 1000).valid, false);
  assert.equal(validateNewOrder(svc, 'https://instagram.com/luvsmm', 100000, 1000).valid, false);
  assert.equal(validateNewOrder(svc, 'https://instagram.com/luvsmm', 5000, 10).valid, false);
  assert.equal(validateNewOrder(svc, 'https://instagram.com/luvsmm', 500, 1000, true, 1).valid, false);

  const ok = validateNewOrder(svc, 'https://instagram.com/luvsmm', 1000, 500);
  assert.equal(ok.valid, true);
  assert.equal(ok.chargeInr, 42.1);

  const atHandle = validateNewOrder(svc, '@luvsmmpanel', 1000, 500);
  assert.equal(atHandle.valid, true);
});

test('parseMassOrderLines parses valid lines and flags malformed lines', () => {
  const raw = [
    '101 | https://instagram.com/alpha | 1000',
    '999 | https://instagram.com/beta | 500',
    'badline',
    '303 | https://t.me/mychannel | 2000',
  ].join('\n');

  const res = parseMassOrderLines(raw, MOCK_SERVICES);
  assert.equal(res.lines.length, 4);
  assert.equal(res.validCount, 2);
  assert.equal(res.errorCount, 2);
  assert.equal(res.totalChargeInr, 79.1);
});

test('validateSignupForm validates username, email, phone, and matching password', () => {
  const bad = validateSignupForm({
    username: 'a',
    email: 'invalid',
    whatsapp: '123',
    firstName: 'Dev',
    lastName: 'User',
    password: '123',
    confirmPassword: '456',
  });
  assert.ok(bad.username);
  assert.ok(bad.email);
  assert.ok(bad.whatsapp);
  assert.ok(bad.password);
  assert.ok(bad.confirmPassword);

  const ok = validateSignupForm({
    username: 'rahul_agency',
    email: 'rahul@agency.in',
    whatsapp: '+919876543210',
    firstName: 'Rahul',
    lastName: 'Verma',
    password: 'strongpassword',
    confirmPassword: 'strongpassword',
  });
  assert.deepEqual(ok, {});
});

test('normalizePath strips trailing slashes, query strings, and hashes', () => {
  assert.equal(normalizePath('/services/'), '/services');
  assert.equal(normalizePath('/api?tab=php#sdk'), '/api');
  assert.equal(normalizePath('/'), '/');
  assert.equal(normalizePath(''), '/');
});

test('paymentLogic validates deposit bounds, bonus tiers, and paise conversion', () => {
  assert.equal(validateDepositAmountInr(5).valid, false);
  assert.equal(validateDepositAmountInr(600000).valid, false);
  assert.equal(validateDepositAmountInr(Number.NaN).valid, false);
  assert.equal(validateDepositAmountInr(1000).valid, true);

  assert.deepEqual(calculateDepositBonusInr(500), {
    amountInr: 500,
    bonusRate: 0,
    bonusInr: 0,
    totalCreditInr: 500,
  });
  assert.deepEqual(calculateDepositBonusInr(2000), {
    amountInr: 2000,
    bonusRate: 3,
    bonusInr: 60,
    totalCreditInr: 2060,
  });
  assert.deepEqual(calculateDepositBonusInr(10000), {
    amountInr: 10000,
    bonusRate: 5,
    bonusInr: 500,
    totalCreditInr: 10500,
  });

  assert.equal(inrToPaise(499.5), 49950);
  assert.equal(inrToPaise(1000), 100000);
});
