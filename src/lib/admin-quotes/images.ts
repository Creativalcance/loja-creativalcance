import "server-only";

import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { buildProductGallery } from "@/lib/catalog/product-gallery";
import {
  isAllowedQuoteImageSource, MAX_QUOTE_IMAGE_PIXELS, MAX_QUOTE_IMAGE_UPLOAD_BYTES,
  MAX_QUOTE_THUMBNAIL_BYTES, QuoteImageError, readQuoteImageBody, selectQuoteCatalogImages,
} from "./image-policy";
import type { QuoteCatalogImages, QuoteImage, QuoteItem } from "./types";

const uuid = z.string().uuid();
const assetId = /^[a-f0-9]{24}$/;
const cleanAlt = (value: string) => value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 240);
const sourceId = (url: string) => createHash("sha256").update(url).digest("hex").slice(0, 24);

async function catalogue(productId: string, variantId: string | null) {
  if (!uuid.safeParse(productId).success || (variantId !== null && !uuid.safeParse(variantId).success)) {
    throw new QuoteImageError("O artigo ou a variante não é válido.");
  }
  const { data, error } = await createSupabaseAdminClient().from("products")
    .select("sku,name,catalog_source,all_image_list:supplier_payload->>AllImageList,product_commercial_identities(public_reference,review_status,translations),product_images(variant_id,external_url,storage_url,image_type,is_primary,sort_order),product_variants(id,color_code,color_name,optional_image_1_url,optional_image_2_url)")
    .eq("id", productId).eq("status", "active").eq("is_active", true).is("deleted_at", null).maybeSingle();
  if (error) throw new QuoteImageError("Não foi possível consultar as fotografias do catálogo.", 503);
  if (!data) throw new QuoteImageError("O artigo já não está disponível no catálogo.", 404);
  const gallery = buildProductGallery({ sku: data.sku, allImageList: data.all_image_list, images: data.product_images, variants: data.product_variants });
  const selection = selectQuoteCatalogImages(gallery, data.product_variants, variantId);
  const images = selection.images.filter((image) => isAllowedQuoteImageSource(image.thumbnailUrl, process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""));
  const identityValue = data.product_commercial_identities;
  const identity = Array.isArray(identityValue) ? identityValue[0] : identityValue;
  const name = data.catalog_source === "manual" ? data.name
    : identity?.review_status === "ready" ? (identity.translations as { pt?: { name?: string } })?.pt?.name : null;
  const alt = cleanAlt([name || "Fotografia do artigo", selection.variant?.color_name].filter(Boolean).join(" · "));
  return { ...selection, images, alt };
}

/** Entry points authenticate first; these helpers are never exported as Server Actions. */
export async function getQuoteCatalogImages(productId: string, variantId: string | null): Promise<QuoteCatalogImages> {
  const selection = await catalogue(productId, variantId);
  const images = selection.images.map((image) => {
    const id = sourceId(image.url);
    const query = new URLSearchParams({ productId, assetId: id });
    if (variantId) query.set("variantId", variantId);
    const matchesVariant = Boolean(selection.key && image.colorKeys.includes(selection.key));
    return {
      id, url: `/api/admin/orcamentos/imagens/catalogo?${query}`,
      alt: cleanAlt(`${selection.alt}${selection.key && !matchesVariant ? " · fotografia geral" : ""}`), matchesVariant,
    };
  });
  const recommendedId = selection.recommended ? sourceId(selection.recommended.url) : null;
  return { images, recommendedId: images.some((image) => image.id === recommendedId) ? recommendedId : null };
}

export async function normalizeQuoteImage(bytes: Uint8Array) {
  if (!bytes.byteLength || bytes.byteLength > MAX_QUOTE_IMAGE_UPLOAD_BYTES) {
    throw new QuoteImageError("Escolha uma imagem JPG, PNG ou WebP até 4 MB.", 413);
  }
  try {
    const input = Buffer.from(bytes);
    const options = { limitInputPixels: MAX_QUOTE_IMAGE_PIXELS, failOn: "warning" as const, animated: true };
    const metadata = await sharp(input, options).metadata();
    if (!["jpeg", "png", "webp"].includes(metadata.format ?? "") || (metadata.pages ?? 1) !== 1
      || !metadata.width || !metadata.height || metadata.width * metadata.height > MAX_QUOTE_IMAGE_PIXELS) {
      throw new QuoteImageError("Utilize uma fotografia JPG, PNG ou WebP estática, até 25 megapíxeis.");
    }
    for (const [size, quality] of [[500, 80], [420, 72], [320, 65], [240, 60]] as const) {
      const result = await sharp(input, { ...options, animated: false }).rotate()
        .resize(size, size, { fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" }).toColourspace("srgb")
        .jpeg({ quality }).toBuffer({ resolveWithObject: true });
      if (result.data.byteLength <= MAX_QUOTE_THUMBNAIL_BYTES) {
        return { bytes: result.data, width: result.info.width, height: result.info.height,
          hash: createHash("sha256").update(result.data).digest("hex") };
      }
    }
    throw new QuoteImageError("Não foi possível reduzir esta fotografia. Escolha uma imagem mais pequena.");
  } catch (error) {
    if (error instanceof QuoteImageError) throw error;
    throw new QuoteImageError("Não foi possível ler a imagem. Utilize um ficheiro JPG, PNG ou WebP válido.");
  }
}

export async function getQuoteCatalogImageBytes(productId: string, variantId: string | null, selectedId?: string) {
  if (selectedId !== undefined && !assetId.test(selectedId)) throw new QuoteImageError("A fotografia selecionada não é válida.");
  const selection = await catalogue(productId, variantId);
  const selected = selectedId ? selection.images.find((image) => sourceId(image.url) === selectedId)
    : selection.images.find((image) => image.id === selection.recommended?.id);
  if (!selected) {
    if (selectedId) throw new QuoteImageError("A fotografia já não está disponível para este artigo e variante.", 404);
    return null;
  }
  try {
    const response = await fetch(selected.thumbnailUrl, { redirect: "error", signal: AbortSignal.timeout(12_000), cache: "no-store" });
    if (!response.ok) throw new QuoteImageError("Não foi possível obter a fotografia do catálogo.", 502);
    const type = response.headers.get("content-type")?.split(";")[0]?.toLowerCase();
    if (!["image/jpeg", "image/png", "image/webp"].includes(type ?? "")) throw new QuoteImageError("A fotografia do catálogo tem um formato não suportado.");
    const bytes = await readQuoteImageBody(response.body, MAX_QUOTE_IMAGE_UPLOAD_BYTES);
    const thumbnail = await normalizeQuoteImage(bytes);
    const general = selection.key && !selected.colorKeys.includes(selection.key);
    return { ...thumbnail, alt: cleanAlt(`${selection.alt}${general ? " · fotografia geral" : ""}`) };
  } catch (error) {
    if (error instanceof QuoteImageError) throw error;
    throw new QuoteImageError("A fotografia do catálogo não respondeu. Pode tentar novamente ou carregar uma imagem.", 502);
  }
}

export async function persistQuoteImage(actorId: string, thumbnail: Awaited<ReturnType<typeof normalizeQuoteImage>>, alt: string): Promise<QuoteImage> {
  const db = createSupabaseAdminClient();
  // Deduplicate only identical normalized bytes. Never replace an existing asset.
  const existing = await db.from("admin_quote_images").select("id").eq("content_hash", thumbnail.hash).maybeSingle();
  if (existing.error) throw new QuoteImageError("Não foi possível guardar a miniatura.", 503);
  if (existing.data) return { id: existing.data.id, alt: cleanAlt(alt), kind: "product" };
  const result = await db.from("admin_quote_images").insert({
    content_hash: thumbnail.hash, image_base64: thumbnail.bytes.toString("base64"),
    width: thumbnail.width, height: thumbnail.height, byte_size: thumbnail.bytes.byteLength, created_by: actorId,
  }).select("id").single();
  if (result.error?.code === "23505") {
    const duplicate = await db.from("admin_quote_images").select("id").eq("content_hash", thumbnail.hash).maybeSingle();
    if (!duplicate.error && duplicate.data) return { id: duplicate.data.id, alt: cleanAlt(alt), kind: "product" };
  }
  if (result.error || !result.data) throw new QuoteImageError("Não foi possível guardar a miniatura.", 503);
  return { id: result.data.id, alt: cleanAlt(alt), kind: "product" };
}

export async function validateQuoteImages(items: QuoteItem[]): Promise<boolean> {
  const ids = [...new Set(items.flatMap((item) => item.image ? [item.image.id] : []))];
  if (!ids.length) return true;
  const { data, error } = await createSupabaseAdminClient().from("admin_quote_images").select("id").in("id", ids);
  if (error) throw new Error("Quote image lookup failed");
  return data?.length === ids.length;
}

export async function getQuoteImageBytes(id: string): Promise<Uint8Array | null> {
  if (!uuid.safeParse(id).success) return null;
  const { data, error } = await createSupabaseAdminClient().from("admin_quote_images").select("image_base64").eq("id", id).maybeSingle();
  if (error) throw new QuoteImageError("Não foi possível carregar a miniatura.", 503);
  return data ? new Uint8Array(Buffer.from(data.image_base64, "base64")) : null;
}

export async function loadQuoteImages(items: QuoteItem[]): Promise<ReadonlyMap<string, Uint8Array>> {
  const ids = [...new Set(items.flatMap((item) => item.image && uuid.safeParse(item.image.id).success ? [item.image.id] : []))];
  const images = new Map<string, Uint8Array>();
  // All historical and current images come from immutable snapshots, not URLs.
  if (!ids.length) return images;
  try {
    const db = createSupabaseAdminClient();
    for (let offset = 0; offset < ids.length; offset += 20) {
      const { data, error } = await db.from("admin_quote_images").select("id,image_base64").in("id", ids.slice(offset, offset + 20));
      if (error) continue;
      for (const row of data ?? []) images.set(row.id, new Uint8Array(Buffer.from(row.image_base64, "base64")));
    }
  } catch { /* Optional thumbnails must not prevent access to the commercial document. */ }
  return images;
}
