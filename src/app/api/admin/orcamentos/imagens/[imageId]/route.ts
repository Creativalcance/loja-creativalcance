import { assertAdminAccess } from "@/lib/auth/assert-admin";
import { getQuoteImageBytes } from "@/lib/admin-quotes/images";
import { QUOTE_IMAGE_PRIVATE_HEADERS, QuoteImageError } from "@/lib/admin-quotes/image-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ imageId: string }> }) {
  await assertAdminAccess("/admin/orcamentos");
  const { imageId } = await context.params;
  try {
    const bytes = await getQuoteImageBytes(imageId);
    if (!bytes) return new Response(null, { status: 404, headers: QUOTE_IMAGE_PRIVATE_HEADERS });
    return new Response(new Uint8Array(bytes), { headers: { ...QUOTE_IMAGE_PRIVATE_HEADERS, "Content-Type": "image/jpeg" } });
  } catch (error) {
    return new Response(null, { status: error instanceof QuoteImageError ? error.status : 500, headers: QUOTE_IMAGE_PRIVATE_HEADERS });
  }
}
