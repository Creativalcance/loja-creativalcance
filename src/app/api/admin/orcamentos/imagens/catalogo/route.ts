import { assertAdminAccess } from "@/lib/auth/assert-admin";
import { getQuoteCatalogImageBytes, getQuoteCatalogImages } from "@/lib/admin-quotes/images";
import { QUOTE_IMAGE_PRIVATE_HEADERS, QuoteImageError } from "@/lib/admin-quotes/image-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: Request) {
  await assertAdminAccess("/admin/orcamentos");
  const query = new URL(request.url).searchParams;
  try {
    const productId = query.get("productId") ?? "";
    const variantId = query.get("variantId");
    const assetId = query.get("assetId");
    if (assetId !== null) {
      const thumbnail = await getQuoteCatalogImageBytes(productId, variantId, assetId);
      if (!thumbnail) return new Response(null, { status: 404, headers: QUOTE_IMAGE_PRIVATE_HEADERS });
      return new Response(new Uint8Array(thumbnail.bytes), { headers: { ...QUOTE_IMAGE_PRIVATE_HEADERS, "Content-Type": "image/jpeg" } });
    }
    return Response.json({ ok: true, data: await getQuoteCatalogImages(productId, variantId) }, { headers: QUOTE_IMAGE_PRIVATE_HEADERS });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof QuoteImageError ? error.message : "Não foi possível consultar as fotografias." }, {
      status: error instanceof QuoteImageError ? error.status : 500, headers: QUOTE_IMAGE_PRIVATE_HEADERS,
    });
  }
}
