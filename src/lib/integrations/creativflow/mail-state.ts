import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";

export const MAIL_READER_BODY_LIMIT = 2048;
const PROVIDER_BODY_LIMIT = 262144;
const RESEND_ORIGIN = "https://api.resend.com";
export const MAIL_READER_FROM = "360 Merchandising <info@360-merchandising.com>";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EVENTS = new Set(["bounced", "canceled", "clicked", "complained", "delivered", "delivery_delayed", "failed", "opened", "queued", "scheduled", "sent", "suppressed"]);

export type MailStateInput = { action: "suppression"; email: string } | { action: "delivery"; provider_id: string };
export type MailStateResult = { unsubscribed: boolean } | { last_event: string; fetched_at: string };

export class MailStateError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}

/** Hash the presented credential before comparing two fixed-size byte arrays. */
export function authorizeMailReader(header: string | null, configuredHash: string | undefined): void {
  if (!configuredHash || !/^[a-f0-9]{64}$/i.test(configuredHash)) {
    throw new MailStateError(503, "MAIL_READER_NOT_CONFIGURED", "A consulta de estado de e-mail ainda não está disponível.");
  }
  const token = /^Bearer ([^\s]{32,512})$/i.exec(header ?? "")?.[1] ?? "";
  const received = createHash("sha256").update(token, "utf8").digest();
  const expected = Buffer.from(configuredHash, "hex");
  if (!timingSafeEqual(received, expected) || !token) {
    throw new MailStateError(401, "MAIL_READER_UNAUTHORIZED", "Credencial de integração inválida.");
  }
}

async function boundedJSON(body: ReadableStream<Uint8Array> | null, maximum: number, provider = false): Promise<unknown> {
  const invalid = () => new MailStateError(provider ? 503 : 400, provider ? "MAIL_STATE_UNAVAILABLE" : "INVALID_JSON", provider ? "Não foi possível confirmar o estado do e-mail." : "Pedido JSON inválido.");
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
        if (provider) throw invalid();
        throw new MailStateError(413, "BODY_TOO_LARGE", "O pedido excede o limite permitido.");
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

export async function readMailStateBody(request: Request): Promise<unknown> {
  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") throw new MailStateError(415, "JSON_REQUIRED", "Utilize um pedido JSON.");
  const declared = request.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > MAIL_READER_BODY_LIMIT)) {
    throw new MailStateError(413, "BODY_TOO_LARGE", "O pedido excede o limite permitido.");
  }
  return boundedJSON(request.body, MAIL_READER_BODY_LIMIT);
}

export function parseMailStateInput(value: unknown): MailStateInput {
  const invalid = (): never => { throw new MailStateError(400, "INVALID_INPUT", "Indique uma consulta de supressão ou de entrega válida."); };
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const input = value as Record<string, unknown>;
  if (input.action === "suppression") {
    if (Object.keys(input).some(key => !["action", "email"].includes(key)) || typeof input.email !== "string") invalid();
    const email = (input.email as string).trim().toLowerCase();
    const parts = email.split("@");
    if (email.length > 254 || parts.length !== 2 || parts[0].length > 64 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(parts[0])
      || parts[0].startsWith(".") || parts[0].endsWith(".") || parts[0].includes("..") || !parts[1].includes(".")
      || parts[1].split(".").some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) invalid();
    return { action: "suppression", email };
  }
  if (input.action === "delivery") {
    if (Object.keys(input).some(key => !["action", "provider_id"].includes(key)) || typeof input.provider_id !== "string" || !UUID.test(input.provider_id)) invalid();
    return { action: "delivery", provider_id: (input.provider_id as string).toLowerCase() };
  }
  return invalid();
}

/** GET-only provider access. No caller-supplied URL, header, sender or method. */
export async function getMailState(input: MailStateInput, apiKey: string | undefined): Promise<MailStateResult> {
  if (!apiKey?.trim() || /\s/.test(apiKey.trim())) throw new MailStateError(503, "MAIL_STATE_UNAVAILABLE", "Não foi possível confirmar o estado do e-mail.");
  const path = input.action === "suppression" ? `/contacts/${encodeURIComponent(input.email)}` : `/emails/${input.provider_id}`;
  let response: Response;
  try {
    response = await fetch(RESEND_ORIGIN + path, {
      method: "GET", headers: { Authorization: `Bearer ${apiKey.trim()}`, Accept: "application/json", "User-Agent": "CreativFLOW-360-Mail-Reader/1.0" },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new MailStateError(503, "MAIL_STATE_UNAVAILABLE", "Não foi possível confirmar o estado do e-mail.");
  }
  if (input.action === "suppression" && response.status === 404) return { unsubscribed: false };
  if (!response.ok) throw new MailStateError(503, "MAIL_STATE_UNAVAILABLE", "Não foi possível confirmar o estado do e-mail.");
  let payload: unknown;
  try { payload = await boundedJSON(response.body, PROVIDER_BODY_LIMIT, true); }
  catch { throw new MailStateError(503, "MAIL_STATE_UNAVAILABLE", "Não foi possível confirmar o estado do e-mail."); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new MailStateError(503, "MAIL_STATE_UNAVAILABLE", "Não foi possível confirmar o estado do e-mail.");
  const data = payload as Record<string, unknown>;
  if (input.action === "suppression") {
    if (typeof data.unsubscribed !== "boolean" || typeof data.email !== "string" || data.email.trim().toLowerCase() !== input.email) {
      throw new MailStateError(503, "MAIL_STATE_UNAVAILABLE", "Não foi possível confirmar o estado do e-mail.");
    }
    return { unsubscribed: data.unsubscribed };
  }
  if (data.from !== MAIL_READER_FROM) throw new MailStateError(403, "MAIL_STATE_OUT_OF_SCOPE", "Esta mensagem não pertence ao remetente autorizado.");
  if (typeof data.id !== "string" || data.id.toLowerCase() !== input.provider_id || typeof data.last_event !== "string" || !EVENTS.has(data.last_event)) {
    throw new MailStateError(503, "MAIL_STATE_UNAVAILABLE", "Não foi possível confirmar o estado do e-mail.");
  }
  return { last_event: data.last_event, fetched_at: new Date().toISOString() };
}
