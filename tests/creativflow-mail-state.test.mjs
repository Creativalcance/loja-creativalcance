import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as crypto from "node:crypto";

const helperFile = "src/lib/integrations/creativflow/mail-state.ts";
const routeFile = "src/app/api/integrations/creativflow/mail-state/route.ts";
const token = "fixture-mail-reader-token-independent-from-catalogue";
const hash = crypto.createHash("sha256").update(token).digest("hex");
const key = "re_synthetic_provider_key_never_a_real_credential";
const id = "11111111-1111-4111-8111-111111111111";
const sender = "360 Merchandising <info@360-merchandising.com>";

function load(file, imports, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, Buffer, URL, Request, Response, Headers, TextDecoder, Uint8Array, Set, AbortSignal, Date, console,
    ...globals, require: name => { assert.ok(name in imports, `Unexpected dependency: ${name}`); return imports[name]; } }, { filename: file });
  return exports;
}
function fixture({ configuredHash = hash, providerKey = key, status = 200, payload = { email: "sales@example.invalid", unsubscribed: false }, failure, raw, cryptoModule = crypto } = {}) {
  const calls = [], logs = [];
  const api = load(helperFile, { "server-only": {}, "node:crypto": cryptoModule }, {
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (failure) throw failure;
      return new Response(raw === undefined ? JSON.stringify(payload) : raw, { status, headers: { "content-type": "application/json" } });
    },
  });
  const route = load(routeFile, { "@/lib/integrations/creativflow/mail-state": api }, {
    process: { env: { CREATIVFLOW_MAIL_READER_TOKEN_HASH: configuredHash, CREATIVFLOW_CATALOG_TOKEN_HASH: hash, RESEND_API_KEY: providerKey } },
    console: { error: (...args) => logs.push(args) },
  });
  return { ...route, api, calls, logs };
}
const req = (body = { action: "suppression", email: "sales@example.invalid" }, authorization = `Bearer ${token}`, headers = {}) => new Request("https://store.example.invalid/api/integrations/creativflow/mail-state", {
  method: "POST", headers: { authorization, "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body),
});
const delivery = () => req({ action: "delivery", provider_id: id });
const json = response => response.json();

test("missing or malformed reader configuration fails before body and provider access", async () => {
  for (const configuredHash of ["", "bad-hash", "g".repeat(64)]) {
    const f = fixture({ configuredHash });
    const response = await f.POST({ headers: new Headers({ authorization: `Bearer ${token}` }), get body() { throw Error("Body must remain unread"); } });
    assert.equal(response.status, 503); assert.equal(f.calls.length, 0);
    assert.doesNotMatch(await response.text(), /bad-hash|synthetic_provider/);
  }
});
test("invalid credentials and catalogue-only capability fail before body parsing", async () => {
  for (const authorization of ["", "Basic " + token, "Bearer short", "Bearer fixture-catalogue-token-that-is-a-separate-capability"]) {
    const f = fixture(); const response = await f.POST(req("not-json", authorization));
    assert.equal(response.status, 401); assert.equal(f.calls.length, 0);
  }
});
test("authorization always compares two 32-byte hashes, including invalid input", () => {
  const sizes = [];
  const f = fixture({ cryptoModule: { ...crypto, timingSafeEqual: (a, b) => { sizes.push([a.length, b.length]); return crypto.timingSafeEqual(a, b); } } });
  assert.throws(() => f.api.authorizeMailReader("Bearer bad", hash));
  f.api.authorizeMailReader(`bearer ${token}`, hash.toUpperCase());
  assert.deepEqual(sizes, [[32, 32], [32, 32]]);
});
test("an eligible contact returns only unsubscribed false without contact data", async () => {
  const f = fixture({ payload: { email: "sales@example.invalid", unsubscribed: false, id: "private-id", first_name: "Private", properties: { secret: key } } });
  const response = await f.POST(req()); assert.equal(response.status, 200);
  assert.deepEqual(await json(response), { unsubscribed: false });
});
test("unsubscribed contacts preserve the blocked flag without exposing their address", async () => {
  const f = fixture({ payload: { email: "sales@example.invalid", unsubscribed: true, first_name: "Private" } });
  const response = await f.POST(req()); assert.equal(response.status, 200);
  assert.deepEqual(await json(response), { unsubscribed: true });
});
test("contact 404 means no remote unsubscribe record and does not parse error body", async () => {
  const f = fixture({ status: 404, raw: "upstream sensitive non-json content" });
  const response = await f.POST(req()); assert.equal(response.status, 200);
  assert.deepEqual(await json(response), { unsubscribed: false });
});
test("contact authentication, rate and provider failures fail closed", async () => {
  for (const status of [401, 403, 429, 500, 503]) {
    const f = fixture({ status, payload: { error: key, unsubscribed: false } }); const response = await f.POST(req());
    assert.equal(response.status, 503); const body = await json(response);
    assert.equal(body.unsubscribed, undefined); assert.equal(body.code, "MAIL_STATE_UNAVAILABLE");
    assert.doesNotMatch(JSON.stringify(body), new RegExp(key));
  }
});
test("unknown, malformed and mismatched contact responses cannot authorize a send", async () => {
  for (const payload of [null, [], {}, { email: "sales@example.invalid" }, { email: "sales@example.invalid", unsubscribed: "false" }, { email: "other@example.invalid", unsubscribed: false }]) {
    const f = fixture({ payload }); const response = await f.POST(req()); assert.equal(response.status, 503);
    assert.equal((await json(response)).unsubscribed, undefined);
  }
});
test("only JSON requests are accepted after successful authentication", async () => {
  const f = fixture(); const response = await f.POST(req("{}", undefined, { "content-type": "text/plain" }));
  assert.equal(response.status, 415); assert.equal(f.calls.length, 0);
});
test("declared body lengths above 2 KiB or malformed lengths are rejected", async () => {
  for (const length of ["2049", "1000000000", "NaN", "-1"]) {
    const f = fixture(); const response = await f.POST(req("{}", undefined, { "content-length": length }));
    assert.equal(response.status, 413); assert.equal(f.calls.length, 0);
  }
});
test("actual streamed bytes are limited without trusting content-length", async () => {
  for (const body of [" ".repeat(2049), "é".repeat(1025)]) {
    const f = fixture(); const response = await f.POST(req(body));
    assert.equal(response.status, 413); assert.equal(f.calls.length, 0);
  }
});
test("invalid JSON and invalid UTF-8 fail without querying Resend", async () => {
  const f = fixture();
  assert.equal((await f.POST(req("{broken"))).status, 400);
  const request = new Request("https://store.example.invalid/api/integrations/creativflow/mail-state", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: new Uint8Array([0xc3, 0x28]) });
  assert.equal((await f.POST(request)).status, 400); assert.equal(f.calls.length, 0);
});
test("unknown actions and caller supplied URLs, headers and methods are rejected", async () => {
  for (const body of [null, [], {}, { action: "send", email: "sales@example.invalid" }, { action: "suppression", email: "sales@example.invalid", url: "https://attacker.example.invalid" },
    { action: "delivery", provider_id: id, headers: { authorization: key } }, { action: "delivery", provider_id: id, method: "POST" }]) {
    const f = fixture(); const response = await f.POST(req(body)); assert.equal(response.status, 400); assert.equal(f.calls.length, 0);
  }
});
test("email validation rejects header injection, malformed domains and excessive length", async () => {
  for (const email of ["", "missing-at", "a@localhost", "a@bad..invalid", "a@-bad.invalid", ".a@example.invalid", "a..b@example.invalid", "a@example.invalid\r\nAuthorization:x", "a".repeat(65) + "@example.invalid"]) {
    const f = fixture(); const response = await f.POST(req({ action: "suppression", email })); assert.equal(response.status, 400); assert.equal(f.calls.length, 0);
  }
});
test("delivery only accepts a complete provider UUID, never paths or URLs", async () => {
  for (const provider_id of ["", "../contacts", id + "/attachments", "https://attacker.example.invalid", "id?send=true", 123]) {
    const f = fixture(); const response = await f.POST(req({ action: "delivery", provider_id })); assert.equal(response.status, 400); assert.equal(f.calls.length, 0);
  }
});
test("authorized delivery returns only the documented event and server fetch time", async () => {
  for (const last_event of ["bounced", "canceled", "clicked", "complained", "delivered", "delivery_delayed", "failed", "opened", "queued", "scheduled", "sent", "suppressed"]) {
    const f = fixture({ payload: { id, from: sender, last_event, to: ["private@example.invalid"], html: key, subject: "Private", headers: { secret: token } } });
    const response = await f.POST(delivery()); assert.equal(response.status, 200);
    const result = await json(response); assert.deepEqual(Object.keys(result).sort(), ["fetched_at", "last_event"]);
    assert.equal(result.last_event, last_event); assert.ok(Math.abs(Date.now() - Date.parse(result.fetched_at)) < 10000);
  }
});
test("delivery from any other sender or formatting is outside the permitted scope", async () => {
  for (const from of ["info@360-merchandising.com", "Other <info@360-merchandising.com>", "360 Merchandising <newsletter@360-merchandising.com>", sender + " ", sender.toLowerCase(), null]) {
    const f = fixture({ payload: { id, from, last_event: "delivered", html: key } });
    const response = await f.POST(delivery()); assert.equal(response.status, 403);
    assert.equal((await json(response)).code, "MAIL_STATE_OUT_OF_SCOPE");
  }
});
test("delivery with wrong identity, missing event or undocumented event fails closed", async () => {
  for (const payload of [{ id: "22222222-2222-4222-8222-222222222222", from: sender, last_event: "sent" }, { id, from: sender }, { id, from: sender, last_event: "invented" }]) {
    const f = fixture({ payload }); const response = await f.POST(delivery()); assert.equal(response.status, 503);
    assert.equal((await json(response)).last_event, undefined);
  }
});
test("missing delivery records and upstream failures never become delivered or sent", async () => {
  for (const status of [404, 401, 429, 500]) {
    const f = fixture({ status, payload: { error: key } }); const response = await f.POST(delivery()); assert.equal(response.status, 503);
    assert.equal((await json(response)).last_event, undefined);
  }
});
test("network and timeout exceptions do not leak credentials or provider details", async () => {
  const f = fixture({ failure: new Error(`Sensitive ${key} ${token} recipient@example.invalid`) });
  const response = await f.POST(req()); assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /Sensitive|recipient@example|synthetic_provider|fixture-mail-reader/);
  assert.doesNotMatch(JSON.stringify(f.logs), /Sensitive|synthetic_provider|fixture-mail-reader/);
});
test("provider requests are GET-only with fixed authority, no redirects and no forwarded browser headers", async () => {
  const f = fixture(); const response = await f.POST(req(undefined, undefined, { cookie: "private-session", "x-forwarded-host": "attacker.example.invalid" }));
  assert.equal(response.status, 200); assert.equal(f.calls.length, 1);
  const call = f.calls[0]; assert.equal(call.url, "https://api.resend.com/contacts/sales%40example.invalid");
  assert.equal(call.options.method, "GET"); assert.equal(call.options.redirect, "error"); assert.equal(call.options.cache, "no-store"); assert.equal(call.options.body, undefined);
  assert.deepEqual(Object.keys(call.options.headers).sort(), ["Accept", "Authorization", "User-Agent"]);
  assert.equal(call.options.headers.Authorization, `Bearer ${key}`); assert.match(call.options.headers["User-Agent"], /^CreativFLOW-/);
});
test("plus-addresses are normalized and encoded as one safe contact path segment", async () => {
  const f = fixture({ payload: { email: "team+orders@example.invalid", unsubscribed: false } });
  const response = await f.POST(req({ action: "suppression", email: " TEAM+Orders@Example.Invalid " })); assert.equal(response.status, 200);
  assert.equal(f.calls[0].url, "https://api.resend.com/contacts/team%2Borders%40example.invalid");
});
test("provider malformed JSON and excessive bodies cannot yield partial success", async () => {
  for (const raw of ["{broken", " ".repeat(262145)]) {
    const f = fixture({ raw }); const response = await f.POST(req()); assert.equal(response.status, 503);
    assert.equal((await json(response)).unsubscribed, undefined);
  }
});
test("missing provider key fails closed and every response forbids browser or CDN caching", async () => {
  const f = fixture({ providerKey: "" }); const unavailable = await f.POST(req()); assert.equal(unavailable.status, 503); assert.equal(f.calls.length, 0);
  for (const response of [unavailable, await fixture().POST(req()), await fixture().POST(req("bad", "Bearer wrong"))]) {
    assert.match(response.headers.get("cache-control"), /no-store/); assert.equal(response.headers.get("cdn-cache-control"), "no-store");
    assert.equal(response.headers.get("vercel-cdn-cache-control"), "no-store"); assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("x-robots-tag"), "noindex"); assert.equal(response.headers.get("access-control-allow-origin"), null);
  }
});
