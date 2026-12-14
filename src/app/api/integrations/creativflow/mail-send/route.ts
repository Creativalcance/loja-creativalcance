import { authorizeMailSender, MailSendError, parseMailSendInput, readMailSendBody, sendCommercialMail } from "@/lib/integrations/creativflow/mail-send";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;
const headers = { "Cache-Control": "private, no-store", "CDN-Cache-Control": "no-store", "Vercel-CDN-Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };

export async function POST(request: Request) {
  try {
    authorizeMailSender(request.headers.get("authorization"), process.env.CREATIVFLOW_MAIL_SEND_TOKEN_HASH,
      [process.env.CREATIVFLOW_MAIL_READER_TOKEN_HASH, process.env.CREATIVFLOW_CATALOG_TOKEN_HASH]);
    const input = parseMailSendInput(await readMailSendBody(request));
    return Response.json(await sendCommercialMail(input, process.env.RESEND_API_KEY), { headers });
  } catch (error) {
    if (error instanceof MailSendError) return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
    // Never log recipient addresses, message bodies, credentials or provider errors.
    console.error("CreativFLOW mail send request failed.");
    return Response.json({ error: "Não foi possível confirmar o envio. Reutilize a mesma chave e o mesmo conteúdo; não crie outra mensagem.", code: "MAIL_SEND_UNCONFIRMED" }, { status: 502, headers });
  }
}
