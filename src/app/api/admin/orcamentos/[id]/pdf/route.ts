import { getQuote } from "@/lib/admin-quotes/data";
import { renderQuotePdf } from "@/lib/admin-quotes/pdf";
import { loadQuoteImages } from "@/lib/admin-quotes/images";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Large quotations can span many pages and must finish embedding their fonts.
export const maxDuration = 300;

const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const url = new URL(request.url);
  const revisionText = url.searchParams.get("revision");
  if (revisionText !== null && (!/^[1-9]\d*$/.test(revisionText) || !Number.isSafeInteger(Number(revisionText)))) {
    return Response.json({ error: "Revisão inválida." }, { status: 400, headers: PRIVATE_HEADERS });
  }
  // getQuote checks administrator access before reading either the current
  // document or an immutable historical revision.
  const quote = await getQuote(id, revisionText === null ? undefined : Number(revisionText));
  if (!quote) return Response.json({ error: "Orçamento não encontrado." }, { status: 404, headers: PRIVATE_HEADERS });
  const images = await loadQuoteImages(quote.document.items);
  const bytes = await renderQuotePdf(quote, images);
  const safeNumber = quote.number.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100) || "360";
  const filename = `Orcamento-${safeNumber}-R${quote.revision}.pdf`;
  const disposition = url.searchParams.get("preview") === "1" ? "inline" : "attachment";
  return new Response(new Uint8Array(bytes), {
    headers: {
      ...PRIVATE_HEADERS,
      "Content-Type": "application/pdf",
      "Content-Disposition": `${disposition}; filename="${filename}"`,
    },
  });
}
