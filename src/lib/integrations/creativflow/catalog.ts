import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { publicMediaUrl } from "@/lib/catalog-identity/public";
import { getEffectiveMinimumOrderQuantity } from "@/lib/commerce/minimum-order-quantity";
import { MAINLAND_VAT_RATE } from "@/lib/markets/policy";

export const CATALOG_ORIGIN = "https://360-merchandising.com";
export const CATALOG_LIMITS = { products: 20, variants: 50, prices: 40, stocks: 20, options: 24, bodyBytes: 8192 } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export type CatalogInput = { query: string; productId: string | null; variantId: string | null; quantity: number; locale: "pt" | "en" };

export class CatalogRequestError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}

/** Hashes the presented token before a fixed-length, constant-time comparison. */
export function authorizeCatalog(header: string | null, configuredHash: string | undefined): void {
  if (!configuredHash || !/^[a-f0-9]{64}$/i.test(configuredHash)) {
    throw new CatalogRequestError(503, "CATALOG_NOT_CONFIGURED", "A integração de catálogo ainda não está disponível.");
  }
  const token = /^Bearer ([^\s]{32,512})$/i.exec(header ?? "")?.[1] ?? "";
  const received = createHash("sha256").update(token, "utf8").digest();
  const expected = Buffer.from(configuredHash, "hex");
  if (!timingSafeEqual(received, expected) || !token) {
    throw new CatalogRequestError(401, "CATALOG_UNAUTHORIZED", "Credencial de integração inválida.");
  }
}

export async function readCatalogBody(request: Request): Promise<unknown> {
  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") throw new CatalogRequestError(415, "JSON_REQUIRED", "Utilize um pedido JSON.");
  const declared = request.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > CATALOG_LIMITS.bodyBytes)) {
    throw new CatalogRequestError(413, "CATALOG_BODY_TOO_LARGE", "O pedido excede o limite permitido.");
  }
  if (!request.body) throw new CatalogRequestError(400, "CATALOG_INVALID_JSON", "Pedido JSON inválido.");
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > CATALOG_LIMITS.bodyBytes) {
        await reader.cancel();
        throw new CatalogRequestError(413, "CATALOG_BODY_TOO_LARGE", "O pedido excede o limite permitido.");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try {
    const bytes = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch { throw new CatalogRequestError(400, "CATALOG_INVALID_JSON", "Pedido JSON inválido."); }
}

export function parseCatalogInput(value: unknown): CatalogInput {
  const invalid = (message: string): never => { throw new CatalogRequestError(400, "CATALOG_INVALID_INPUT", message); };
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("Indique os dados da pesquisa.");
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some(key => !["query", "product_id", "variant_id", "quantity", "locale"].includes(key))) invalid("O pedido contém campos não suportados.");
  const identifier = (field: string) => {
    if (body[field] === undefined || body[field] === null || body[field] === "") return null;
    if (typeof body[field] !== "string" || !UUID.test(body[field] as string)) invalid("O identificador do produto ou da variante é inválido.");
    return (body[field] as string).toLowerCase();
  };
  const productId = identifier("product_id"), variantId = identifier("variant_id");
  if (variantId && !productId) invalid("Selecione um produto antes de indicar a variante.");
  if (body.query !== undefined && typeof body.query !== "string") invalid("A pesquisa deve ser texto.");
  const query = ((body.query as string | undefined) ?? "").trim().replace(/\s+/g, " ");
  if (query.length > 150 || /[\u0000-\u001f\u007f]/.test(query)) invalid("A pesquisa deve ter até 150 caracteres.");
  if (!productId && (query.length < 2 || (query.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 2)) invalid("Escreva pelo menos dois caracteres para pesquisar.");
  const quantity = body.quantity ?? 1;
  if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > 1_000_000) invalid("Indique uma quantidade inteira entre 1 e 1 000 000.");
  const locale = body.locale ?? "pt";
  if (locale !== "pt" && locale !== "en") invalid("O idioma deve ser português ou inglês.");
  return { query, productId, variantId, quantity: quantity as number, locale: locale as "pt" | "en" };
}

type Price = {
  variant_id: string | null; final_price: number | string; quantity_min: number; quantity_max: number | null; currency: string;
  valid_from: string | null; valid_until: string | null; calculated_at: string | null; source_updated_at: string | null; override_updated_at: string | null;
};
type Stock = { variant_id: string | null; available_quantity: number; last_synced_at: string | null; updated_at: string | null };
type Variant = { id: string; color_name: string | null; size: string | null; is_active: boolean };
type Customization = { variant_id: string | null; customization_type_name: string | null; location_name: string | null; max_colors: number | null; is_active: boolean };
type Identity = { public_reference: string; review_status: string; public_name: string | null; public_description: string | null };
export type CatalogProductRow = {
  id: string; supplier_id: string | null; name: string; slug: string; short_description: string | null; description: string | null;
  status: string; is_active: boolean; is_purchasable: boolean; deleted_at: string | null; updated_at: string | null;
  is_customizable: boolean; min_order_quantity: number; commercial_min_order_quantity: number | null; shipping_profile: string;
  product_commercial_identities: Identity | Identity[] | null; product_variants: Variant[] | null;
  product_prices: Price[] | null; product_stocks: Stock[] | null; product_customization_options: Customization[] | null;
};

export type CatalogProduct = {
  id: string; name: string; description: string; product_url: string; image_url: string;
  variant_id: string | null; variants: { id: string; label: string }[]; quantity: number; minimum_quantity: number;
  unit_net_cents: number | null; vat_bps: number; tax_basis: "Portugal Continental"; currency: "EUR";
  price_verified: boolean; price_updated_at: string | null; updated_at: string | null; stock_updated_at: string | null;
  available_quantity: number | null; availability: string; delivery: string;
  customization_options: { name: string; location: string; max_colors: number | null }[];
  personalization_net_cents: 0 | null; personalization_verified: boolean;
};

function cleanText(value: unknown, length: number): string {
  return typeof value === "string" ? value.replace(/<[^>]*>/g, "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, length) : "";
}
function validTimestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value); return Number.isFinite(time) ? time : null;
}
function latestTimestamp(values: (string | null | undefined)[], now: number): string | null {
  const times = values.map(validTimestamp).filter((value): value is number => value !== null && value <= now);
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
}
function priceFor(rows: Price[], variantId: string | null, quantity: number, now: number): Price | null {
  // An incomplete list or conflicting overlapping tiers is not a verified price.
  if (rows.length >= CATALOG_LIMITS.prices) return null;
  const specific = variantId ? rows.filter(row => row.variant_id === variantId) : [];
  const scoped = specific.length ? specific : rows.filter(row => row.variant_id === null);
  const matches = scoped.filter(row => {
    const from = validTimestamp(row.valid_from), until = validTimestamp(row.valid_until), amount = Number(row.final_price);
    return row.currency === "EUR" && Number.isFinite(amount) && amount > 0 && amount <= 10_000_000 &&
      Number.isInteger(row.quantity_min) && row.quantity_min >= 1 && quantity >= row.quantity_min &&
      (row.quantity_max === null || Number.isInteger(row.quantity_max) && quantity <= row.quantity_max) &&
      (row.valid_from === null || from !== null && from <= now) && (row.valid_until === null || until !== null && until > now);
  });
  if (!matches.length || new Set(matches.map(row => Math.round(Number(row.final_price) * 100))).size > 1) return null;
  return [...matches].sort((a, b) => (validTimestamp(latestTimestamp([b.override_updated_at, b.calculated_at, b.source_updated_at], now)) ?? 0) - (validTimestamp(latestTimestamp([a.override_updated_at, a.calculated_at, a.source_updated_at], now)) ?? 0))[0];
}

/** Construct the public contract explicitly. Never spread a database row. */
export function publicCatalogProduct(row: CatalogProductRow, input: CatalogInput, now = Date.now()): CatalogProduct | null {
  if (!UUID.test(row.id) || !row.is_active || !row.is_purchasable || row.status !== "active" || row.deleted_at !== null) return null;
  const copy = (pt: string, en: string) => input.locale === "pt" ? pt : en;
  const identity = Array.isArray(row.product_commercial_identities) ? row.product_commercial_identities[0] : row.product_commercial_identities;
  let name: string, description: string, publicSlug: string;
  if (row.supplier_id) {
    if (!identity || !/^360-[A-F0-9]{12}$/i.test(identity.public_reference)) return null;
    publicSlug = identity.public_reference.toLowerCase();
    name = identity.review_status === "ready" ? cleanText(identity.public_name, 250) : "";
    name ||= `${copy("Produto", "Product")} ${identity.public_reference}`;
    description = identity.review_status === "ready" ? cleanText(identity.public_description, 5000) : "";
  } else {
    if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,199}$/u.test(row.slug)) return null;
    name = cleanText(row.name, 250); if (!name) return null;
    description = cleanText(row.short_description || row.description, 5000); publicSlug = row.slug;
  }
  const variants = (row.product_variants ?? []).filter(variant => variant.is_active && UUID.test(variant.id)).slice(0, CATALOG_LIMITS.variants);
  const selectedVariant = input.variantId ? variants.find(variant => variant.id === input.variantId) : null;
  if (input.variantId && !selectedVariant) return null;
  const variantId = selectedVariant?.id ?? null, needsVariant = variants.length > 0 && !variantId;
  const minimum = getEffectiveMinimumOrderQuantity(row.min_order_quantity, row.shipping_profile, row.commercial_min_order_quantity);
  const price = !needsVariant && input.quantity >= minimum ? priceFor(row.product_prices ?? [], variantId, input.quantity, now) : null;
  const rawStocks = row.product_stocks ?? [];
  const stocks = !needsVariant && rawStocks.length < CATALOG_LIMITS.stocks ? rawStocks.filter(stock => stock.variant_id === variantId) : [];
  const stockKnown = stocks.length > 0 && stocks.every(stock => Number.isSafeInteger(stock.available_quantity) && stock.available_quantity >= 0);
  const available = stockKnown ? stocks.reduce((total, stock) => total + stock.available_quantity, 0) : null;
  const stockTimes = stocks.map(stock => latestTimestamp([stock.last_synced_at, stock.updated_at], now));
  const stockUpdated = stockKnown && stockTimes.every(Boolean) ? new Date(Math.min(...stockTimes.map(value => Date.parse(value!)))).toISOString() : null;
  const options = row.is_customizable ? (row.product_customization_options ?? []).filter(option => option.is_active && (option.variant_id === null || option.variant_id === variantId)) : [];
  const uniqueOptions = new Map<string, CatalogProduct["customization_options"][number]>();
  for (const option of options) {
    const name = cleanText(option.customization_type_name, 160); if (!name) continue;
    const location = cleanText(option.location_name, 160), max = option.max_colors;
    const max_colors = typeof max === "number" && Number.isInteger(max) && max > 0 && max <= 100 ? max : null;
    uniqueOptions.set(JSON.stringify([name, location, max_colors]), { name, location, max_colors });
  }
  return {
    id: row.id, name, description,
    product_url: `${CATALOG_ORIGIN}${input.locale === "en" ? "/en" : ""}/produto/${encodeURIComponent(publicSlug)}`,
    image_url: new URL(publicMediaUrl(row.id), CATALOG_ORIGIN).href,
    variant_id: variantId,
    variants: variants.map((variant, index) => ({ id: variant.id, label: [cleanText(variant.color_name, 100), cleanText(variant.size, 50)].filter(Boolean).join(" · ") || `${copy("Variante", "Variant")} ${index + 1}` })),
    quantity: input.quantity, minimum_quantity: minimum,
    unit_net_cents: price ? Math.round(Number(price.final_price) * 100) : null,
    vat_bps: Math.round(MAINLAND_VAT_RATE * 10000), tax_basis: "Portugal Continental", currency: "EUR",
    price_verified: price !== null,
    price_updated_at: price ? latestTimestamp([price.override_updated_at, price.calculated_at, price.source_updated_at], now) : null,
    updated_at: latestTimestamp([row.updated_at], now),
    stock_updated_at: stockUpdated, available_quantity: available,
    availability: needsVariant ? copy("Selecione uma variante para consultar a disponibilidade.", "Select a variant to check availability.") :
      available === null ? copy("Disponibilidade por confirmar.", "Availability to be confirmed.") :
      available >= input.quantity ? copy("Stock indicado suficiente para a quantidade; sujeito a confirmação na encomenda.", "Reported stock covers the quantity; subject to confirmation when ordering.") :
      copy("Stock indicado insuficiente para a quantidade; confirme alternativas e reposição.", "Reported stock does not cover the quantity; confirm alternatives and replenishment."),
    delivery: copy("Prazo de entrega por confirmar para a quantidade, personalização e destino. Os portes e o IVA aplicável dependem da morada e das condições da encomenda.", "Confirm delivery time for the quantity, customisation and destination. Shipping and applicable VAT depend on the address and order conditions."),
    customization_options: [...uniqueOptions.values()].slice(0, CATALOG_LIMITS.options),
    personalization_net_cents: row.is_customizable === false ? 0 : null,
    personalization_verified: row.is_customizable === false,
  };
}
