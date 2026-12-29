import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as crypto from 'node:crypto';
import sharp from 'sharp';
import { z } from 'zod';

function load(file, imports = {}, globals = {}) {
  const exports = {};
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const names = Object.keys(globals);
  vm.runInThisContext(`(function(exports, require${names.map(name => `,${name}`).join('')}) { ${compiled}\n})`, { filename: file })(
    exports, name => { assert.ok(name in imports, `Unexpected import ${name}`); return imports[name]; }, ...Object.values(globals),
  );
  return exports;
}

const gallery = load('src/lib/catalog/product-gallery.ts');
const policy = load('src/lib/admin-quotes/image-policy.ts', { '@/lib/catalog/product-gallery': gallery });
const shop = 'https://shop.example';
const storage = 'https://project.supabase.co';
const productId = '11111111-1111-4111-8111-111111111111';
const blueId = '22222222-2222-4222-8222-222222222222';
const redId = '33333333-3333-4333-8333-333333333333';
const assetId = '44444444-4444-4444-8444-444444444444';
const otherId = '55555555-5555-4555-8555-555555555555';
const adminId = '66666666-6666-4666-8666-666666666666';
const source = name => `https://cdn.hideacontent.com/public/products/1000x1000/${name}`;

function product() {
  return {
    sku: '90001', name: 'Private supplier name', catalog_source: 'supplier', all_image_list: null,
    product_commercial_identities: { review_status: 'ready', public_reference: '360-TEST', translations: { pt: { name: 'Caneta de ensaio' } } },
    product_variants: [
      { id: redId, color_code: '05', color_name: 'Vermelho' },
      { id: blueId, color_code: '04', color_name: 'Azul' },
    ],
    product_images: ['90001_05.jpg', '90001_group.jpg', '90001_04.jpg', '90001_04_logo.jpg'].map((name, index) => ({
      external_url: source(name), storage_url: null, variant_id: null, image_type: 'main', is_primary: index === 0, sort_order: index,
    })),
  };
}

/** A minimal fluent fixture that records queries while retaining immutable assets. */
function database({ row = product(), assets = [], assetError = null } = {}) {
  const calls = [];
  const records = assets.map(asset => ({ ...asset }));
  return {
    calls, records,
    from(table) {
      const request = { table, filters: [], columns: '', inserted: null };
      const execute = async single => {
        calls.push(structuredClone(request));
        if (table === 'products') return { data: row, error: null };
        assert.equal(table, 'admin_quote_images');
        if (assetError) return { data: null, error: assetError };
        if (request.inserted) {
          const value = request.inserted;
          if (records.some(record => record.content_hash === value.content_hash)) return { data: null, error: { code: '23505' } };
          const saved = { id: records.length ? otherId : assetId, ...value };
          records.push(saved);
          return { data: { id: saved.id }, error: null };
        }
        let matches = records.filter(record => request.filters.every(filter =>
          filter.operator === 'in' ? filter.value.includes(record[filter.column]) : record[filter.column] === filter.value));
        matches = matches.map(record => Object.fromEntries(request.columns.split(',').map(key => [key, record[key]])));
        return { data: single ? matches[0] ?? null : matches, error: null };
      };
      const builder = {
        select(columns) { request.columns = columns; return this; },
        eq(column, value) { request.filters.push({ operator: 'eq', column, value }); return this; },
        is(column, value) { request.filters.push({ operator: 'eq', column, value }); return this; },
        in(column, value) { request.filters.push({ operator: 'in', column, value }); return this; },
        insert(value) { request.inserted = value; return this; },
        maybeSingle() { return execute(true); },
        single() { return execute(true); },
        then(resolve, reject) { return execute(false).then(resolve, reject); },
      };
      return builder;
    },
  };
}

function imageModule({ db = database(), fetcher = async () => { throw new Error('Unexpected network request'); } } = {}) {
  return load('src/lib/admin-quotes/images.ts', {
    'server-only': {}, 'node:crypto': crypto, sharp, zod: { z },
    '@/lib/supabase/admin': { createSupabaseAdminClient: () => db },
    '@/lib/catalog/product-gallery': gallery, './image-policy': policy,
  }, { fetch: fetcher, process: { env: { NEXT_PUBLIC_SUPABASE_URL: storage } } });
}

const png = await sharp({ create: { width: 800, height: 400, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
const normalizer = imageModule();
const thumbnail = await normalizer.normalizeQuoteImage(png);

test('catalogue source policy accepts only the expected HTTPS photo paths, including after URL decoding', () => {
  for (const url of [
    source('90001_04.jpg'), 'https://cdn.hideacontent.com/public/products/500x500/90001_(1).png',
    'https://cdn.hideacontent.com/public/products_hr/90001_04.webp',
    `${storage}/storage/v1/object/public/product-photos/admin/article%20photo.jpg`,
  ]) assert.equal(policy.isAllowedQuoteImageSource(url, storage), true, url);
  for (const url of [
    'http://cdn.hideacontent.com/public/products/500x500/a.jpg',
    'https://cdn.hideacontent.com.attacker.example/public/products/500x500/a.jpg',
    'https://user:pass@cdn.hideacontent.com/public/products/500x500/a.jpg',
    'https://cdn.hideacontent.com:8443/public/products/500x500/a.jpg',
    `${source('a.jpg')}?next=https://127.0.0.1`, `${source('a.jpg')}#fragment`,
    source('a%2fb.jpg'), source('a%5cb.jpg'), source('a%252fb.jpg'), source('a..jpg'), source('a%00.jpg'),
    source('broken%.jpg'), 'https://cdn.hideacontent.com/public/printing/a.jpg',
    `${storage}/storage/v1/object/authenticated/private/a.jpg`,
    `${storage}/storage/v1/object/public/bucket/a%2fb.jpg`,
    `${storage}/storage/v1/object/public/bucket/a%252fb.jpg`,
    `${storage}/storage/v1/object/public/`, `${storage}/storage/v1/object/public//a.jpg`,
    'https://other.supabase.co/storage/v1/object/public/bucket/a.jpg', 'data:image/png;base64,AAAA',
    'http://127.0.0.1/a.jpg', '//cdn.hideacontent.com/public/products/500x500/a.jpg',
  ]) assert.equal(policy.isAllowedQuoteImageSource(url, storage), false, url);
});

test('received bytes are bounded without trusting Content-Length, and oversized streams are cancelled', async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(3)); controller.enqueue(new Uint8Array(3)); },
    cancel() { cancelled = true; },
  });
  await assert.rejects(policy.readQuoteImageBody(body, 5), error => error.status === 413);
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
  assert.deepEqual(await policy.readQuoteImageBody(new Response('abc').body, 3), Buffer.from('abc'));
  await assert.rejects(policy.readQuoteImageBody(new Response('').body, 3), /vazio/);
  await assert.rejects(policy.readQuoteImageBody(null, 3), /vazio/);
});

test('catalogue choices preserve the selected colour, never substitute another variant or a logo example', async () => {
  const images = imageModule();
  const blue = await images.getQuoteCatalogImages(productId, blueId);
  assert.equal(blue.images.length, 2);
  assert.equal(blue.images[0].matchesVariant, true);
  assert.equal(blue.recommendedId, blue.images[0].id);
  assert.match(blue.images[0].alt, /Caneta de ensaio · Azul/);
  assert.match(blue.images[1].alt, /fotografia geral/);
  assert.ok(blue.images.every(image => image.url.startsWith('/api/admin/orcamentos/imagens/catalogo?')));
  assert.doesNotMatch(JSON.stringify(blue), /hideacontent|supplier|90001|Vermelho|_logo/);
  await assert.rejects(images.getQuoteCatalogImages(productId, otherId), /não pertence/);
  const red = await images.getQuoteCatalogImages(productId, redId);
  await assert.rejects(images.getQuoteCatalogImageBytes(productId, blueId, red.recommendedId), error => error.status === 404);
  await assert.rejects(images.getQuoteCatalogImageBytes(productId, blueId, source('90001_04.jpg')), /não é válida/);

  const incomplete = product();
  incomplete.product_images = incomplete.product_images.filter(image => !image.external_url.includes('_04'));
  const missing = imageModule({ db: database({ row: incomplete }) });
  const choices = await missing.getQuoteCatalogImages(productId, blueId);
  assert.equal(choices.images.length, 1);
  assert.equal(choices.recommendedId, null);
  assert.equal(await missing.getQuoteCatalogImageBytes(productId, blueId), null);
});

test('normalization uses real image content, removes transparency and constrains pixels and JPEG size', async () => {
  const raw = await sharp(thumbnail.bytes).raw().toBuffer({ resolveWithObject: true });
  const metadata = await sharp(thumbnail.bytes).metadata();
  assert.equal(metadata.format, 'jpeg');
  assert.equal(metadata.width / metadata.height, 2);
  assert.ok(metadata.width <= 500 && metadata.height <= 500);
  assert.ok(thumbnail.bytes.length <= 32 * 1024);
  assert.equal(raw.info.channels, 3);
  assert.ok(raw.data.subarray(0, 3).every(channel => channel >= 250), 'Transparent pixels should become white');
  const webp = await sharp({ create: { width: 180, height: 360, channels: 3, background: '#2255aa' } }).webp().toBuffer();
  for (const bytes of [webp, thumbnail.bytes]) {
    const result = await normalizer.normalizeQuoteImage(bytes);
    const decoded = await sharp(result.bytes).metadata();
    assert.equal(decoded.format, 'jpeg');
    assert.ok(result.bytes.length <= 32 * 1024);
    assert.ok(result.width <= 500 && result.height <= 500);
  }
  for (const bytes of [Buffer.from('not an image'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')]) {
    await assert.rejects(normalizer.normalizeQuoteImage(bytes), policy.QuoteImageError);
  }
  await assert.rejects(normalizer.normalizeQuoteImage(new Uint8Array(4 * 1024 * 1024 + 1)), error => error.status === 413);
  const oversized = await sharp({ create: { width: 5001, height: 5000, channels: 3, background: 'white' } }).png().toBuffer();
  assert.ok(oversized.length < 4 * 1024 * 1024);
  await assert.rejects(normalizer.normalizeQuoteImage(oversized), policy.QuoteImageError);
  const frames = Buffer.from([255,0,0,255,0,0,255,0,0,255,0,0,0,0,255,0,0,255,0,0,255,0,0,255]);
  const animated = await sharp(frames, { raw: { width: 2, height: 4, channels: 3, pageHeight: 2 } }).webp({ loop: 0, delay: [100, 100] }).toBuffer();
  assert.equal((await sharp(animated, { animated: true }).metadata()).pages, 2);
  await assert.rejects(normalizer.normalizeQuoteImage(animated), /estática/);
});

test('remote photos are bounded, decoded and fetched without redirects or response caching', async () => {
  const calls = [];
  const images = imageModule({ fetcher: async (url, options) => {
    calls.push({ url, options });
    return new Response(png, { headers: { 'content-type': 'image/png' } });
  } });
  const result = await images.getQuoteCatalogImageBytes(productId, blueId);
  assert.equal((await sharp(result.bytes).metadata()).format, 'jpeg');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/products\/500x500\/90001_04\.jpg$/);
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.cache, 'no-store');
  assert.ok(calls[0].options.signal instanceof AbortSignal);
  for (const response of [
    new Response(null, { status: 302, headers: { location: 'http://127.0.0.1' } }),
    new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }),
    new Response('not a JPEG', { headers: { 'content-type': 'image/jpeg' } }),
    new Response(new Uint8Array(4 * 1024 * 1024 + 1), { headers: { 'content-type': 'image/jpeg', 'content-length': '1' } }),
  ]) {
    const invalid = imageModule({ fetcher: async () => response });
    await assert.rejects(invalid.getQuoteCatalogImageBytes(productId, blueId), policy.QuoteImageError);
  }
});

test('persisted snapshots deduplicate identical bytes and remain independent of live catalogue or network', async () => {
  const db = database();
  let networkCalls = 0;
  const images = imageModule({ db, fetcher: async () => { networkCalls++; throw new Error('Offline'); } });
  const first = await images.persistQuoteImage(adminId, thumbnail, 'Primeira fotografia');
  const next = await images.persistQuoteImage(adminId, thumbnail, 'Fotografia com outra legenda');
  assert.equal(first.id, next.id);
  assert.notEqual(first.alt, next.alt);
  assert.equal(db.records.length, 1);
  assert.equal(db.calls.filter(call => call.inserted).length, 1);
  assert.equal(db.records[0].created_by, adminId);
  const image = { ...first, kind: 'mockup' };
  assert.equal(await images.validateQuoteImages([{ image }, { image }]), true);
  assert.equal(await images.validateQuoteImages([{ image: { ...image, id: otherId } }]), false);
  assert.equal(await images.validateQuoteImages([{ image: null }, {}]), true);
  const stored = await images.loadQuoteImages([{ image }, { image }, { image: null }, {}]);
  assert.equal(stored.size, 1);
  assert.deepEqual(Buffer.from(stored.get(first.id)), thumbnail.bytes);
  assert.deepEqual(Buffer.from(await images.getQuoteImageBytes(first.id)), thumbnail.bytes);
  assert.equal(await images.getQuoteImageBytes('not-a-uuid'), null);
  assert.equal(networkCalls, 0);
  const unavailable = imageModule({ db: database({ assetError: { message: 'Unavailable' } }) });
  assert.equal((await unavailable.loadQuoteImages([{ image }])).size, 0, 'Optional missing images must not block a historical PDF');
});

function routes({ denied = false } = {}) {
  const calls = [];
  const mocks = {
    getQuoteCatalogImages: async () => { calls.push('catalogue'); return { images: [], recommendedId: null }; },
    getQuoteCatalogImageBytes: async (...args) => { calls.push(['catalogue-bytes', ...args]); return { ...thumbnail, alt: 'Fotografia' }; },
    getQuoteImageBytes: async id => { calls.push(['snapshot', id]); return id === assetId ? thumbnail.bytes : null; },
    normalizeQuoteImage: async bytes => { calls.push(['normalize', bytes.byteLength]); return thumbnail; },
    persistQuoteImage: async (actor, _thumbnail, alt) => { calls.push(['persist', actor, alt]); return { id: assetId, alt, kind: 'product' }; },
  };
  const imports = {
    zod: { z }, '@/lib/admin-quotes/images': mocks, '@/lib/admin-quotes/image-policy': policy,
    '@/lib/auth/assert-admin': { assertAdminAccess: async path => {
      calls.push('authorize');
      assert.equal(path, '/admin/orcamentos');
      if (denied) throw new Error('DENIED');
      return { userId: adminId };
    } },
  };
  return {
    calls,
    post: load('src/app/api/admin/orcamentos/imagens/route.ts', imports).POST,
    catalogue: load('src/app/api/admin/orcamentos/imagens/catalogo/route.ts', imports).GET,
    snapshot: load('src/app/api/admin/orcamentos/imagens/[imageId]/route.ts', imports).GET,
  };
}

const jsonRequest = (value, headers = {}) => new Request(`${shop}/api/admin/orcamentos/imagens`, {
  method: 'POST', headers: { origin: shop, 'content-type': 'application/json', ...headers }, body: JSON.stringify(value),
});
const imageContext = (id = assetId) => ({ params: Promise.resolve({ imageId: id }) });

function assertPrivate(response) {
  assert.match(response.headers.get('Cache-Control'), /private.*no-store/);
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
}

test('all image endpoints authenticate before accessing catalogue, pixels or stored snapshots', async () => {
  for (const call of [
    h => h.post(jsonRequest({ productId, variantId: blueId })),
    h => h.catalogue(new Request(`${shop}/api/admin/orcamentos/imagens/catalogo?productId=${productId}`)),
    h => h.snapshot(new Request(`${shop}/api/admin/orcamentos/imagens/${assetId}`), imageContext()),
  ]) {
    const h = routes({ denied: true });
    await assert.rejects(call(h), /DENIED/);
    assert.deepEqual(h.calls, ['authorize']);
  }
});

test('image mutations reject foreign origins and oversized chunked bodies before processing or persisting', async () => {
  for (const headers of [{ origin: 'https://attacker.example' }, { origin: '' }, { 'sec-fetch-site': 'cross-site' }]) {
    const h = routes();
    const response = await h.post(jsonRequest({ productId }, headers));
    assert.equal(response.status, 403);
    assertPrivate(response);
    assert.deepEqual(h.calls, ['authorize']);
  }
  const h = routes();
  const stream = new ReadableStream({ start(controller) {
    controller.enqueue(new Uint8Array(4 * 1024 * 1024));
    controller.enqueue(new Uint8Array(64 * 1024 + 1));
    controller.close();
  } });
  const request = new Request(`${shop}/api/admin/orcamentos/imagens`, {
    method: 'POST', duplex: 'half', body: stream,
    headers: { origin: shop, 'content-type': 'multipart/form-data; boundary=example', 'content-length': '1' },
  });
  const response = await h.post(request);
  assert.equal(response.status, 413);
  assertPrivate(response);
  assert.deepEqual(h.calls, ['authorize']);
});

test('authorized catalogue selection and file upload persist with the session actor and private responses', async () => {
  const selected = routes();
  const response = await selected.post(jsonRequest({ productId, variantId: blueId, actorId: otherId, url: 'http://127.0.0.1' }));
  assert.equal(response.status, 200);
  assertPrivate(response);
  assert.equal((await response.json()).data.id, assetId);
  assert.deepEqual(selected.calls.find(call => call[0] === 'catalogue-bytes'), ['catalogue-bytes', productId, blueId, undefined]);
  assert.equal(selected.calls.find(call => call[0] === 'persist')[1], adminId);

  const uploaded = routes();
  const form = new FormData();
  form.set('file', new File([png], 'photo.png', { type: 'application/octet-stream' }));
  form.set('alt', 'Artigo manual');
  const uploadResponse = await uploaded.post(new Request(`${shop}/api/admin/orcamentos/imagens`, { method: 'POST', headers: { origin: shop }, body: form }));
  assert.equal(uploadResponse.status, 200);
  assertPrivate(uploadResponse);
  assert.deepEqual(uploaded.calls.find(call => call[0] === 'normalize'), ['normalize', png.length]);
  assert.deepEqual(uploaded.calls.find(call => call[0] === 'persist'), ['persist', adminId, 'Artigo manual']);
});

test('snapshot and catalogue image responses are JPEGs and cannot be shared through public caches', async () => {
  const h = routes();
  const snapshot = await h.snapshot(new Request(`${shop}/api/admin/orcamentos/imagens/${assetId}`), imageContext());
  assert.equal(snapshot.status, 200);
  assertPrivate(snapshot);
  assert.equal(snapshot.headers.get('Content-Type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await snapshot.arrayBuffer()), thumbnail.bytes);
  const missing = await h.snapshot(new Request(`${shop}/api/admin/orcamentos/imagens/${otherId}`), imageContext(otherId));
  assert.equal(missing.status, 404);
  assertPrivate(missing);
  const catalogue = await h.catalogue(new Request(`${shop}/api/admin/orcamentos/imagens/catalogo?productId=${productId}&variantId=${blueId}&assetId=abc`));
  assert.equal(catalogue.headers.get('Content-Type'), 'image/jpeg');
  assertPrivate(catalogue);
});
