import { getGalleryColorKey, type GalleryVariant, type ProductGalleryImage } from "@/lib/catalog/product-gallery";

export const MAX_QUOTE_IMAGE_UPLOAD_BYTES = 4 * 1024 * 1024;
export const MAX_QUOTE_THUMBNAIL_BYTES = 32 * 1024;
export const MAX_QUOTE_IMAGE_PIXELS = 25_000_000;
export const QUOTE_IMAGE_PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
};

export class QuoteImageError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}

/** Count bytes actually received; neither Content-Length nor file.type is trusted. */
export async function readQuoteImageBody(body: ReadableStream<Uint8Array> | null, maximum: number): Promise<Buffer> {
  if (!body) throw new QuoteImageError("O ficheiro está vazio.");
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximum) {
        await reader.cancel();
        throw new QuoteImageError("O conteúdo enviado excede o tamanho permitido.", 413);
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  if (!length) throw new QuoteImageError("O ficheiro está vazio.");
  return Buffer.concat(chunks, length);
}

export function isAllowedQuoteImageSource(value: string, supabaseUrl: string): boolean {
  try {
    const url = new URL(value);
    const storage = new URL(supabaseUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash) return false;
    // Validate decoded segments as well: a CDN/storage router may decode the
    // pathname before matching it. Do not let encoded separators or a second
    // decoding pass turn an allowed photograph path into a different resource.
    const segments = url.pathname.split("/").map((segment) => decodeURIComponent(segment));
    if (segments.some((segment) => segment === "." || segment === ".."
      || /[\/\\\u0000]/.test(segment) || /%(?:2e|2f|5c|00)/i.test(segment))) return false;
    if (url.hostname === "cdn.hideacontent.com") {
      if (!/^\/public\/(?:products\/(?:500x500|1000x1000)|products_hr)\/[^/]+$/i.test(url.pathname)) return false;
      const filename = segments.at(-1) ?? "";
      return /^[a-z0-9][a-z0-9_.()-]*\.(?:jpe?g|png|webp)$/i.test(filename) && !filename.includes("..");
    }
    return url.hostname === storage.hostname && storage.protocol === "https:"
      && url.pathname.startsWith("/storage/v1/object/public/")
      && segments.length >= 7 && segments.slice(5).every(Boolean);
  } catch { return false; }
}

export function selectQuoteCatalogImages(gallery: ProductGalleryImage[], variants: GalleryVariant[], variantId: string | null) {
  const variant = variantId ? variants.find((entry) => entry.id === variantId) : null;
  if (variantId && !variant) throw new QuoteImageError("A variante não pertence a este artigo.");
  const key = getGalleryColorKey(variant);
  const images = gallery.filter((image) => !image.personalizationExample
    && (!key || !image.colorKeys.length || image.colorKeys.includes(key)))
    .sort((a, b) => Number(Boolean(key && b.colorKeys.includes(key))) - Number(Boolean(key && a.colorKeys.includes(key))));
  // A general photograph is available for a deliberate choice, never substituted
  // automatically for a selected colour that has no matching photograph.
  const recommended = key ? images.find((image) => image.colorKeys.includes(key)) : images[0];
  return { images: images.slice(0, 24), recommended: recommended ?? null, key, variant };
}

export function assertQuoteImageOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin || request.headers.get("sec-fetch-site") === "cross-site") {
    throw new QuoteImageError("O pedido de imagem não tem uma origem válida.", 403);
  }
}
