import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as crypto from "node:crypto";

const helperFile = "src/lib/integrations/creativflow/mail-send.ts";
const stateFile = "src/lib/integrations/creativflow/mail-state.ts";
const routeFile = "src/app/api/integrations/creativflow/mail-send/route.ts";
const token = "fixture-mail-send-token-independent-from-reader-and-catalogue";
const readerToken = "fixture-mail-reader-token-independent-from-send";
const catalogueToken = "fixture-catalogue-token-independent-from-send";
const hashOf = value => crypto.createHash("sha256").update(value).digest("hex");
const hash = hashOf(token);
const key = "re_synthetic_provider_key_never_a_real_credential";
const id = "11111111-1111-4111-8111-111111111111";
const idempotency = "sales-11111111-1111-4111-8111-111111111111-22222222-2222-4222-8222-222222222222-r12";
const sample = { to: "sales@example.invalid", subject: "Informação solicitada", body: "Bom dia,\n\nSegue a informação solicitada.\nGabriela", idempotency_key: idempotency };

function load(file, imports, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, Buffer, URL, Request, Response, Headers, TextDecoder, Uint8Array, Set, AbortSignal, Date, console,
    ...globals, require: name => { assert.ok(name in imports, `Unexpected dependency: ${name}`); return imports[name]; } }, { filename: file });
  return exports;
}
function fixture({ configuredHash = hash, readerHash = hashOf(readerToken), catalogueHash = hashOf(catalogueToken), providerKey = key,
  stateStatus = 200, statePayload = { email: sample.to, unsubscribed: false }, stateRaw, stateFailure, stateOverride,
  sendStatus = 200, sendPayload = { id }, sendRaw, sendFailure, cryptoModule = crypto } = {}) {
  const calls = [], logs = [];
  const fetchProvider = async (url, options) => {
    calls.push({ url, options });
    if (options.method === "GET") {
      if (stateFailure) throw stateFailure;
      return new Response(stateRaw === undefined ? JSON.stringify(statePayload) : stateRaw, { status: stateStatus });
    }
    if (sendFailure) throw sendFailure;
    return new Response(sendRaw === undefined ? JSON.stringify(sendPayload) : sendRaw, { status: sendStatus });
  };
  const state = load(stateFile, { "server-only": {}, "node:crypto": crypto }, { fetch: fetchProvider });
  if (stateOverride) state.getMailState = stateOverride;
  const api = load(helperFile, { "server-only": {}, "node:crypto": cryptoModule, "./mail-state": state }, { fetch: fetchProvider });
  const route = load(routeFile, { "@/lib/integrations/creativflow/mail-send": api }, {
    process: { env: { CREATIVFLOW_MAIL_SEND_TOKEN_HASH: configuredHash, CREATIVFLOW_MAIL_READER_TOKEN_HASH: readerHash, CREATIVFLOW_CATALOG_TOKEN_HASH: catalogueHash, RESEND_API_KEY: providerKey } },
    console: { error: (...args) => logs.push(args) },
  });
  return { ...route, api, calls, logs };
}
const req = (body = sample, authorization = `Bearer ${token}`, headers = {}) => new Request("https://store.example.invalid/api/integrations/creativflow/mail-send", {
  method: "POST", headers: { authorization, "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body),
});

test("missing and malformed configuration fail before reading the body or contacting Resend", async () => {
  for (const configuredHash of ["", "not-a-hash", "g".repeat(64)]) {
    const f = fixture({ configuredHash });
    const response = await f.POST({ headers: new Headers({ authorization: `Bearer ${token}` }), get body() { throw Error("Body must remain unread"); } });
    assert.equal(response.status, 503); assert.equal(f.calls.length, 0);
    assert.equal((await response.json()).code, "MAIL_SEND_NOT_CONFIGURED");
  }
});
test("read-only hashes cannot be reused as sending credentials", async () => {
  for (const options of [{ readerHash: hash }, { catalogueHash: hash.toUpperCase() }]) {
    const f = fixture(options); const response = await f.POST(req("not-json"));
    assert.equal(response.status, 503); assert.equal(f.calls.length, 0);
  }
});
test("wrong, reader-only and catalogue-only tokens are rejected before body parsing", async () => {
  for (const authorization of ["", "Basic " + token, "Bearer short", "Bearer " + readerToken, "Bearer " + catalogueToken]) {
    const f = fixture(); const response = await f.POST(req("not-json", authorization));
    assert.equal(response.status, 401); assert.equal(f.calls.length, 0);
    assert.equal((await response.json()).code, "MAIL_SEND_UNAUTHORIZED");
  }
});
test("valid and invalid credentials use a fixed-size constant-time hash comparison", () => {
  const sizes = [];
  const f = fixture({ cryptoModule: { ...crypto, timingSafeEqual: (a, b) => { sizes.push([a.length, b.length]); return crypto.timingSafeEqual(a, b); } } });
  assert.throws(() => f.api.authorizeMailSender("Bearer bad", hash));
  f.api.authorizeMailSender(`bearer ${token}`, hash.toUpperCase());
  assert.deepEqual(sizes, [[32, 32], [32, 32]]);
});
test("only bounded UTF-8 JSON requests are accepted after authentication", async () => {
  for (const headers of [{ "content-type": "text/plain" }, { "content-length": "65537" }, { "content-length": "-1" }, { "content-length": "NaN" }]) {
    const f = fixture(); const response = await f.POST(req("{}", undefined, headers));
    assert.equal(response.status, headers["content-type"] ? 415 : 413); assert.equal(f.calls.length, 0);
  }
  const f = fixture();
  assert.equal((await f.POST(req("{broken"))).status, 400);
  const invalidUTF = new Request("https://store.example.invalid/api/integrations/creativflow/mail-send", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: new Uint8Array([0xc3, 0x28]) });
  assert.equal((await f.POST(invalidUTF)).status, 400); assert.equal(f.calls.length, 0);
});
test("actual streamed bytes are limited without trusting content-length", async () => {
  for (const body of [" ".repeat(65537), "é".repeat(32769)]) {
    const f = fixture(); const response = await f.POST(req(body));
    assert.equal(response.status, 413); assert.equal(f.calls.length, 0);
  }
});
test("extra senders, recipients, HTML, headers and URLs are refused and never forwarded", async () => {
  for (const extra of [{ from: "attacker@example.invalid" }, { reply_to: "attacker@example.invalid" }, { cc: ["attacker@example.invalid"] }, { bcc: ["attacker@example.invalid"] },
    { html: "<script>bad()</script>" }, { headers: { Authorization: "forged" } }, { url: "https://attacker.example.invalid" }, { method: "DELETE" }]) {
    const f = fixture(); const response = await f.POST(req({ ...sample, ...extra }));
    assert.equal(response.status, 400); assert.equal(f.calls.length, 0);
  }
});
test("recipient validation permits one address and rejects injection and invalid domains", async () => {
  for (const to of ["", [sample.to], "a@example.invalid,b@example.invalid", "Name <a@example.invalid>", "a@localhost", ".a@example.invalid", "a..b@example.invalid", "a@-example.invalid", "a@example.invalid\r\nBcc:x", "a".repeat(65) + "@example.invalid"]) {
    const f = fixture(); const response = await f.POST(req({ ...sample, to }));
    assert.equal(response.status, 400); assert.equal(f.calls.length, 0);
  }
  const f = fixture(); const parsed = f.api.parseMailSendInput({ ...sample, to: "  SALES@EXAMPLE.INVALID  " });
  assert.equal(parsed.to, sample.to);
});
test("subject and plain body are required and enforce their own length and control limits", async () => {
  for (const patch of [{ subject: "" }, { subject: " " }, { subject: "x".repeat(251) }, { subject: "a\r\nBcc:b" }, { subject: "a\0b" },
    { body: "" }, { body: "\n  " }, { body: "x".repeat(30001) }, { body: "a\0b" }, { body: {} }]) {
    const f = fixture(); const response = await f.POST(req({ ...sample, ...patch }));
    assert.equal(response.status, 400); assert.equal(f.calls.length, 0);
  }
  const f = fixture();
  assert.equal(f.api.parseMailSendInput({ ...sample, subject: "x".repeat(250), body: "x".repeat(30000) }).body.length, 30000);
});
test("only the SQL outbox idempotency namespace is accepted without trimming or replacing it", async () => {
  for (const idempotency_key of ["", "arbitrary-key", idempotency.toUpperCase(), idempotency + "\r\nOther:x", " " + idempotency, "sales-" + "a".repeat(180) + "-r1", "sales-a-r0", "sales-abc-r1", idempotency.replace(/r12$/, "r0"), idempotency.replace(/r12$/, "r2147483648"), null]) {
    const f = fixture(); const response = await f.POST(req({ ...sample, idempotency_key }));
    assert.equal(response.status, 400); assert.equal(f.calls.length, 0);
  }
  assert.equal(fixture().api.parseMailSendInput(sample).idempotency_key, idempotency);
});
test("missing provider configuration cannot perform the suppression lookup or send", async () => {
  for (const providerKey of ["", "bad key"]) {
    const f = fixture({ providerKey }); const response = await f.POST(req());
    assert.equal(response.status, 503); assert.equal(f.calls.length, 0);
  }
});
test("opted-out recipients are blocked with the specific code and no POST", async () => {
  const f = fixture({ statePayload: { email: sample.to, unsubscribed: true } }); const response = await f.POST(req());
  assert.equal(response.status, 403); assert.equal((await response.json()).code, "RECIPIENT_OPTOUT");
  assert.deepEqual(f.calls.map(call => call.options.method), ["GET"]);
});
test("suppression authentication, rate limit, network and schema failures fail closed", async () => {
  for (const options of [{ stateStatus: 401 }, { stateStatus: 403 }, { stateStatus: 429 }, { stateStatus: 500 }, { stateFailure: Error(key) },
    { statePayload: null }, { statePayload: { email: sample.to, unsubscribed: "false" } }, { statePayload: { email: "other@example.invalid", unsubscribed: false } }, { stateRaw: "not-json" }]) {
    const f = fixture(options); const response = await f.POST(req());
    assert.equal(response.status, 503); assert.equal((await response.json()).code, "MAIL_STATE_UNAVAILABLE");
    assert.deepEqual(f.calls.map(call => call.options.method), ["GET"]);
  }
});
test("an unexpected helper result cannot bypass the suppression gate", async () => {
  for (const result of [null, {}, { last_event: "sent" }, { unsubscribed: 0 }]) {
    const f = fixture({ stateOverride: async () => result }); const response = await f.POST(req());
    assert.equal(response.status, 503); assert.equal(f.calls.length, 0);
  }
});
test("a contact without a provider record can proceed only after an explicit 404", async () => {
  const f = fixture({ stateStatus: 404, stateRaw: "provider details that must not be forwarded" });
  const response = await f.POST(req()); assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id });
  assert.deepEqual(f.calls.map(call => call.options.method), ["GET", "POST"]);
});
test("the provider request has a fixed sender, reply address, branding and exactly one recipient", async () => {
  const f = fixture(); const response = await f.POST(req()); assert.equal(response.status, 200);
  assert.deepEqual(f.calls.map(call => call.url), ["https://api.resend.com/contacts/sales%40example.invalid", "https://api.resend.com/emails"]);
  const sent = f.calls[1]; const payload = JSON.parse(sent.options.body);
  assert.equal(payload.from, "360 Merchandising <info@360-merchandising.com>");
  assert.equal(payload.reply_to, "info@360-merchandising.com"); assert.deepEqual(payload.to, [sample.to]);
  assert.equal(payload.subject, sample.subject); assert.equal(sent.options.headers["Idempotency-Key"], idempotency);
  assert.equal(sent.options.headers.Authorization, "Bearer " + key); assert.equal(sent.options.redirect, "error");
  assert.equal(sent.options.headers["User-Agent"], "CreativFLOW-360-Mail-Sender/1.0");
  assert.equal(sent.options.cache, "no-store"); assert.ok(sent.options.signal instanceof AbortSignal);
  assert.match(payload.html, /https:\/\/360-merchandising\.com\/brand\/360-merchandising\.png/);
  assert.match(payload.html, /href="https:\/\/360-merchandising\.com\/"/);
  assert.match(payload.text, /pedido de não contacto/); assert.match(payload.text, /To stop commercial contact/);
  assert.deepEqual(Object.keys(payload).sort(), ["from", "html", "reply_to", "subject", "text", "to"]);
});
test("plain content is escaped and the email remains readable in HTML and text", () => {
  const f = fixture(); const body = '<script>alert("unsafe")</script>\r\nA&B\nhttps://example.invalid/';
  const document = f.api.commercialMailDocument({ ...sample, subject: "<Título & teste>", body });
  assert.doesNotMatch(document.html, /<script>|<Título|alert\("unsafe"\)/);
  assert.match(document.html, /&#60;script&#62;/); assert.match(document.html, /A&#38;B<br>/);
  assert.ok(document.text.startsWith(body)); assert.match(document.html, /<title>&#60;Título &#38; teste&#62;<\/title>/);
  assert.match(document.html, /<html lang="und" dir="auto">/); assert.match(document.html, /<div lang="und" dir="auto"/);
  assert.match(document.html, /alt="360 Merchandising"/); assert.equal((document.html.match(/<h1 /g) ?? []).length, 1);
});
test("HTTPS proposal and product links are clickable with escaped href and visible text", () => {
  const f = fixture();
  const proposal = "https://creativflow.vercel.app/proposta/abc-token?lang=en&view=1";
  const product = "https://360-merchandising.com/produto/360-abcdef123456";
  const html = f.api.renderPlainMailBody(`A sua proposta: ${proposal}.\nProduto: (${product}).`);
  assert.match(html, /href="https:\/\/creativflow\.vercel\.app\/proposta\/abc-token\?lang=en&#38;view=1"/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.match(html, /lang=en&#38;view=1<\/a>\.<br>/);
  assert.match(html, /href="https:\/\/360-merchandising\.com\/produto\/360-abcdef123456"/);
  assert.match(html, /<\/a>\)\.$/);
  assert.equal((html.match(/<a /g) ?? []).length, 2);
});
test("non-HTTPS, private addresses, userinfo, explicit ports and internal hostnames remain plain text", () => {
  const f = fixture();
  const urls = ["http://creativflow.vercel.app/proposta/test", "javascript:alert(1)", "data:text/html,bad", "https://127.0.0.1/a", "https://0x7f000001/a", "https://10.0.0.1/", "https://169.254.169.254/", "https://192.168.1.1/", "https://[::1]/", "https://localhost/", "https://host.localhost/", "https://company.local/", "https://metadata.google.internal/", "https://company.lan/", "https://host.invalid/", "https://host.home.arpa/", "https://user:password@public.example.com/", "https://public.example.com:443/a", "https://public.example.com:8443/a", "https://public.example.com\\@127.0.0.1/", "https://public%2eexample.com/"];
  for (const url of urls) assert.doesNotMatch(f.api.renderPlainMailBody(url), /<a /, url);
});
test("URL-like body content cannot inject attributes, tags or unescaped HTML", () => {
  const f = fixture();
  const html = f.api.renderPlainMailBody('https://creativflow.vercel.app/proposta/a?x=" onclick="alert(1)"\n<img src=x onerror=alert(1)> & https://public.example.com/?q=%22%3E');
  assert.doesNotMatch(html, /<img|<script|" onclick="/);
  assert.match(html, /&#34; onclick=&#34;alert\(1\)&#34;/);
  assert.match(html, /&#60;img src=x onerror=alert\(1\)&#62;/);
  assert.equal((html.match(/<a /g) ?? []).length, 2);
});
test("every attempt rechecks suppression and keeps the identical provider request and key", async () => {
  const f = fixture();
  assert.equal((await f.POST(req())).status, 200); assert.equal((await f.POST(req())).status, 200);
  assert.deepEqual(f.calls.map(call => call.options.method), ["GET", "POST", "GET", "POST"]);
  assert.equal(f.calls[1].options.body, f.calls[3].options.body);
  assert.equal(f.calls[1].options.headers["Idempotency-Key"], f.calls[3].options.headers["Idempotency-Key"]);
});
test("provider refusal and throttling yield a generic 502 without inspecting or retrying", async () => {
  for (const sendStatus of [201, 400, 401, 403, 409, 429, 500, 503]) {
    const f = fixture({ sendStatus, sendPayload: { message: key, recipient: sample.to } }); const response = await f.POST(req());
    assert.equal(response.status, 502); assert.deepEqual(f.calls.map(call => call.options.method), ["GET", "POST"]);
    const result = await response.json(); assert.equal(result.code, "MAIL_SEND_UNCONFIRMED");
    assert.doesNotMatch(JSON.stringify(result), new RegExp(key)); assert.doesNotMatch(JSON.stringify(result), /sales@example/);
  }
});
test("timeouts and uncertain provider acceptance require the original key without an internal retry", async () => {
  for (const options of [{ sendFailure: new DOMException("provider-secret", "TimeoutError") }, { sendRaw: "not-json" },
    { sendPayload: {} }, { sendPayload: { id: "not-a-provider-id" } }, { sendPayload: [] }, { sendRaw: " ".repeat(4097) }]) {
    const f = fixture(options); const response = await f.POST(req());
    assert.equal(response.status, 502); const result = await response.json();
    assert.equal(result.code, "MAIL_SEND_UNCONFIRMED"); assert.match(result.error, /mesma chave e o mesmo conteúdo/);
    assert.deepEqual(f.calls.map(call => call.options.method), ["GET", "POST"]);
  }
});
test("successful response exposes only the provider id and all responses are private and non-cacheable", async () => {
  const f = fixture({ sendPayload: { id, recipient: sample.to, internal: key } }); const response = await f.POST(req());
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), { id });
  assert.match(response.headers.get("Cache-Control"), /private, no-store/);
  assert.equal(response.headers.get("CDN-Cache-Control"), "no-store"); assert.equal(response.headers.get("Vercel-CDN-Cache-Control"), "no-store");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff"); assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
  assert.deepEqual(f.logs, []);
});
