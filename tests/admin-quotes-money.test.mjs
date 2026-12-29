import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';

const require = createRequire(import.meta.url);
function load(file, imports) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require: name => imports[name] ?? require(name), crypto: webcrypto });
  return exports;
}
const types = load('src/lib/admin-quotes/types.ts', {});
const model = load('src/lib/admin-quotes/model.ts', { './types': types });
const { calculateQuote, createEmptyQuote, createEmptyQuoteItem, quoteInputSchema } = model;
const item = (values = {}) => ({ ...createEmptyQuoteItem(), name: 'Artigo de ensaio', ...values });
const quote = (items, values = {}) => ({ ...createEmptyQuote(), customer: { ...createEmptyQuote().customer, company: 'Cliente de ensaio' }, items, ...values });

test('an absent commercial validity remains explicit and does not expire a sent quote', () => {
  const document = quote([item({ unitPrice: 10 })], { validUntil: '', status: 'sent' });
  assert.equal(quoteInputSchema.safeParse(document).success, true);
  assert.equal(model.isQuoteExpired(document), false);
  assert.equal(quoteInputSchema.safeParse({ ...document, validUntil: null }).success, false);
});

test('PDF references enforce bounded, unique attachments without changing totals', () => {
  const base = quote([item({ unitPrice: 10 })]);
  const attachment = { id: '357829cb-2cb2-4c65-90a0-81d02db8eac5', name: 'Maquete.pdf', size: 1024, pageCount: 2 };
  const withAttachment = { ...base, attachments: [attachment] };
  assert.equal(quoteInputSchema.safeParse(withAttachment).success, true);
  assert.deepEqual(calculateQuote(withAttachment), calculateQuote(base));
  assert.equal(quoteInputSchema.safeParse({ ...base, attachments: [attachment, attachment] }).success, false);
  assert.equal(quoteInputSchema.safeParse({ ...base, attachments: [{ ...attachment, pageCount: 13 }] }).success, false);
  assert.equal(quoteInputSchema.safeParse({ ...base, attachments: [
    { ...attachment, size: 1200000 },
    { ...attachment, id: '08aa3c33-5c45-4f34-aeae-2132e6dfc5d3', size: 1200000 },
  ] }).success, false);
});

test('approved 395 euro quote shows 395 net, 90.85 VAT and 485.85 gross', () => {
  const result = calculateQuote(quote([item({ unitPrice: 395 })]));
  assert.equal(result.netCents, 39500);
  assert.equal(result.vatCents, 9085);
  assert.equal(result.grossCents, 48585);
});

test('fractional unit prices, line discounts, global discounts and shipping reconcile', () => {
  const result = calculateQuote(quote([item({ quantity: 100, unitPrice: 0.395, discountPercent: 10 })], {
    discountPercent: 5, shippingNet: 5,
  }));
  assert.equal(result.subtotalNetCents, 3950);
  assert.equal(result.lineDiscountCents, 395);
  assert.equal(result.documentDiscountCents, 178);
  assert.equal(result.itemsNetCents, 3377);
  assert.equal(result.netCents, 3877);
  assert.equal(result.vatCents, 892);
  assert.equal(result.grossCents, 4769);
});

test('VAT-inclusive entry preserves its entered gross, including a three-cent price', () => {
  const normal = calculateQuote(quote([item({ unitPrice: 123, quantity: 2, priceIncludesVat: true, discountPercent: 10 })], { discountPercent: 10 }));
  assert.equal(normal.netCents, 16200);
  assert.equal(normal.vatCents, 3726);
  assert.equal(normal.grossCents, 19926);
  const small = calculateQuote(quote([item({ unitPrice: 0.03, priceIncludesVat: true })]));
  assert.equal(small.netCents, 2);
  assert.equal(small.vatCents, 1);
  assert.equal(small.grossCents, 3);
});

test('mixed VAT rates have separate bases and tax amounts after discounts', () => {
  const result = calculateQuote(quote([item({ unitPrice: 100 }), item({ unitPrice: 100, vatRate: 6 })], { discountPercent: 10 }));
  assert.equal(result.netCents, 18000);
  assert.equal(result.vatCents, 2610);
  assert.equal(result.grossCents, 20610);
  assert.deepEqual(JSON.parse(JSON.stringify(result.taxes)), [
    { rate: 6, netCents: 9000, vatCents: 540, grossCents: 9540 },
    { rate: 23, netCents: 9000, vatCents: 2070, grossCents: 11070 },
  ]);
});

test('half-cent VAT rounding agrees between equivalent net and gross entries after a global discount', () => {
  const net = calculateQuote(quote([item({ unitPrice: 1 })], { discountPercent: 50 }));
  const gross = calculateQuote(quote([item({ unitPrice: 1.23, priceIncludesVat: true })], { discountPercent: 50 }));
  assert.equal(net.netCents, 50);
  assert.equal(net.vatCents, 12);
  assert.equal(gross.netCents, 50);
  assert.equal(gross.vatCents, 12);
  assert.equal(gross.grossCents, net.grossCents);
});

test('global discount allocates rounding cents deterministically and excludes shipping', () => {
  const result = calculateQuote(quote(Array.from({ length: 3 }, () => item({ unitPrice: .05 })), { discountPercent: 10, shippingNet: 10 }));
  assert.equal(result.documentDiscountCents, 2);
  assert.deepEqual(Array.from(result.lines, line => line.documentDiscountCents), [1, 1, 0]);
  assert.equal(result.itemsNetCents, 13);
  assert.equal(result.shippingNetCents, 1000);
  assert.equal(result.shippingVatCents, 230);
});

test('100 percent discounts remove article VAT and preserve chargeable shipping', () => {
  const result = calculateQuote(quote([item({ unitPrice: 1.99, priceIncludesVat: true }), item({ unitPrice: 0.005 })], { discountPercent: 100, shippingNet: 3 }));
  assert.equal(result.itemsNetCents, 0);
  assert.equal(result.netCents, 300);
  assert.equal(result.vatCents, 69);
  assert.equal(result.grossCents, 369);
});

test('six-decimal unit prices and fractional quantities do not accumulate floating-point drift', () => {
  const result = calculateQuote(quote([item({ unitPrice: 0.333333, quantity: 3000 }), item({ unitPrice: 1.005, quantity: 1 })]));
  assert.equal(result.lines[0].netCents, 100000);
  assert.equal(result.lines[1].netCents, 101);
  assert.equal(result.netCents, 100101);
});

test('validation rejects incomplete commercial records, impossible dates and unreasoned VAT exemption', () => {
  const valid = quote([item({ unitPrice: 395 })]);
  assert.equal(quoteInputSchema.safeParse(valid).success, true);
  const invalidCases = [
    { ...valid, customer: { ...valid.customer, company: '', name: '' } },
    { ...valid, validUntil: '2026-02-31' },
    { ...valid, issueDate: '2026-12-21', validUntil: '2026-12-20' },
    { ...valid, status: 'sent', items: [] },
    { ...valid, items: [item({ vatRate: 0 })] },
    { ...valid, items: [item({ quantity: 0 })] },
    { ...valid, items: [item({ unitPrice: -1 })] },
    { ...valid, items: [item({ unitPrice: Number.POSITIVE_INFINITY })] },
    { ...valid, items: [item({ quantity: 1.0001 })] },
    { ...valid, items: [item({ discountPercent: 100.01 })] },
    { ...valid, shippingNet: 5, shippingVatRate: 0 },
    { ...valid, items: [valid.items[0], valid.items[0]] },
    { ...valid, items: Array.from({ length: 101 }, () => item()) },
  ];
  for (const candidate of invalidCases) assert.equal(quoteInputSchema.safeParse(candidate).success, false);
  assert.equal(quoteInputSchema.safeParse({ ...valid, items: [item({ vatRate: 0, vatExemptionReason: 'Isenção a confirmar pelo responsável fiscal.' })] }).success, true);
  assert.equal(quoteInputSchema.safeParse({ ...valid, status: 'draft', items: [] }).success, true);
});

test('validation strips attacker-supplied totals and admin identity before server calculation', () => {
  const parsed = quoteInputSchema.parse({ ...quote([item({ unitPrice: 100 })]), grossCents: 1, createdBy: 'someone-else', quoteNumber: 'FORGED', revision: 999 });
  assert.equal('grossCents' in parsed, false);
  assert.equal('createdBy' in parsed, false);
  assert.equal('quoteNumber' in parsed, false);
  assert.equal(calculateQuote(parsed).grossCents, 12300);
});

test('numeric safety limits reject excessive totals', () => {
  assert.throws(() => calculateQuote(quote([item({ quantity: 1_000_000, unitPrice: 1_000_000 })])), /limite/);
});

test('saved totals always reconcile across a variety of rates and price bases', () => {
  for (let n = 1; n <= 80; n++) {
    const result = calculateQuote(quote([
      item({ unitPrice: n / 37, quantity: n + .125, priceIncludesVat: n % 2 === 0, vatRate: [0, 6, 13, 23][n % 4], discountPercent: n % 37 }),
      item({ unitPrice: n / 9, quantity: 3, vatRate: 23 }),
    ], { discountPercent: n % 51, shippingNet: n / 10 }));
    assert.equal(result.grossCents, result.netCents + result.vatCents);
    assert.equal(result.netCents, result.itemsNetCents + result.shippingNetCents);
    assert.equal(result.itemsNetCents, result.subtotalNetCents - result.discountCents);
    assert.equal(result.lines.reduce((a, line) => a + line.netCents, 0), result.itemsNetCents);
    assert.equal(result.lines.reduce((a, line) => a + line.vatCents, 0) + result.shippingVatCents, result.vatCents);
    assert.equal(result.taxes.reduce((a, rate) => a + rate.grossCents, 0), result.grossCents);
    for (const line of result.lines) assert.ok(Number.isInteger(line.grossCents) && line.grossCents >= 0);
  }
});
