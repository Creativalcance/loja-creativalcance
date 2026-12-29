import { assertAdminAccess } from "@/lib/auth/assert-admin";
import { normalizeQuoteAttachment, persistQuoteAttachment } from "@/lib/admin-quotes/attachments";
import {
  assertQuoteAttachmentOrigin, MAX_QUOTE_ATTACHMENT_BYTES, QUOTE_ATTACHMENT_PRIVATE_HEADERS,
  QuoteAttachmentError, readQuoteAttachmentBody,
} from "@/lib/admin-quotes/attachment-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(request: Request) {
  const { userId } = await assertAdminAccess("/admin/orcamentos");
  try {
    assertQuoteAttachmentOrigin(request);
    const type = request.headers.get("content-type") ?? "";
    if (!type.toLowerCase().startsWith("multipart/form-data;")) {
      throw new QuoteAttachmentError("Envie a maquete num ficheiro PDF.", 415);
    }
    const bytes = await readQuoteAttachmentBody(request.body, MAX_QUOTE_ATTACHMENT_BYTES + 64 * 1024);
    let form: FormData;
    try { form = await new Response(new Uint8Array(bytes), { headers: { "content-type": type } }).formData(); }
    catch { throw new QuoteAttachmentError("O ficheiro enviado não é válido."); }
    const file = form.get("file");
    if (!(file instanceof File) || form.getAll("file").length !== 1) throw new QuoteAttachmentError("Escolha um ficheiro PDF de cada vez.");
    if (!file.size || file.size > MAX_QUOTE_ATTACHMENT_BYTES) throw new QuoteAttachmentError("Escolha um PDF não vazio, até 2 MB.", 413);
    // MIME types and filename extensions are not a substitute for parsing a PDF.
    const normalized = await normalizeQuoteAttachment(new Uint8Array(await file.arrayBuffer()));
    const attachment = await persistQuoteAttachment(userId, normalized, file.name);
    return Response.json({ ok: true, data: attachment }, { headers: QUOTE_ATTACHMENT_PRIVATE_HEADERS });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof QuoteAttachmentError ? error.message : "Não foi possível guardar a maquete. Tente novamente." }, {
      status: error instanceof QuoteAttachmentError ? error.status : 500, headers: QUOTE_ATTACHMENT_PRIVATE_HEADERS,
    });
  }
}
