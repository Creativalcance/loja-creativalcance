import "server-only";
import { unstable_cache } from "next/cache";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { CATALOG_LIMITS, publicCatalogProduct, type CatalogInput, type CatalogProductRow } from "./catalog";

export function catalogSelection(locale: "pt" | "en") {
  return `id,supplier_id,name,slug,short_description,description,status,is_active,is_purchasable,deleted_at,updated_at,
    is_customizable,min_order_quantity,commercial_min_order_quantity,shipping_profile,
    product_commercial_identities(public_reference,review_status,public_name:translations->${locale}->>name,public_description:translations->${locale}->>description),
    product_variants(id,color_name,size,is_active),
    product_prices(variant_id,final_price,quantity_min,quantity_max,currency,valid_from,valid_until,calculated_at,source_updated_at,override_updated_at),
    product_stocks(variant_id,available_quantity,last_synced_at,updated_at),
    product_customization_options(variant_id,customization_type_name,location_name,max_colors,is_active)`;
}

export async function readCatalogRows(input: CatalogInput): Promise<CatalogProductRow[]> {
  // Constructed only after endpoint authentication and input validation.
  const db = createSupabaseAdminClient();
  const signal = AbortSignal.timeout(8000);
  let productId = input.productId;
  if (!productId && /^360-[a-f0-9]{12}$/i.test(input.query)) {
    const identity = await db.from("product_commercial_identities").select("product_id")
      .eq("public_reference", input.query.toUpperCase()).limit(1).abortSignal(signal).maybeSingle();
    if (identity.error) throw new Error("CATALOG_IDENTITY_QUERY_FAILED");
    if (!identity.data) return [];
    productId = identity.data.product_id;
  }
  let query = db.from("products").select(catalogSelection(input.locale))
    .eq("status", "active").eq("is_active", true).eq("is_purchasable", true).is("deleted_at", null)
    .eq("product_variants.is_active", true).eq("product_prices.currency", "EUR").eq("product_customization_options.is_active", true)
    .order("id").order("id", { referencedTable: "product_variants" })
    .order("quantity_min", { referencedTable: "product_prices", ascending: false })
    .limit(input.productId || productId ? 1 : CATALOG_LIMITS.products)
    .limit(CATALOG_LIMITS.variants, { referencedTable: "product_variants" })
    .limit(CATALOG_LIMITS.prices, { referencedTable: "product_prices" })
    .limit(CATALOG_LIMITS.stocks, { referencedTable: "product_stocks" })
    .limit(CATALOG_LIMITS.options, { referencedTable: "product_customization_options" })
    .abortSignal(signal);
  query = productId ? query.eq("id", productId) : query.textSearch("search_vector", input.query, { config: "portuguese", type: "plain" });
  if (input.variantId) {
    query = query.eq("product_variants.id", input.variantId)
      .or(`variant_id.is.null,variant_id.eq.${input.variantId}`, { referencedTable: "product_prices" })
      .eq("product_stocks.variant_id", input.variantId)
      .or(`variant_id.is.null,variant_id.eq.${input.variantId}`, { referencedTable: "product_customization_options" });
  } else {
    query = query.is("product_prices.variant_id", null).is("product_stocks.variant_id", null);
  }
  const result = await query;
  if (result.error) throw new Error("CATALOG_QUERY_FAILED");
  return (result.data ?? []) as unknown as CatalogProductRow[];
}

// The minute is part of the key so a request never receives an old entry during
// stale-while-revalidate. Authentication and request headers are outside cache.
const cachedRows = unstable_cache(async (input: CatalogInput, minute: number) => {
  void minute;
  return readCatalogRows(input);
}, ["creativflow-catalog-read-v1"], { revalidate: 60 });

export async function getCreativflowCatalog(input: CatalogInput) {
  const rows = await cachedRows({ ...input, query: input.productId ? "" : input.query.toLowerCase(), quantity: 1 }, Math.floor(Date.now() / 60_000));
  const now = Date.now();
  const products = rows.map(row => publicCatalogProduct(row, input, now)).filter(product => product !== null).slice(0, CATALOG_LIMITS.products);
  return { products, fetched_at: new Date(now).toISOString() };
}
