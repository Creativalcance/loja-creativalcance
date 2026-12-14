import { authorizeMailReader, getMailState, MailStateError, parseMailStateInput, readMailStateBody } from "@/lib/integrations/creativflow/mail-state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", "CDN-Cache-Control": "no-store", "Vercel-CDN-Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };

export async function POST(request: Request) {
  try {
    // Independent capability; authenticate before reading body or provider state.
    authorizeMailReader(request.headers.get("authorization"), process.env.CREATIVFLOW_MAIL_READER_TOKEN_HASH);
    const input = parseMailStateInput(await readMailStateBody(request));
    return Response.json(await getMailState(input, process.env.RESEND_API_KEY), { headers });
  } catch (error) {
    if (error instanceof MailStateError) return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
    // Never log provider payloads, recipient addresses, credentials or exceptions.
    console.error("CreativFLOW mail state request failed.");
    return Response.json({ error: "Não foi possível confirmar o estado do e-mail.", code: "MAIL_STATE_UNAVAILABLE" }, { status: 503, headers });
  }
}
