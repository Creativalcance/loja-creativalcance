import { z } from "zod";
import { assertAdminAccess } from "@/lib/auth/assert-admin";
import { getQuoteCatalogImageBytes, normalizeQuoteImage, persistQuoteImage } from "@/lib/admin-quotes/images";
import { assertQuoteImageOrigin, MAX_QUOTE_IMAGE_UPLOAD_BYTES, QUOTE_IMAGE_PRIVATE_HEADERS, QuoteImageError, readQuoteImageBody } from "@/lib/admin-quotes/image-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const catalogueInput = z.object({
  productId: z.string().uuid(), variantId: z.string().uuid().nullable().default(null),
  assetId: z.string().regex(/^[a-f0-9]{24}$/).optional(),
});

export async function POST(request: Request) {
  const { userId } = await assertAdminAccess("/admin/orcamentos");
  try {
    assertQuoteImageOrigin(request);
    const type = request.headers.get("content-type") ?? "";
    if (type.split(";")[0].trim() === "application/json") {
      const body = await readQuoteImageBody(request.body, 4096);
      let payload: unknown;
      try { payload = JSON.parse(body.toString("utf8")); }
      catch { throw new QuoteImageError("O pedido de fotografia não é válido."); }
      const parsed = catalogueInput.safeParse(payload);
      if (!parsed.success) throw new QuoteImageError("O artigo, a variante ou a fotografia não é válido.");
      const thumbnail = await getQuoteCatalogImageBytes(parsed.data.productId, parsed.data.variantId, parsed.data.assetId);
      const image = thumbnail ? await persistQuoteImage(userId, thumbnail, thumbnail.alt) : null;
      return Response.json({ ok: true, data: image }, { headers: QUOTE_IMAGE_PRIVATE_HEADERS });
    }
    if (!type.toLowerCase().startsWith("multipart/form-data;")) throw new QuoteImageError("Utilize um ficheiro JPG, PNG ou WebP.", 415);
    const body = await readQuoteImageBody(request.body, MAX_QUOTE_IMAGE_UPLOAD_BYTES + 64 * 1024);
    let form: FormData;
    try { form = await new Response(new Uint8Array(body), { headers: { "content-type": type } }).formData(); }
    catch { throw new QuoteImageError("O ficheiro enviado não é válido."); }
    const file = form.get("file");
    if (!(file instanceof File)) throw new QuoteImageError("Escolha uma fotografia para o artigo.");
    if (!file.size || file.size > MAX_QUOTE_IMAGE_UPLOAD_BYTES) throw new QuoteImageError("Escolha uma imagem até 4 MB.", 413);
    const thumbnail = await normalizeQuoteImage(new Uint8Array(await file.arrayBuffer()));
    const alt = typeof form.get("alt") === "string" ? String(form.get("alt")) : "Fotografia do artigo";
    const image = await persistQuoteImage(userId, thumbnail, alt);
    return Response.json({ ok: true, data: image }, { headers: QUOTE_IMAGE_PRIVATE_HEADERS });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof QuoteImageError ? error.message : "Não foi possível guardar a fotografia. Tente novamente." }, {
      status: error instanceof QuoteImageError ? error.status : 500, headers: QUOTE_IMAGE_PRIVATE_HEADERS,
    });
  }
}
