import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as crypto from "node:crypto";

const root = "src/lib/integrations/creativflow/";
function load(file, imports, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, Buffer, URL, Request, Response, Headers, TextDecoder, Uint8Array, Map, Set, AbortSignal, Date, console,
    ...globals, require: name => { assert.ok(name in imports, `Unexpected dependency: ${name}`); return imports[name]; } }, { filename: file });
  return exports;
}
const minimum = load("src/lib/commerce/minimum-order-quantity.ts", {});
const api = load(root + "catalog.ts", {
  "server-only": {}, "node:crypto": crypto,
  "@/lib/catalog-identity/public": { publicMediaUrl: id => `/api/catalog/media/${id}?asset=main&size=standard` },
  "@/lib/commerce/minimum-order-quantity": minimum,
  "@/lib/markets/policy": { MAINLAND_VAT_RATE: .23 },
});
const id = "11111111-1111-4111-8111-111111111111", variantA = "22222222-2222-4222-8222-222222222222", variantB = "33333333-3333-4333-8333-333333333333";
const now = Date.parse("2026-12-14T10:00:00Z"), yesterday = "2026-12-13T10:00:00Z", older = "2026-12-10T09:00:00Z";
const token = "fixture-catalog-token-with-at-least-thirty-two-characters";
const hash = crypto.createHash("sha256").update(token).digest("hex");
const input = (extra = {}) => ({ query: "garrafa", productId: null, variantId: null, quantity: 50, locale: "pt", ...extra });
const price = (extra = {}) => ({ variant_id: null, final_price: "12.50", quantity_min: 1, quantity_max: 100, currency: "EUR", valid_from: null, valid_until: null, calculated_at: yesterday, source_updated_at: older, override_updated_at: null, ...extra });
const product = (extra = {}) => ({
  id, supplier_id: "private-supplier-id", name: "DO-NOT-EXPOSE-SUPPLIER-NAME", slug: "supplier-raw-reference", short_description: "PRIVATE-SUPPLIER-DESCRIPTION", description: "PRIVATE-FULL-DESCRIPTION",
  status: "active", is_active: true, is_purchasable: true, deleted_at: null, updated_at: yesterday,
  is_customizable: true, min_order_quantity: 1, commercial_min_order_quantity: 10, shipping_profile: "standard",
  product_commercial_identities: { public_reference: "360-ABCDEF123456", review_status: "ready", public_name: "Garrafa Horizonte", public_description: "Garrafa de 500 ml." },
  product_variants: [], product_prices: [price()],
  product_stocks: [{ variant_id: null, available_quantity: 400, last_synced_at: yesterday, updated_at: older }],
  product_customization_options: [{ variant_id: null, customization_type_name: "Gravação laser", location_name: "Frente", max_colors: 1, is_active: true, supplier_price: 99, table_code: "SECRET" }],
  supplier_price: 123, sku: "INTERNAL-9876", warehouse_code: "PRIVATE-WAREHOUSE", raw_payload: { password: "SECRET" },
  ...extra,
});

function routeFixture({ configuredHash = hash, result = { products: [], fetched_at: yesterday }, failure } = {}) {
  let queries = 0, logs = [];
  const route = load("src/app/api/integrations/creativflow/catalog/route.ts", {
    "@/lib/integrations/creativflow/catalog": api,
    "@/lib/integrations/creativflow/catalog-data": { getCreativflowCatalog: async () => { queries++; if (failure) throw failure; return result; } },
  }, { process: { env: { CREATIVFLOW_CATALOG_TOKEN_HASH: configuredHash } }, console: { error: (...args) => logs.push(args) } });
  return { ...route, queries: () => queries, logs: () => logs };
}
const request = (body = { query: "garrafa" }, authorization = `Bearer ${token}`, headers = {}) => new Request("https://store.test/api/integrations/creativflow/catalog", {
  method: "POST", headers: { authorization, "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body),
});

test("missing or malformed configuration returns 503 before body parsing or querying", async () => {
  for (const configuredHash of ["", "not-a-sha256-hash"]) {
    const route = routeFixture({ configuredHash });
    const response = await route.POST({ headers: new Headers({ authorization: `Bearer ${token}` }), get body() { throw Error("Body must remain unread"); } });
    assert.equal(response.status, 503); assert.equal(route.queries(), 0);
    assert.doesNotMatch(await response.text(), /not-a-sha|token|password/);
  }
});
test("invalid credentials return 401 before body parsing and all responses are no-store", async () => {
  for (const authorization of ["", "Basic " + token, "Bearer short", `Bearer ${token}-wrong`]) {
    const route = routeFixture(), response = await route.POST(request("invalid-json", authorization));
    assert.equal(response.status, 401); assert.equal(route.queries(), 0);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal(response.headers.get("vercel-cdn-cache-control"), "no-store");
    assert.doesNotMatch(await response.text(), new RegExp(hash));
  }
});
test("valid token uses a fixed-size hash comparison and permits an authenticated read", async () => {
  assert.doesNotThrow(() => api.authorizeCatalog(`Bearer ${token}`, hash));
  assert.doesNotThrow(() => api.authorizeCatalog(`bearer ${token}`, hash.toUpperCase()));
  const comparisons = [];
  const auth = load(root + "catalog.ts", { "server-only": {}, "node:crypto": { ...crypto, timingSafeEqual: (a, b) => { comparisons.push([a.length, b.length]); return crypto.timingSafeEqual(a, b); } },
    "@/lib/catalog-identity/public": { publicMediaUrl: () => "" }, "@/lib/commerce/minimum-order-quantity": minimum, "@/lib/markets/policy": { MAINLAND_VAT_RATE: .23 } });
  assert.throws(() => auth.authorizeCatalog("Bearer nope", hash));
  auth.authorizeCatalog(`Bearer ${token}`, hash);
  assert.deepEqual(comparisons, [[32, 32], [32, 32]]);
  const route = routeFixture(), response = await route.POST(request());
  assert.equal(response.status, 200); assert.equal(route.queries(), 1);
});
test("input rejects malformed identifiers, variants without products, excessive text and non-integer quantities", () => {
  for (const body of [null, [], { query: "a" }, { query: "**" }, { query: "x".repeat(151) }, { query: "garrafa", quantity: "50" },
    { query: "garrafa", quantity: 0 }, { query: "garrafa", quantity: 2.5 }, { query: "garrafa", quantity: 1000001 },
    { product_id: "id' OR true" }, { variant_id: variantA }, { query: "garrafa", locale: "fr" }, { query: "garrafa", select: "*" }]) assert.throws(() => api.parseCatalogInput(body));
  const parsed = api.parseCatalogInput({ product_id: id, variant_id: variantA, quantity: 1000000, locale: "en" });
  assert.equal(parsed.productId, id); assert.equal(parsed.variantId, variantA); assert.equal(parsed.query, "");
});
test("JSON body is bounded even when content-length is omitted", async () => {
  const route = routeFixture();
  assert.equal((await route.POST(request("{"))).status, 400);
  assert.equal((await route.POST(request({ query: "garrafa" }, `Bearer ${token}`, { "content-type": "text/plain" }))).status, 415);
  assert.equal((await route.POST(request("x".repeat(9000)))).status, 413);
  assert.equal((await route.POST(request({}, `Bearer ${token}`, { "content-length": "9000" }))).status, 413);
  assert.equal(route.queries(), 0);
});
test("backend failures never disclose queries, credentials or provider data", async () => {
  const route = routeFixture({ failure: Error("SUPABASE_SERVICE_ROLE_KEY=SECRET supplier_price=1") });
  const response = await route.POST(request());
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /SECRET|SUPABASE|supplier_price/);
  assert.doesNotMatch(JSON.stringify(route.logs()), /SECRET|SUPABASE|supplier_price/);
});
test("public DTO uses only approved commercial identities and opaque media URLs", () => {
  const dto = api.publicCatalogProduct(product(), input(), now), json = JSON.stringify(dto);
  assert.equal(dto.name, "Garrafa Horizonte"); assert.equal(dto.product_url, "https://360-merchandising.com/produto/360-abcdef123456");
  assert.equal(dto.image_url, `https://360-merchandising.com/api/catalog/media/${id}?asset=main&size=standard`);
  assert.doesNotMatch(json, /SUPPLIER|PRIVATE|SECRET|supplier_id|supplier_price|sku|warehouse|raw_payload|table_code|internal/i);
  assert.deepEqual(Object.keys(dto).sort(), ["id","name","description","product_url","image_url","variant_id","variants","quantity","minimum_quantity","unit_net_cents","vat_bps","tax_basis","currency","price_verified","price_updated_at","updated_at","stock_updated_at","available_quantity","availability","delivery","customization_options","personalization_net_cents","personalization_verified"].sort());
});
test("draft supplier identity never falls back to original supplier names or descriptions", () => {
  const row = product(); row.product_commercial_identities.review_status = "draft";
  const dto = api.publicCatalogProduct(row, input({ locale: "en" }), now);
  assert.equal(dto.name, "Product 360-ABCDEF123456"); assert.equal(dto.description, "");
  assert.match(dto.product_url, /\/en\/produto\/360-/);
  assert.equal(api.publicCatalogProduct(product({ product_commercial_identities: null }), input(), now), null);
});
test("manual products retain public name and slug and reject unsafe path values", () => {
  const row = product({ supplier_id: null, name: "Cabaz Essencial", slug: "cabaz-essencial", short_description: "<p>Oferta de Natal</p>", is_customizable: false });
  const dto = api.publicCatalogProduct(row, input(), now);
  assert.equal(dto.name, "Cabaz Essencial"); assert.equal(dto.description, "Oferta de Natal"); assert.match(dto.product_url, /\/produto\/cabaz-essencial$/);
  assert.equal(api.publicCatalogProduct({ ...row, slug: "../private" }, input(), now), null);
});
test("inactive, unpurchasable and deleted products are not exported", () => {
  for (const overrides of [{ status: "draft" }, { is_active: false }, { is_purchasable: false }, { deleted_at: yesterday }]) assert.equal(api.publicCatalogProduct(product(overrides), input(), now), null);
});
const variants = [{ id: variantA, color_name: "Preto", size: "M", is_active: true }, { id: variantB, color_name: "Azul", size: "L", is_active: true }];
test("no arbitrary variant supplies price or stock when a selection is required", () => {
  const row = product({ product_variants: variants, product_prices: [price({ variant_id: variantA, final_price: 3 }), price({ variant_id: variantB, final_price: 7 })], product_stocks: [{ variant_id: variantA, available_quantity: 999, last_synced_at: yesterday, updated_at: yesterday }] });
  const dto = api.publicCatalogProduct(row, input(), now);
  assert.equal(dto.unit_net_cents, null); assert.equal(dto.price_verified, false); assert.equal(dto.available_quantity, null); assert.equal(dto.variant_id, null);
  const selected = api.publicCatalogProduct(row, input({ productId: id, variantId: variantB }), now);
  assert.equal(selected.unit_net_cents, 700); assert.equal(selected.variant_id, variantB); assert.equal(selected.available_quantity, null);
  assert.equal(api.publicCatalogProduct(row, input({ productId: id, variantId: "44444444-4444-4444-8444-444444444444" }), now), null);
});
test("quantity boundaries and supplier/commercial minimums are respected", () => {
  const row = product({ min_order_quantity: 25, commercial_min_order_quantity: 10, product_prices: [price({ quantity_min: 25, quantity_max: 50 })] });
  assert.equal(api.publicCatalogProduct(row, input({ quantity: 24 }), now).unit_net_cents, null);
  assert.equal(api.publicCatalogProduct(row, input({ quantity: 25 }), now).unit_net_cents, 1250);
  assert.equal(api.publicCatalogProduct(row, input({ quantity: 50 }), now).unit_net_cents, 1250);
  assert.equal(api.publicCatalogProduct(row, input({ quantity: 51 }), now).unit_net_cents, null);
});
test("expired, future, invalid and conflicting prices are not verified", () => {
  for (const entry of [price({ valid_until: "2026-12-14T10:00:00Z" }), price({ valid_from: "2026-12-15T00:00:00Z" }), price({ valid_from: "invalid" }), price({ final_price: 0 }), price({ final_price: -1 }), price({ final_price: "NaN" }), price({ currency: "USD" })]) {
    const dto = api.publicCatalogProduct(product({ product_prices: [entry] }), input(), now); assert.equal(dto.unit_net_cents, null); assert.equal(dto.price_verified, false);
  }
  assert.equal(api.publicCatalogProduct(product({ product_prices: [price(), price({ final_price: 8 })] }), input(), now).unit_net_cents, null);
});
test("selected variant uses its own price schedule without an expired-price fallback", () => {
  const row = product({ product_variants: variants, product_prices: [price(), price({ variant_id: variantB, valid_until: yesterday })] });
  assert.equal(api.publicCatalogProduct(row, input({ productId: id, variantId: variantB }), now).unit_net_cents, null);
  assert.equal(api.publicCatalogProduct({ ...row, product_prices: [price()] }, input({ productId: id, variantId: variantB }), now).unit_net_cents, 1250);
});
test("price update uses actual price timestamps; stock timestamp reflects the oldest included snapshot", () => {
  const row = product({ updated_at: "2026-12-14T09:59:00Z", product_prices: [price({ override_updated_at: "2026-12-14T08:30:00Z" })], product_stocks: [
    { variant_id: null, available_quantity: 10, last_synced_at: yesterday, updated_at: older },
    { variant_id: null, available_quantity: 20, last_synced_at: older, updated_at: older },
  ] });
  const dto = api.publicCatalogProduct(row, input(), now);
  assert.equal(dto.price_updated_at, "2026-12-14T08:30:00.000Z"); assert.equal(dto.stock_updated_at, "2026-12-10T09:00:00.000Z"); assert.equal(dto.available_quantity, 30);
  assert.notEqual(dto.price_updated_at, dto.updated_at);
});
test("unknown and truncated stock do not become zero or a partial promise", () => {
  assert.equal(api.publicCatalogProduct(product({ product_stocks: [] }), input(), now).available_quantity, null);
  assert.equal(api.publicCatalogProduct(product({ product_stocks: [{ variant_id: null, available_quantity: -1 }] }), input(), now).available_quantity, null);
  assert.equal(api.publicCatalogProduct(product({ product_stocks: Array.from({ length: 20 }, () => ({ variant_id: null, available_quantity: 100 })) }), input(), now).available_quantity, null);
});
test("customisation cost is unknown unless the product explicitly has no customisation", () => {
  const custom = api.publicCatalogProduct(product(), input(), now);
  assert.equal(custom.personalization_net_cents, null); assert.equal(custom.personalization_verified, false);
  assert.deepEqual(JSON.parse(JSON.stringify(custom.customization_options)), [{ name: "Gravação laser", location: "Frente", max_colors: 1 }]);
  const none = api.publicCatalogProduct(product({ is_customizable: false }), input(), now);
  assert.equal(none.personalization_net_cents, 0); assert.equal(none.personalization_verified, true);
  assert.equal(api.publicCatalogProduct(product({ is_customizable: null }), input(), now).personalization_net_cents, null);
  assert.equal(none.vat_bps, 2300); assert.equal(none.tax_basis, "Portugal Continental"); assert.match(none.delivery, /dependem da morada/);
});

function dataFixture(rows = [product()], identity = null) {
  const calls = [], cacheCalls = [];
  const db = { from: table => {
    const query = { then: resolve => resolve({ data: rows, error: null }), maybeSingle: async () => ({ data: identity, error: null }) };
    for (const method of ["select", "eq", "is", "order", "limit", "or", "textSearch", "abortSignal"]) query[method] = (...args) => { calls.push([table, method, ...args]); return query; };
    return query;
  } };
  const data = load(root + "catalog-data.ts", { "server-only": {}, "next/cache": { unstable_cache: (fn, key, options) => { assert.equal(options.revalidate, 60); return (...args) => { cacheCalls.push(args); return fn(...args); }; } },
    "@/lib/supabase/admin": { createSupabaseAdminClient: () => db }, "./catalog": api });
  return { ...data, calls, cacheCalls };
}
test("database read uses active/purchasable/deleted filters, indexed text search and bounded children", async () => {
  const data = dataFixture(); await data.readCatalogRows(input());
  for (const [field, value] of [["status", "active"], ["is_active", true], ["is_purchasable", true]]) assert.ok(data.calls.some(([, method, key, actual]) => method === "eq" && key === field && actual === value));
  assert.ok(data.calls.some(([, method, key, value]) => method === "is" && key === "deleted_at" && value === null));
  assert.ok(data.calls.some(([, method, key, text, options]) => method === "textSearch" && key === "search_vector" && text === "garrafa" && options.config === "portuguese"));
  assert.ok(data.calls.some(([, method, size, options]) => method === "limit" && size === 20 && !options));
  for (const [table, limit] of [["product_variants", 50], ["product_prices", 40], ["product_stocks", 20], ["product_customization_options", 24]]) assert.ok(data.calls.some(([, method, size, options]) => method === "limit" && size === limit && options?.referencedTable === table));
  assert.doesNotMatch(data.catalogSelection("pt"), /supplier_price|warehouse_code|\bsku\b|raw_payload|handling_cost|margin|external_url/);
});
test("explicit IDs and public references use indexed lookups, with exact variant scope", async () => {
  const data = dataFixture(); await data.readCatalogRows(input({ productId: id, variantId: variantB }));
  assert.ok(data.calls.some(([, method, field, value]) => method === "eq" && field === "id" && value === id));
  assert.ok(data.calls.some(([, method, field, value]) => method === "eq" && field === "product_stocks.variant_id" && value === variantB));
  assert.ok(!data.calls.some(([, method]) => method === "textSearch"));
  const reference = dataFixture([product()], { product_id: id }); await reference.readCatalogRows(input({ query: "360-abcdef123456" }));
  assert.ok(reference.calls.some(([table, method, field, value]) => table === "product_commercial_identities" && method === "eq" && field === "public_reference" && value === "360-ABCDEF123456"));
});
test("response timestamp is fresh and row caching is shared across quantity changes", async () => {
  const data = dataFixture(); const before = Date.now();
  const response = await data.getCreativflowCatalog(input({ quantity: 50 })); await data.getCreativflowCatalog(input({ quantity: 60 }));
  assert.ok(Date.parse(response.fetched_at) >= before);
  assert.equal(data.cacheCalls[0][0].quantity, 1); assert.equal(data.cacheCalls[1][0].quantity, 1);
  assert.ok(Number.isInteger(data.cacheCalls[0][1]));
});
