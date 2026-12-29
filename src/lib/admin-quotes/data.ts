import "server-only";

import { z } from "zod";
import { assertAdminAccess } from "@/lib/auth/assert-admin";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createEmptyQuote, createEmptyQuoteItem, quoteToday } from "./model";
import {
  QUOTE_STATUSES,
  type QuoteHistoryEntry,
  type QuoteInput,
  type QuoteListFilters,
  type QuoteListResult,
  type QuoteRecord,
  type QuoteStatus,
  type QuoteSummary,
  type QuoteTotals,
} from "./types";

const uuid = z.string().uuid();
const PAGE_SIZE = 25;
const RECORD_COLUMNS = "id,number,revision,document,totals,archived,created_at,updated_at";

type QuoteRow = {
  id: string;
  number: string;
  revision: number;
  document: QuoteInput;
  totals: QuoteTotals;
  archived: boolean;
  created_at: string;
  updated_at: string;
};

function record(row: QuoteRow): QuoteRecord {
  return {
    id: row.id, number: row.number, revision: row.revision,
    document: row.document, totals: row.totals, archived: row.archived,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

// Escape a literal substring for PostgreSQL regex, then for PostgREST's quoted
// value syntax. Unlike LIKE, imatch does not turn a literal * into a % wildcard.
// Field names and operators are static, never supplied by a caller.
function searchLiteral(value: string): string {
  const pattern = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `"${pattern.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export async function getQuote(id: string, revision?: number): Promise<QuoteRecord | null> {
  await assertAdminAccess("/admin/orcamentos");
  if (!uuid.safeParse(id).success || (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1))) return null;
  const db = createSupabaseAdminClient();
  const result = revision === undefined
    ? await db.from("admin_quotes").select(RECORD_COLUMNS).eq("id", id).maybeSingle<QuoteRow>()
    : await db.from("admin_quote_versions")
      .select("id:quote_id,number:quote_number,revision,document,totals,archived,created_at:quote_created_at,updated_at:created_at")
      .eq("quote_id", id).eq("revision", revision).maybeSingle<QuoteRow>();
  if (result.error) throw new Error("Não foi possível carregar o orçamento.");
  return result.data ? record(result.data) : null;
}

export async function listQuotes(filters: QuoteListFilters = {}): Promise<QuoteListResult> {
  const { userId } = await assertAdminAccess("/admin/orcamentos");
  const db = createSupabaseAdminClient();
  const page = Number.isSafeInteger(filters.page) ? Math.min(100_000, Math.max(1, filters.page!)) : 1;
  const search = typeof filters.q === "string" ? filters.q.trim().slice(0, 150).replace(/[\u0000-\u001f\u007f]/g, "") : "";
  let query = db.from("admin_quotes")
    .select("id,number,revision,title,customer_name,customer_email,status,issue_date,valid_until,net_cents,gross_cents,archived,updated_at", { count: "exact" })
    .eq("archived", filters.archived === true);
  if (search) {
    const literal = searchLiteral(search);
    query = query.or(`number.imatch.${literal},title.imatch.${literal},customer_name.imatch.${literal},customer_email.imatch.${literal}`);
  }
  if (filters.status === "expired") query = query.eq("status", "sent").lt("valid_until", quoteToday());
  else if (QUOTE_STATUSES.includes(filters.status as QuoteStatus)) {
    query = query.eq("status", filters.status!);
    if (filters.status === "sent") query = query.or(`valid_until.is.null,valid_until.gte.${quoteToday()}`);
  }
  const [rows, statistics] = await Promise.all([
    query.order("updated_at", { ascending: false }).order("id").range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1),
    db.rpc("admin_quote_statistics", { p_actor: userId }),
  ]);
  if (rows.error || statistics.error) throw new Error("Não foi possível carregar a lista de orçamentos.");
  const quotes: QuoteSummary[] = (rows.data ?? []).map((row) => ({
    id: row.id, number: row.number, revision: row.revision, title: row.title,
    customerName: row.customer_name, customerEmail: row.customer_email, status: row.status as QuoteStatus,
    issueDate: row.issue_date, validUntil: row.valid_until ?? "",
    netCents: Number(row.net_cents), grossCents: Number(row.gross_cents),
    archived: row.archived, updatedAt: row.updated_at,
  }));
  const stats = statistics.data as QuoteListResult["stats"];
  return {
    quotes, total: rows.count ?? 0, page, pageSize: PAGE_SIZE,
    // These are global statistics of unarchived quotes, independent of filters.
    stats: { draft: Number(stats.draft), sent: Number(stats.sent), accepted: Number(stats.accepted), acceptedGrossCents: Number(stats.acceptedGrossCents) },
  };
}

export async function getQuoteHistory(id: string): Promise<QuoteHistoryEntry[]> {
  await assertAdminAccess("/admin/orcamentos");
  if (!uuid.safeParse(id).success) return [];
  const db = createSupabaseAdminClient();
  const entries: QuoteHistoryEntry[] = [];
  // Page explicitly: PostgREST's default row limit must not silently truncate history.
  for (let offset = 0; ; offset += 500) {
    const result = await db.from("admin_quote_versions")
      .select("revision,event,created_at,actor_name,status,gross_cents")
      .eq("quote_id", id).order("revision", { ascending: false }).range(offset, offset + 499);
    if (result.error) throw new Error("Não foi possível carregar o histórico do orçamento.");
    const rows = result.data ?? [];
    entries.push(...rows.map((row) => ({
      revision: row.revision, event: row.event, createdAt: row.created_at,
      actorName: row.actor_name, status: row.status as QuoteStatus, grossCents: Number(row.gross_cents),
    })));
    if (rows.length < 500) return entries;
  }
}

type Identity = { public_reference: string; review_status: string; translations: { pt?: { name?: string; description?: string } } };
type Price = {
  variant_id: string | null; currency: string; final_price: number | string;
  quantity_min: number; quantity_max: number | null; valid_from: string; valid_until: string | null;
};
type RequestItem = {
  product_id: string | null; variant_id: string | null; product_name: string; quantity: number; personalization_notes: string | null;
  products: {
    id: string; name: string; sku: string; catalog_source: string; short_description: string | null; description: string | null;
    product_commercial_identities: Identity | Identity[] | null; product_prices: Price[];
  } | null;
  product_variants: {
    id: string; color_name: string | null; size: string | null; capacity: string | null;
    variant_commercial_identities: { public_reference: string } | { public_reference: string }[] | null;
  } | null;
};

function first<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}
function clean(value: string | null | undefined, length: number): string {
  return (value ?? "").replace(/<[^>]*>/g, "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, length);
}
function requestItemPrice(item: RequestItem): number | null {
  const now = Date.now();
  const matching = (item.products?.product_prices ?? []).filter((price) => {
    const amount = Number(price.final_price);
    return price.currency === "EUR" && Number.isFinite(amount) && amount >= 0 && amount <= 1_000_000
      && Date.parse(price.valid_from) <= now && (!price.valid_until || Date.parse(price.valid_until) > now)
      && price.quantity_min <= item.quantity && (price.quantity_max === null || price.quantity_max >= item.quantity)
      && (price.variant_id === null || price.variant_id === item.variant_id);
  }).sort((a, b) => Number(b.variant_id !== null) - Number(a.variant_id !== null)
    || b.quantity_min - a.quantity_min || Date.parse(b.valid_from) - Date.parse(a.valid_from));
  return matching.length ? Number(Number(matching[0].final_price).toFixed(6)) : null;
}

export async function getQuoteRequestDraft(id: string): Promise<QuoteInput | null> {
  await assertAdminAccess("/admin/orcamentos");
  if (!uuid.safeParse(id).success) return null;
  const db = createSupabaseAdminClient();
  const request = await db.from("quote_requests")
    .select("id,user_id,contact_name,contact_email,contact_phone,company_name,company_tax_id,subject,message,desired_delivery_date")
    .eq("id", id).maybeSingle();
  if (request.error) throw new Error("Não foi possível carregar o pedido de orçamento.");
  if (!request.data) return null;
  const source = request.data;
  const [items, customer] = await Promise.all([
    db.from("quote_request_items").select(`product_id,variant_id,product_name,quantity,personalization_notes,
      products(id,name,sku,catalog_source,short_description,description,
        product_commercial_identities(public_reference,review_status,translations),
        product_prices(variant_id,currency,final_price,quantity_min,quantity_max,valid_from,valid_until)),
      product_variants(id,color_name,size,capacity,variant_commercial_identities(public_reference))`)
      .eq("quote_request_id", id).order("created_at").order("id").limit(101),
    source.user_id
      ? db.from("profiles").select("id").eq("id", source.user_id).eq("role", "customer").maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (items.error || customer.error) throw new Error("Não foi possível importar os dados do pedido.");
  if ((items.data?.length ?? 0) > 100) throw new Error("O pedido tem mais de 100 artigos. Divida-o em vários orçamentos.");
  const draft = createEmptyQuote();
  draft.sourceRequestId = id;
  draft.customerId = customer.data?.id ?? null;
  draft.title = clean(source.subject, 160) || draft.title;
  draft.customer = {
    ...draft.customer, name: clean(source.contact_name, 180), company: clean(source.company_name, 180),
    email: clean(source.contact_email, 254), phone: clean(source.contact_phone, 60), taxId: clean(source.company_tax_id, 40),
  };
  draft.publicNotes = clean(source.message, 5000);
  if (source.desired_delivery_date) draft.deliveryTerms = `Entrega pretendida em ${source.desired_delivery_date.split("-").reverse().join("/")}, sujeita a confirmação.`;
  const missingPrices: string[] = [];
  draft.items = ((items.data ?? []) as unknown as RequestItem[]).map((item, index) => {
    const product = item.products;
    const identity = first(product?.product_commercial_identities);
    const translated = identity?.review_status === "ready" ? identity.translations.pt : undefined;
    const variantReference = first(item.product_variants?.variant_commercial_identities)?.public_reference;
    const manual = product?.catalog_source === "manual";
    // Never use the request's product_sku: it may be the supplier's private SKU.
    const reference = variantReference || identity?.public_reference || (manual ? product?.sku : "") || "";
    const name = product
      ? (manual ? product.name : translated?.name || `Produto ${identity?.public_reference || "do catálogo"}`)
      : item.product_name;
    const variant = item.product_variants;
    const variantLabel = variant ? [variant.color_name, variant.size, variant.capacity].filter(Boolean).join(" · ") : "";
    const price = requestItemPrice(item);
    if (price === null) missingPrices.push(`linha ${index + 1}: ${clean(name, 100)}`);
    return {
      ...createEmptyQuoteItem(), productId: product?.id ?? null, variantId: product && variant ? variant.id : null,
      reference: clean(reference, 100), name: clean([name, variantLabel].filter(Boolean).join(" · "), 240) || "Artigo do pedido",
      description: clean(manual ? product?.short_description || product?.description : translated?.description, 3000),
      personalization: clean(item.personalization_notes, 2000), quantity: item.quantity,
      unitPrice: price ?? 0,
    };
  });
  if (missingPrices.length) draft.internalNotes = `Confirmar preços antes de enviar: não existe um preço de venda válido para ${missingPrices.join("; ")}. Estas linhas foram importadas com o valor provisório de 0 €; não representam uma oferta gratuita.`.slice(0, 5000);
  return draft;
}
