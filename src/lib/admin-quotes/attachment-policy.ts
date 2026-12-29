export const MAX_QUOTE_ATTACHMENTS = 3;
export const MAX_QUOTE_ATTACHMENT_BYTES = 2 * 1024 * 1024;
export const MAX_QUOTE_ATTACHMENT_TOTAL_BYTES = 2 * 1024 * 1024;
export const MAX_QUOTE_ATTACHMENT_PAGES = 12;
export const QUOTE_ATTACHMENT_PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
};

export class QuoteAttachmentError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}

export function sanitizeQuoteAttachmentFilename(value: string): string {
  const basename = value.replace(/\\/g, "/").split("/").at(-1) ?? "";
  const name = basename.normalize("NFC").replace(/[\u0000-\u001f\u007f<>:"|?*]/g, " ")
    .replace(/\.pdf$/i, "").replace(/\s+/g, " ").trim().replace(/^\.+|\.+$/g, "").trim();
  // Do not truncate halfway through an emoji/surrogate pair: the UTF-8 header
  // encoder must receive a well-formed filename.
  return `${name.slice(0, 176).replace(/[\uD800-\uDBFF]$/, "").trim() || "Maquete"}.pdf`;
}

export function quoteAttachmentDisposition(name: string): string {
  const filename = sanitizeQuoteAttachmentFilename(name);
  const fallback = filename.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._ -]/g, "_");
  const encoded = encodeURIComponent(filename).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export function assertQuoteAttachmentOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin || request.headers.get("sec-fetch-site") === "cross-site") {
    throw new QuoteAttachmentError("O pedido de anexo não tem uma origem válida.", 403);
  }
}

/** Count the bytes received, including multipart overhead, before parsing them. */
export async function readQuoteAttachmentBody(body: ReadableStream<Uint8Array> | null, maximum: number): Promise<Buffer> {
  if (!body) throw new QuoteAttachmentError("O ficheiro está vazio.");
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
        throw new QuoteAttachmentError("O PDF excede o limite permitido de 2 MB.", 413);
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  if (!length) throw new QuoteAttachmentError("O ficheiro está vazio.");
  return Buffer.concat(chunks, length);
}
