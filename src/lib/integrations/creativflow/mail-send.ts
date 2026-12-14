import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { getMailState, parseMailStateInput } from "./mail-state";

export const MAIL_SEND_BODY_LIMIT = 65536;
const PROVIDER_BODY_LIMIT = 4096;
const RESEND_SEND_URL = "https://api.resend.com/emails";
const WEBSITE = "https://360-merchandising.com/";
const LOGO = "https://360-merchandising.com/brand/360-merchandising.png";
const FROM = "360 Merchandising <info@360-merchandising.com>";
const REPLY_TO = "info@360-merchandising.com";
const FOOTER = "Se não pretender receber novos contactos comerciais, responda a este e-mail com o pedido de não contacto. / To stop commercial contact, please reply to this email with your request.";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const UUID_PART = "[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
const IDEMPOTENCY_KEY = new RegExp(`^sales-${UUID_PART}-${UUID_PART}-r([1-9][0-9]{0,9})$`);

export type MailSendInput = { to: string; subject: string; body: string; idempotency_key: string };

export class MailSendError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}

/** This capability is independent from catalogue access and provider read access. */
export function authorizeMailSender(header: string | null, configuredHash: string | undefined, readOnlyHashes: (string | undefined)[] = []): void {
  if (!configuredHash || !/^[a-f0-9]{64}$/i.test(configuredHash) || readOnlyHashes.some(hash => hash?.toLowerCase() === configuredHash.toLowerCase())) {
    throw new MailSendError(503, "MAIL_SEND_NOT_CONFIGURED", "O envio pela loja ainda não está disponível.");
  }
  const token = /^Bearer ([^\s]{32,512})$/i.exec(header ?? "")?.[1] ?? "";
  const received = createHash("sha256").update(token, "utf8").digest();
  const expected = Buffer.from(configuredHash, "hex");
  if (!timingSafeEqual(received, expected) || !token) {
    throw new MailSendError(401, "MAIL_SEND_UNAUTHORIZED", "Credencial de integração inválida.");
  }
}

async function boundedJSON(body: ReadableStream<Uint8Array> | null, maximum: number, provider = false): Promise<unknown> {
  const invalid = () => provider ? unconfirmed() : new MailSendError(400, "MAIL_SEND_INVALID_JSON", "Pedido JSON inválido.");
  if (!body) throw invalid();
  const reader = body.getReader(), chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximum) {
        await reader.cancel();
        if (provider) throw unconfirmed();
        throw new MailSendError(413, "MAIL_SEND_BODY_TOO_LARGE", "O pedido excede o limite permitido.");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try {
    const bytes = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch { throw invalid(); }
}

export async function readMailSendBody(request: Request): Promise<unknown> {
  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") throw new MailSendError(415, "JSON_REQUIRED", "Utilize um pedido JSON.");
  const declared = request.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > MAIL_SEND_BODY_LIMIT)) {
    throw new MailSendError(413, "MAIL_SEND_BODY_TOO_LARGE", "O pedido excede o limite permitido.");
  }
  return boundedJSON(request.body, MAIL_SEND_BODY_LIMIT);
}

export function parseMailSendInput(value: unknown): MailSendInput {
  const invalid = (message = "Indique um destinatário, assunto, mensagem e chave de envio válidos."): never => {
    throw new MailSendError(400, "MAIL_SEND_INVALID_INPUT", message);
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => !["to", "subject", "body", "idempotency_key"].includes(key))) invalid("O pedido contém campos não suportados.");
  let to: string;
  try {
    const contact = parseMailStateInput({ action: "suppression", email: input.to });
    if (contact.action !== "suppression") return invalid();
    to = contact.email;
  } catch { return invalid("Indique um único endereço de e-mail válido."); }
  if (typeof input.subject !== "string" || input.subject.length > 250 || !input.subject.trim() || /[\u0000-\u001f\u007f]/.test(input.subject)) invalid("O assunto deve ter entre 1 e 250 caracteres, sem quebras de linha.");
  if (typeof input.body !== "string" || input.body.length > 30000 || !input.body.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.body)) invalid("A mensagem deve ter entre 1 e 30 000 caracteres.");
  if (typeof input.idempotency_key !== "string" || input.idempotency_key.length > 180) invalid("A chave de envio é inválida.");
  const revision = IDEMPOTENCY_KEY.exec(input.idempotency_key as string)?.[1];
  if (!revision || Number(revision) > 2147483647) invalid("A chave de envio é inválida.");
  return { to, subject: input.subject as string, body: input.body as string, idempotency_key: input.idempotency_key as string };
}

const escapeHTML = (value: string) => value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

function publicHttpsUrl(value: string): string | null {
  try {
    const authority = /^https:\/\/([^/?#]+)/i.exec(value)?.[1];
    if (!authority || /[@:%\\]/.test(authority)) return null;
    const url = new URL(value), hostname = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || url.port || hostname.length > 253) return null;
    const labels = hostname.split("."), suffix = labels.at(-1) ?? "";
    if (labels.length < 2 || !/^[a-z]{2,63}$/.test(suffix) || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
    if (["localhost", "local", "localdomain", "internal", "intranet", "lan", "home", "arpa", "invalid", "test", "example", "onion", "alt"].includes(suffix)) return null;
    return url.href;
  } catch { return null; }
}

/** Link public HTTPS destinations only. Never fetch, resolve or execute body content. */
export function renderPlainMailBody(body: string): string {
  let html = "", offset = 0;
  for (const match of body.matchAll(/https:\/\/[^\s<>"'`]+/gi)) {
    const start = match.index ?? 0, raw = match[0];
    const candidate = raw.replace(/[.,;:!?)}\]]+$/, "");
    html += escapeHTML(body.slice(offset, start));
    const href = publicHttpsUrl(candidate);
    html += href ? `<a href="${escapeHTML(href)}" rel="noopener noreferrer" style="color:#162334;text-decoration:underline;overflow-wrap:anywhere">${escapeHTML(candidate)}</a>${escapeHTML(raw.slice(candidate.length))}` : escapeHTML(raw);
    offset = start + raw.length;
  }
  return (html + escapeHTML(body.slice(offset))).replace(/\r\n|\r|\n/g, "<br>");
}

/** Fixed sender and branding. Only escaped plain text comes from the caller. */
export function commercialMailDocument(input: MailSendInput) {
  return {
    from: FROM, to: [input.to], reply_to: REPLY_TO, subject: input.subject,
    text: `${input.body}\n\n360 Merchandising\n${WEBSITE}\n\n${FOOTER}`,
    html: `<!doctype html><html lang="und" dir="auto"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHTML(input.subject)}</title></head>` +
      `<body style="margin:0;background:#f5f6f8;color:#162334;font:16px Arial,sans-serif;line-height:1.55"><div lang="und" dir="auto" style="background:#ffffff;max-width:620px;margin:0 auto;padding:28px;border-top:4px solid #ff6a00">` +
      `<img src="${LOGO}" alt="360 Merchandising" width="180" style="max-width:180px;height:auto">` +
      `<h1 style="font-size:22px;line-height:1.35;margin:24px 0 20px">${escapeHTML(input.subject)}</h1>` +
      `<p style="margin:0 0 20px;overflow-wrap:anywhere">${renderPlainMailBody(input.body)}</p>` +
      `<p><a style="color:#162334;text-decoration:underline" href="${WEBSITE}"><span lang="pt-PT">Consultar a loja 360 Merchandising</span> / <span lang="en">Visit the 360 Merchandising store</span></a></p>` +
      `<hr style="border:0;border-top:1px solid #d5d9de"><p style="font-size:14px;color:#4b5563"><span lang="pt-PT">Se não pretender receber novos contactos comerciais, responda a este e-mail com o pedido de não contacto.</span> / <span lang="en">To stop commercial contact, please reply to this email with your request.</span></p>` +
      `</div></body></html>`,
  };
}

function unconfirmed() {
  return new MailSendError(502, "MAIL_SEND_UNCONFIRMED", "Não foi possível confirmar o envio. Repita apenas com a mesma chave e o mesmo conteúdo; não crie outra mensagem.");
}

/** No retries: the CRM keeps the immutable outbox and the provider idempotency key. */
export async function sendCommercialMail(input: MailSendInput, apiKey: string | undefined): Promise<{ id: string }> {
  const key = apiKey?.trim();
  if (!key || /\s/.test(key)) throw new MailSendError(503, "MAIL_SEND_NOT_CONFIGURED", "O envio pela loja ainda não está disponível.");
  let state;
  try { state = await getMailState({ action: "suppression", email: input.to }, key); }
  catch { throw new MailSendError(503, "MAIL_STATE_UNAVAILABLE", "Não foi possível verificar os pedidos de oposição. O envio não foi efetuado."); }
  if (!state || typeof state !== "object" || !("unsubscribed" in state) || typeof state.unsubscribed !== "boolean") {
    throw new MailSendError(503, "MAIL_STATE_UNAVAILABLE", "Não foi possível verificar os pedidos de oposição. O envio não foi efetuado.");
  }
  if (state.unsubscribed) throw new MailSendError(403, "RECIPIENT_OPTOUT", "O destinatário cancelou a subscrição. O envio foi bloqueado.");
  let response: Response;
  try {
    response = await fetch(RESEND_SEND_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": input.idempotency_key, "User-Agent": "CreativFLOW-360-Mail-Sender/1.0" },
      body: JSON.stringify(commercialMailDocument(input)),
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
    });
  } catch { throw unconfirmed(); }
  if (response.status !== 200) {
    try { await response.body?.cancel(); } catch { /* Do not inspect or disclose a provider error body. */ }
    throw unconfirmed();
  }
  let payload: unknown;
  try { payload = await boundedJSON(response.body, PROVIDER_BODY_LIMIT, true); }
  catch { throw unconfirmed(); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || typeof (payload as Record<string, unknown>).id !== "string" || !UUID.test((payload as Record<string, string>).id)) throw unconfirmed();
  return { id: (payload as Record<string, string>).id };
}
