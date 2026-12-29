"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { assertAdminAccess } from "@/lib/auth/assert-admin";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getEffectiveMinimumOrderQuantity } from "@/lib/commerce/minimum-order-quantity";
import { calculateQuote, createEmptyQuote, quoteInputSchema } from "./model";
import { getQuote } from "./data";
import { validateQuoteImages } from "./images";
import { validateQuoteAttachments } from "./attachments";
import type {
  QuoteActionResult, QuoteCatalogProduct, QuoteCustomerOption, QuoteInput, QuoteRecord,
} from "./types";

const uuid = z.string().uuid();
const revisionSchema = z.number().int().positive().max(2_147_483_646);
const searchSchema = z.string().trim().max(150).refine((value) => !/[\u0000-\u001f\u007f]/.test(value));

function failure<T>(error: string): QuoteActionResult<T> { return { ok: false, error }; }
function refresh(id: string) {
  revalidatePath("/admin/orcamentos");
  revalidatePath(`/admin/orcamentos/${id}`);
}
function mutationError(error: { code?: string; message?: string }): string {
  if (error.code === "40001") return "Este orçamento foi alterado noutra sessão. Reabra-o antes de guardar as suas alterações.";
  if (error.code === "P0002") return "O orçamento já não está disponível.";
  if (error.message === "QUOTE_ARCHIVED") return "Reative o orçamento antes de o editar.";
  if (error.message === "QUOTE_PRODUCT_INVALID") return "Um artigo ou uma variante já não pertence ao catálogo indicado. Reveja os artigos do orçamento.";
  if (error.message === "QUOTE_CUSTOMER_INVALID") return "O cliente associado já não está disponível. Selecione outro cliente ou utilize os dados preenchidos sem associação.";
  if (error.message === "QUOTE_REQUEST_INVALID") return "O pedido de origem já não está disponível.";
  if (error.message === "QUOTE_IMAGE_INVALID") return "Uma miniatura já não está disponível. Escolha outra fotografia ou remova a imagem do artigo.";
  if (error.message === "QUOTE_ATTACHMENT_INVALID") return "Um anexo já não está disponível ou não é válido. Volte a carregá-lo ou remova-o do orçamento.";
  if (error.code === "42501") return "Não foi possível confirmar a autorização para esta alteração.";
  if (["22023", "22P02", "23514", "23503", "22003"].includes(error.code ?? "")) return "Os dados do orçamento não são válidos. Reveja os artigos, os valores e as datas.";
  return "Não foi possível guardar o orçamento. Tente novamente.";
}

async function mutate(
  actor: string,
  action: "save" | "duplicate" | "archive",
  id: string | null,
  expectedRevision: number | null,
  document: QuoteInput | null,
  archived: boolean | null = null,
): Promise<QuoteActionResult<QuoteRecord>> {
  if (document && !(await validateQuoteImages(document.items))) {
    return failure("Uma miniatura já não está disponível. Escolha outra fotografia ou remova a imagem do artigo.");
  }
  if (document) {
    try { await validateQuoteAttachments(document.attachments); }
    catch { return failure("Um anexo já não está disponível ou não é válido. Volte a carregá-lo ou remova-o do orçamento."); }
  }
  // Totals, actor, number and revision are never accepted from the browser.
  const result = await createSupabaseAdminClient().rpc("admin_quote_mutate", {
    p_actor: actor, p_action: action, p_id: id, p_expected_revision: expectedRevision,
    p_document: document, p_totals: document ? calculateQuote(document) : null, p_archived: archived,
  });
  if (result.error) return failure(mutationError(result.error));
  const saved = result.data as QuoteRecord;
  if (!saved?.id || !saved.number || !Number.isInteger(saved.revision)) return failure("Não foi possível confirmar a gravação. Atualize a lista antes de tentar novamente.");
  refresh(saved.id);
  if (id && id !== saved.id) revalidatePath(`/admin/orcamentos/${id}`);
  return { ok: true, data: saved };
}

export async function saveQuoteAction(input: unknown, id?: string, expectedRevision?: number): Promise<QuoteActionResult<QuoteRecord>> {
  const { userId } = await assertAdminAccess("/admin/orcamentos");
  if (id !== undefined && (!uuid.safeParse(id).success || !revisionSchema.safeParse(expectedRevision).success)) {
    return failure("O identificador ou a revisão do orçamento não é válido. Reabra o orçamento.");
  }
  if (id === undefined && expectedRevision !== undefined) return failure("O novo orçamento não pode indicar uma revisão existente.");
  const parsed = quoteInputSchema.safeParse(input);
  if (!parsed.success) return failure([...new Set(parsed.error.issues.map((issue) => issue.message))].slice(0, 4).join(" "));
  try { return await mutate(userId, "save", id ?? null, expectedRevision ?? null, parsed.data); }
  catch { return failure("Não foi possível guardar o orçamento. Tente novamente."); }
}

export async function duplicateQuoteAction(id: string, expectedRevision: number): Promise<QuoteActionResult<QuoteRecord>> {
  const { userId } = await assertAdminAccess("/admin/orcamentos");
  if (!uuid.safeParse(id).success || !revisionSchema.safeParse(expectedRevision).success) return failure("O orçamento ou a revisão não é válido.");
  try {
    const original = await getQuote(id);
    if (!original) return failure("O orçamento já não está disponível.");
    if (original.revision !== expectedRevision) return failure(mutationError({ code: "40001" }));
    const dates = createEmptyQuote();
    const input = {
      ...original.document, status: "draft", issueDate: dates.issueDate, validUntil: dates.validUntil,
      items: original.document.items.map((item) => ({ ...item, id: crypto.randomUUID() })),
    };
    const parsed = quoteInputSchema.safeParse(input);
    if (!parsed.success) return failure("O orçamento original contém dados que precisam de revisão antes de ser duplicado.");
    // The RPC rechecks the original's revision under a row lock before allocating a number.
    return await mutate(userId, "duplicate", id, expectedRevision, parsed.data);
  } catch { return failure("Não foi possível duplicar o orçamento. Tente novamente."); }
}

export async function setQuoteArchiveAction(id: string, expectedRevision: number, archived: boolean): Promise<QuoteActionResult<QuoteRecord>> {
  const { userId } = await assertAdminAccess("/admin/orcamentos");
  if (!uuid.safeParse(id).success || !revisionSchema.safeParse(expectedRevision).success || typeof archived !== "boolean") return failure("O pedido de arquivo não é válido.");
  try { return await mutate(userId, "archive", id, expectedRevision, null, archived); }
  catch { return failure("Não foi possível alterar o arquivo do orçamento. Tente novamente."); }
}

// Literal regex avoids PostgREST's LIKE alias (* -> %) and accepts punctuation
// without widening the search. Quoted values protect the surrounding OR syntax.
function regexPattern(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
function filterLiteral(value: string): string { return `"${regexPattern(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`; }
function first<T>(value: T | T[] | null | undefined): T | null { return Array.isArray(value) ? value[0] ?? null : value ?? null; }
function clean(value: string | null | undefined, length: number): string {
  return (value ?? "").replace(/<[^>]*>/g, "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, length);
}
type Price = {
  id: string; variant_id: string | null; final_price: number | string; currency: string;
  quantity_min: number; quantity_max: number | null; valid_from: string; valid_until: string | null;
  calculated_at: string | null; override_updated_at: string | null;
};
type CatalogRow = {
  id: string; sku: string; name: string; short_description: string | null; description: string | null;
  catalog_source: string; min_order_quantity: number; commercial_min_order_quantity: number | null; shipping_profile: string;
  product_commercial_identities: {
    public_reference: string; review_status: string; translations: { pt?: { name?: string; description?: string } };
  } | null;
  product_variants: {
    id: string; color_name: string | null; size: string | null; capacity: string | null;
    variant_commercial_identities: { public_reference: string } | { public_reference: string }[] | null;
  }[];
  product_prices: Price[];
};

function catalogueProduct(row: CatalogRow, quantity: number, now: number): QuoteCatalogProduct {
  const identity = first(row.product_commercial_identities);
  const translated = identity?.review_status === "ready" ? identity.translations.pt : undefined;
  const manual = row.catalog_source === "manual";
  const reference = identity?.public_reference || (manual ? row.sku : "");
  const variants = (row.product_variants ?? []).map((variant, index) => ({
    id: variant.id,
    reference: first(variant.variant_commercial_identities)?.public_reference || "",
    label: clean([variant.color_name, variant.size, variant.capacity].filter(Boolean).join(" · "), 180) || `Variante ${index + 1}`,
  }));
  const variantIds = new Set(variants.map((variant) => variant.id));
  const latest = (price: Price) => Math.max(...[price.valid_from, price.calculated_at, price.override_updated_at]
    .map((value) => value ? Date.parse(value) : 0).filter(Number.isFinite));
  const valid = (row.product_prices ?? []).filter((price) => {
    const value = Number(price.final_price);
    return price.currency === "EUR" && Number.isFinite(value) && value >= 0 && value <= 1_000_000
      && Date.parse(price.valid_from) <= now && (!price.valid_until || Date.parse(price.valid_until) > now)
      && (price.variant_id === null || variantIds.has(price.variant_id));
  }).sort((a, b) => b.quantity_min - a.quantity_min || latest(b) - latest(a) || a.id.localeCompare(b.id));
  const tiers = new Map<string, QuoteCatalogProduct["priceTiers"][number]>();
  for (const price of valid) {
    const key = `${price.variant_id ?? "product"}:${price.quantity_min}:${price.quantity_max ?? ""}`;
    if (!tiers.has(key)) tiers.set(key, {
      quantityMin: price.quantity_min, quantityMax: price.quantity_max,
      unitPriceNet: Number(Number(price.final_price).toFixed(6)), variantId: price.variant_id,
    });
  }
  const priceTiers = [...tiers.values()];
  const applicable = priceTiers.find((price) => price.variantId === null && quantity >= price.quantityMin && (price.quantityMax === null || quantity <= price.quantityMax));
  return {
    productId: row.id, reference: clean(reference, 100),
    name: clean(manual ? row.name : translated?.name || `Produto ${reference || "do catálogo"}`, 240),
    description: clean(manual ? row.short_description || row.description : translated?.description, 3000),
    unitPriceNet: applicable?.unitPriceNet ?? null,
    minQuantity: getEffectiveMinimumOrderQuantity(row.min_order_quantity, row.shipping_profile, row.commercial_min_order_quantity),
    variants, priceTiers,
  };
}

export async function searchQuoteCatalogAction(q: string, quantity = 1): Promise<QuoteActionResult<QuoteCatalogProduct[]>> {
  await assertAdminAccess("/admin/orcamentos");
  const parsed = searchSchema.safeParse(q);
  if (!parsed.success || typeof quantity !== "number" || !Number.isFinite(quantity) || quantity <= 0 || quantity > 1_000_000) return failure("Indique uma pesquisa até 150 caracteres e uma quantidade válida.");
  if (parsed.data.length < 2) return { ok: true, data: [] };
  try {
    const db = createSupabaseAdminClient();
    const literal = filterLiteral(parsed.data);
    const [identities, manual, variantMatches] = await Promise.all([
      db.from("admin_commercial_identity_catalog").select("product_id")
        .eq("is_active", true).eq("product_status", "active").is("deleted_at", null)
        .or(`public_reference.imatch.${literal},translations->pt->>name.imatch.${literal},supplier_name.imatch.${literal}`)
        .order("public_reference").limit(20),
      db.from("products").select("id").eq("catalog_source", "manual").eq("is_active", true).eq("status", "active").is("deleted_at", null)
        .or(`name.imatch.${literal},sku.imatch.${literal}`).order("name").limit(20),
      db.from("variant_commercial_identities").select("product_variants!inner(product_id)")
        .regexIMatch("public_reference", regexPattern(parsed.data)).limit(20),
    ]);
    if (identities.error || manual.error || variantMatches.error) return failure("Não foi possível pesquisar o catálogo.");
    const variantProducts = (variantMatches.data ?? []).flatMap((row) => {
      const variant = first(row.product_variants as unknown as { product_id: string } | { product_id: string }[]);
      return variant ? [variant.product_id] : [];
    });
    const ids = [...new Set([...(identities.data ?? []).map((row) => row.product_id), ...(manual.data ?? []).map((row) => row.id), ...variantProducts])].slice(0, 20);
    if (!ids.length) return { ok: true, data: [] };
    const result = await db.from("products").select(`id,sku,name,short_description,description,catalog_source,min_order_quantity,commercial_min_order_quantity,shipping_profile,
      product_commercial_identities(public_reference,review_status,translations),
      product_variants(id,color_name,size,capacity,variant_commercial_identities(public_reference)),
      product_prices(id,variant_id,final_price,currency,quantity_min,quantity_max,valid_from,valid_until,calculated_at,override_updated_at)`)
      .in("id", ids).eq("is_active", true).eq("status", "active").is("deleted_at", null)
      .eq("product_variants.is_active", true).eq("product_prices.currency", "EUR")
      .order("id", { referencedTable: "product_variants" }).limit(20);
    if (result.error) return failure("Não foi possível carregar os artigos encontrados.");
    const now = Date.now();
    const products = ((result.data ?? []) as unknown as CatalogRow[]).map((row) => catalogueProduct(row, quantity, now));
    products.sort((a, b) => ids.indexOf(a.productId) - ids.indexOf(b.productId));
    return { ok: true, data: products };
  } catch { return failure("Não foi possível pesquisar o catálogo. Tente novamente."); }
}

export async function searchQuoteCustomersAction(q: string): Promise<QuoteActionResult<QuoteCustomerOption[]>> {
  await assertAdminAccess("/admin/orcamentos");
  const parsed = searchSchema.safeParse(q);
  if (!parsed.success) return failure("A pesquisa deve ter até 150 caracteres.");
  if (parsed.data.length < 2) return { ok: true, data: [] };
  try {
    const db = createSupabaseAdminClient();
    const literal = filterLiteral(parsed.data);
    const customers = await db.from("profiles").select("id,full_name,email,phone,company_name,tax_id,billing_email")
      .eq("role", "customer").eq("is_active", true)
      .or(`full_name.imatch.${literal},email.imatch.${literal},company_name.imatch.${literal},tax_id.imatch.${literal}`)
      .order("full_name").order("id").limit(20);
    if (customers.error) return failure("Não foi possível pesquisar os clientes.");
    if (!customers.data?.length) return { ok: true, data: [] };
    const addresses = await db.from("customer_addresses")
      .select("user_id,company_name,tax_id,contact_name,contact_email,contact_phone,address_line_1,address_line_2,postal_code,city,country_code,is_default,updated_at")
      .in("user_id", customers.data.map((customer) => customer.id)).eq("address_type", "billing")
      .order("is_default", { ascending: false }).order("updated_at", { ascending: false }).limit(500);
    if (addresses.error) return failure("Não foi possível carregar as moradas dos clientes.");
    return { ok: true, data: customers.data.map((customer) => {
      const address = addresses.data?.find((row) => row.user_id === customer.id);
      return {
        id: customer.id,
        customer: {
          name: clean(address?.contact_name || customer.full_name, 180), company: clean(address?.company_name || customer.company_name, 180),
          email: clean(customer.billing_email || address?.contact_email || customer.email, 254),
          phone: clean(address?.contact_phone || customer.phone, 60), taxId: clean(address?.tax_id || customer.tax_id, 40),
          address: clean([address?.address_line_1, address?.address_line_2].filter(Boolean).join("\n"), 600),
          postalCode: clean(address?.postal_code, 30), city: clean(address?.city, 120),
          country: address?.country_code === "PT" ? "Portugal" : clean(address?.country_code || "Portugal", 100),
        },
      };
    }) };
  } catch { return failure("Não foi possível pesquisar os clientes. Tente novamente."); }
}
