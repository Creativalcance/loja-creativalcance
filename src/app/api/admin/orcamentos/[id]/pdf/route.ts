import { getQuote } from "@/lib/admin-quotes/data";
import { renderQuotePdf } from "@/lib/admin-quotes/pdf";
import { loadQuoteImages } from "@/lib/admin-quotes/images";
import { loadQuoteAttachments } from "@/lib/admin-quotes/attachments";
import { QuoteAttachmentError } from "@/lib/admin-quotes/attachment-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Large quotations can span many pages and must finish embedding their fonts.
export const maxDuration = 300;
const MAX_PDF_BYTES = 4 * 1024 * 1024;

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
  let bytes: Uint8Array;
  try {
    const [images, attachments] = await Promise.all([
      loadQuoteImages(quote.document.items),
      loadQuoteAttachments(quote.document.attachments),
    ]);
    bytes = await renderQuotePdf(quote, images, attachments);
  } catch (error) {
    const message = error instanceof QuoteAttachmentError
      ? error.message
      : "Verifique os dados do orçamento e tente novamente. O orçamento guardado continua disponível.";
    return Response.json({ error: `Não foi possível gerar o PDF. ${message}` }, {
      status: error instanceof QuoteAttachmentError ? error.status : 500,
      headers: PRIVATE_HEADERS,
    });
  }
  if (bytes.byteLength > MAX_PDF_BYTES) {
    return Response.json({ error: "Não foi possível gerar o PDF. O ficheiro final excede o limite de 4 MiB. Reduza o tamanho dos anexos ou das imagens." }, { status: 413, headers: PRIVATE_HEADERS });
  }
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
