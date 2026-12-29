import { assertAdminAccess } from "@/lib/auth/assert-admin";
import { getQuoteAttachment } from "@/lib/admin-quotes/attachments";
import { QUOTE_ATTACHMENT_PRIVATE_HEADERS, QuoteAttachmentError, quoteAttachmentDisposition } from "@/lib/admin-quotes/attachment-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ attachmentId: string }> }) {
  await assertAdminAccess("/admin/orcamentos");
  const { attachmentId } = await context.params;
  try {
    const attachment = await getQuoteAttachment(attachmentId);
    if (!attachment) return Response.json({ ok: false, error: "Maquete não encontrada." }, { status: 404, headers: QUOTE_ATTACHMENT_PRIVATE_HEADERS });
    return new Response(new Uint8Array(attachment.bytes), {
      headers: {
        ...QUOTE_ATTACHMENT_PRIVATE_HEADERS,
        "Content-Type": "application/pdf",
        "Content-Length": String(attachment.size),
        "Content-Disposition": quoteAttachmentDisposition(attachment.name),
      },
    });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof QuoteAttachmentError ? error.message : "Não foi possível descarregar a maquete. Tente novamente." }, {
      status: error instanceof QuoteAttachmentError ? error.status : 500, headers: QUOTE_ATTACHMENT_PRIVATE_HEADERS,
    });
  }
}
