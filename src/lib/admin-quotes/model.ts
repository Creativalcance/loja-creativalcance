import { z } from "zod";
import {
  QUOTE_STATUSES,
  type QuoteInput,
  type QuoteItem,
  type QuoteLineTotals,
  type QuoteTaxBreakdown,
  type QuoteTotals,
} from "./types";

export const MAX_QUOTE_CENTS = 100_000_000_000;
const text = (max: number) => z.string().trim().max(max, `O texto não pode exceder ${max} caracteres.`)
  .refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value), "O texto contém caracteres inválidos.");
const decimal = (max: number, precision: number, label: string) => z.number()
  .finite(`${label}: introduza um número válido.`)
  .min(0, `${label}: o valor não pode ser negativo.`)
  .max(max, `${label}: o valor máximo é ${max}.`)
  .refine((value) => Math.abs(value - Number(value.toFixed(precision))) < 1e-10,
    `${label}: utilize até ${precision} casas decimais.`);
const percentage = (label: string) => decimal(100, 2, label);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Introduza uma data válida.")
  .refine((value) => {
    const parsed = new Date(`${value}T12:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
      && value >= "2000-01-01" && value <= "2100-12-31";
  }, "Introduza uma data válida entre 2000 e 2100.");
const nullableId = z.string().uuid("Identificador inválido.").nullable();

export const quoteImageSchema = z.object({
  id: z.string().uuid("Identificador de imagem inválido."),
  alt: text(240),
  kind: z.enum(["product", "mockup"]),
});

export const quoteAttachmentSchema = z.object({
  id: z.string().uuid("Identificador de anexo inválido."),
  name: text(180).min(1, "Indique o nome do anexo."),
  size: z.number().int().min(1).max(2 * 1024 * 1024, "Cada PDF pode ter até 2 MB."),
  pageCount: z.number().int().min(1).max(12, "Cada PDF pode ter até 12 páginas."),
});

export const quoteInputSchema = z.object({
  title: text(160).min(1, "Indique o título do orçamento."),
  reference: text(120),
  customerId: nullableId,
  sourceRequestId: nullableId,
  customer: z.object({
    name: text(180), company: text(180),
    email: z.union([z.literal(""), z.string().trim().max(254).email("O endereço de e-mail não é válido.")]),
    phone: text(60), taxId: text(40), address: text(600),
    postalCode: text(30), city: text(120), country: text(100),
  }).refine((customer) => Boolean(customer.name || customer.company), {
    message: "Indique o nome do cliente ou da empresa.", path: ["name"],
  }),
  issueDate: date,
  validUntil: z.union([z.literal(""), date]),
  currency: z.literal("EUR"),
  status: z.enum(QUOTE_STATUSES),
  items: z.array(z.object({
    id: z.string().uuid("Identificador de artigo inválido."),
    productId: nullableId, variantId: nullableId,
    reference: text(100), name: text(240).min(1, "Indique a designação de cada artigo."),
    description: text(3000), personalization: text(2000),
    image: quoteImageSchema.nullable().optional(),
    quantity: decimal(1_000_000, 3, "Quantidade").refine((value) => value > 0, "A quantidade tem de ser superior a zero."),
    unit: text(20).min(1, "Indique a unidade."),
    unitPrice: decimal(1_000_000, 6, "Preço unitário"),
    priceIncludesVat: z.boolean(),
    vatRate: percentage("IVA"), vatExemptionReason: text(300),
    discountPercent: percentage("Desconto do artigo"),
  }).superRefine((item, ctx) => {
    if (item.variantId && !item.productId) ctx.addIssue({ code: "custom", path: ["variantId"], message: "A variante tem de pertencer a um artigo do catálogo." });
    if (item.vatRate === 0 && !item.vatExemptionReason) ctx.addIssue({ code: "custom", path: ["vatExemptionReason"], message: "Indique o motivo da aplicação de IVA a 0%." });
  })).max(100, "Cada orçamento pode conter até 100 artigos."),
  attachments: z.array(quoteAttachmentSchema).max(3, "Cada orçamento pode ter até 3 anexos PDF.").optional(),
  discountPercent: percentage("Desconto global"),
  shippingNet: decimal(1_000_000, 2, "Portes"),
  shippingVatRate: percentage("IVA dos portes"),
  shippingVatExemptionReason: text(300),
  paymentTerms: text(1500), deliveryTerms: text(1500), personalizationTerms: text(2000),
  publicNotes: text(5000), internalNotes: text(5000),
}).superRefine((input, ctx) => {
  if (input.validUntil && input.validUntil < input.issueDate) ctx.addIssue({ code: "custom", path: ["validUntil"], message: "A validade não pode ser anterior à data do orçamento." });
  const attachments = input.attachments ?? [];
  if (new Set(attachments.map((attachment) => attachment.id)).size !== attachments.length) ctx.addIssue({ code: "custom", path: ["attachments"], message: "O mesmo anexo não pode ser adicionado duas vezes." });
  if (attachments.reduce((size, attachment) => size + attachment.size, 0) > 2 * 1024 * 1024) ctx.addIssue({ code: "custom", path: ["attachments"], message: "Os anexos do orçamento não podem exceder 2 MB no total." });
  if (input.status !== "draft" && input.items.length === 0) ctx.addIssue({ code: "custom", path: ["items"], message: "Adicione pelo menos um artigo antes de alterar o estado do orçamento." });
  if (new Set(input.items.map((item) => item.id)).size !== input.items.length) ctx.addIssue({ code: "custom", path: ["items"], message: "Existem artigos com identificadores repetidos." });
  if (input.shippingNet > 0 && input.shippingVatRate === 0 && !input.shippingVatExemptionReason) ctx.addIssue({ code: "custom", path: ["shippingVatExemptionReason"], message: "Indique o motivo da aplicação de IVA a 0% nos portes." });
  try { calculateQuote(input); } catch (error) {
    ctx.addIssue({ code: "custom", path: ["items"], message: error instanceof Error ? error.message : "Não foi possível calcular os valores." });
  }
});

const B = BigInt;
const ZERO = B(0);
const ONE = B(1);
const BASIS_POINTS = B(10_000);

function scaled(value: number, places: number): bigint {
  if (!Number.isFinite(value) || value < 0 || value > 1_000_000) throw new Error("Introduza valores numéricos válidos, até 1 000 000.");
  return B(value.toFixed(places).replace(".", ""));
}
function percent(value: number): bigint {
  if (value > 100) throw new Error("As percentagens não podem exceder 100%.");
  return scaled(value, 2);
}
function roundDivide(numerator: bigint, denominator: bigint): bigint {
  return (numerator * B(2) + denominator) / (denominator * B(2));
}
function cents(value: bigint): number {
  if (value < ZERO || value > B(MAX_QUOTE_CENTS)) throw new Error("O valor do orçamento excede o limite permitido de 1 000 000 000 €.");
  return Number(value);
}

export function getQuoteUnitPrices(item: Pick<QuoteItem, "unitPrice" | "priceIncludesVat" | "vatRate">): { net: number; gross: number } {
  const price = scaled(item.unitPrice, 6);
  const rate = percent(item.vatRate);
  const net = item.priceIncludesVat ? roundDivide(price * BASIS_POINTS, BASIS_POINTS + rate) : price;
  const gross = item.priceIncludesVat ? price : roundDivide(price * (BASIS_POINTS + rate), BASIS_POINTS);
  return { net: Number(net) / 1_000_000, gross: Number(gross) / 1_000_000 };
}

/**
 * Monetary calculation is performed with integers, rounded half-up per line.
 * VAT-inclusive input keeps the entered gross line amount, extracting VAT from it.
 * Line discounts use the entered price basis. The global discount is allocated
 * over net article values by largest remainder; shipping is not discounted.
 * VAT on inclusive lines is reduced in proportion to the allocated net discount.
 */
export function calculateQuote(input: QuoteInput): QuoteTotals {
  if (input.items.length > 100) throw new Error("Cada orçamento pode conter até 100 artigos.");
  const globalRate = percent(input.discountPercent);
  const intermediate = input.items.map((item) => {
    const vatRate = percent(item.vatRate);
    const basisSubtotal = roundDivide(scaled(item.quantity, 3) * scaled(item.unitPrice, 6), B(10_000_000));
    const basisDiscount = roundDivide(basisSubtotal * percent(item.discountPercent), BASIS_POINTS);
    const basisAfterDiscount = basisSubtotal - basisDiscount;
    const subtotalNet = item.priceIncludesVat ? roundDivide(basisSubtotal * BASIS_POINTS, BASIS_POINTS + vatRate) : basisSubtotal;
    const afterLineNet = item.priceIncludesVat ? roundDivide(basisAfterDiscount * BASIS_POINTS, BASIS_POINTS + vatRate) : basisAfterDiscount;
    const afterLineVat = item.priceIncludesVat ? basisAfterDiscount - afterLineNet : roundDivide(afterLineNet * vatRate, BASIS_POINTS);
    return {
      item, vatRate, subtotalNet, afterLineNet, afterLineVat,
      globalDiscount: (afterLineNet * globalRate) / BASIS_POINTS,
      remainder: (afterLineNet * globalRate) % BASIS_POINTS,
    };
  });
  const sum = (values: bigint[]) => values.reduce((total, value) => total + value, ZERO);
  const afterLinesNet = sum(intermediate.map((line) => line.afterLineNet));
  const documentDiscount = roundDivide(afterLinesNet * globalRate, BASIS_POINTS);
  let pennies = documentDiscount - sum(intermediate.map((line) => line.globalDiscount));
  const ordered = intermediate.map((line, index) => ({ index, remainder: line.remainder }))
    .sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  for (const { index } of ordered) {
    if (pennies <= ZERO) break;
    intermediate[index].globalDiscount += ONE;
    pennies -= ONE;
  }

  const taxes = new Map<number, QuoteTaxBreakdown>();
  function addTax(rate: number, net: number, vat: number) {
    const entry = taxes.get(rate) ?? { rate, netCents: 0, vatCents: 0, grossCents: 0 };
    entry.netCents += net; entry.vatCents += vat; entry.grossCents += net + vat;
    taxes.set(rate, entry);
  }
  const lines: QuoteLineTotals[] = intermediate.map((line) => {
    const net = line.afterLineNet - line.globalDiscount;
    const vat = line.item.priceIncludesVat
      ? (line.afterLineNet === ZERO ? ZERO : roundDivide(line.afterLineVat * net, line.afterLineNet))
      : roundDivide(net * line.vatRate, BASIS_POINTS);
    const unit = getQuoteUnitPrices(line.item);
    const result = {
      id: line.item.id, unitNet: unit.net, unitGross: unit.gross,
      subtotalNetCents: cents(line.subtotalNet),
      lineDiscountCents: cents(line.subtotalNet - line.afterLineNet),
      documentDiscountCents: cents(line.globalDiscount),
      netCents: cents(net), vatCents: cents(vat), grossCents: cents(net + vat),
    };
    addTax(line.item.vatRate, result.netCents, result.vatCents);
    return result;
  });
  const shippingNet = scaled(input.shippingNet, 2);
  const shippingVat = roundDivide(shippingNet * percent(input.shippingVatRate), BASIS_POINTS);
  if (shippingNet > ZERO) addTax(input.shippingVatRate, cents(shippingNet), cents(shippingVat));
  const subtotalNet = sum(intermediate.map((line) => line.subtotalNet));
  const lineDiscount = subtotalNet - afterLinesNet;
  const itemsNet = afterLinesNet - documentDiscount;
  const totalVat = sum(lines.map((line) => B(line.vatCents))) + shippingVat;
  const totalNet = itemsNet + shippingNet;
  return {
    lines, subtotalNetCents: cents(subtotalNet), lineDiscountCents: cents(lineDiscount),
    documentDiscountCents: cents(documentDiscount), discountCents: cents(lineDiscount + documentDiscount),
    itemsNetCents: cents(itemsNet), shippingNetCents: cents(shippingNet), shippingVatCents: cents(shippingVat),
    netCents: cents(totalNet), vatCents: cents(totalVat), grossCents: cents(totalNet + totalVat),
    taxes: [...taxes.values()].sort((a, b) => a.rate - b.rate),
  };
}

export function quoteToday(): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => parts.find((value) => value.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
export function isQuoteExpired(document: Pick<QuoteInput, "status" | "validUntil">): boolean {
  return document.status === "sent" && Boolean(document.validUntil) && document.validUntil < quoteToday();
}
export function formatQuoteMoney(valueCents: number): string {
  return new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" }).format(valueCents / 100);
}
export function createEmptyQuoteItem(): QuoteItem {
  return {
    id: globalThis.crypto.randomUUID(), productId: null, variantId: null, reference: "", name: "",
    description: "", personalization: "", image: null, quantity: 1, unit: "un.", unitPrice: 0,
    priceIncludesVat: false, vatRate: 23, vatExemptionReason: "", discountPercent: 0,
  };
}
export function createEmptyQuote(): QuoteInput {
  const today = quoteToday();
  const expiry = new Date(`${today}T12:00:00Z`);
  expiry.setUTCDate(expiry.getUTCDate() + 30);
  return {
    title: "Proposta comercial", reference: "", customerId: null, sourceRequestId: null,
    customer: { name: "", company: "", email: "", phone: "", taxId: "", address: "", postalCode: "", city: "", country: "Portugal" },
    issueDate: today, validUntil: expiry.toISOString().slice(0, 10), currency: "EUR", status: "draft", items: [], attachments: [],
    discountPercent: 0, shippingNet: 0, shippingVatRate: 23, shippingVatExemptionReason: "",
    paymentTerms: "", deliveryTerms: "", personalizationTerms: "", publicNotes: "", internalNotes: "",
  };
}
