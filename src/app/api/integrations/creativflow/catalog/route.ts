import { authorizeCatalog, CatalogRequestError, parseCatalogInput, readCatalogBody } from "@/lib/integrations/creativflow/catalog";
import { getCreativflowCatalog } from "@/lib/integrations/creativflow/catalog-data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", "CDN-Cache-Control": "no-store", "Vercel-CDN-Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

export async function POST(request: Request) {
  try {
    // Must run before body parsing, a cache lookup or constructing a DB client.
    authorizeCatalog(request.headers.get("authorization"), process.env.CREATIVFLOW_CATALOG_TOKEN_HASH);
    const input = parseCatalogInput(await readCatalogBody(request));
    return Response.json(await getCreativflowCatalog(input), { headers });
  } catch (error) {
    if (error instanceof CatalogRequestError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
    }
    // Database details, environment values and request contents stay private.
    console.error("CreativFLOW catalogue request failed.");
    return Response.json({ error: "Não foi possível consultar o catálogo. Tente novamente.", code: "CATALOG_UNAVAILABLE" }, { status: 503, headers });
  }
}
