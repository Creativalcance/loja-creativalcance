import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as crypto from 'node:crypto';
import * as pdfLib from 'pdf-lib';
import { z } from 'zod';

function load(file, imports = {}) {
  const exports = {};
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInThisContext(`(function(exports, require) { ${compiled}\n})`, { filename: file })(exports, name => {
    assert.ok(name in imports, `Unexpected import ${name}`);
    return imports[name];
  });
  return exports;
}

const policy = load('src/lib/admin-quotes/attachment-policy.ts');
const id = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const adminId = '33333333-3333-4333-8333-333333333333';
const thirdId = '44444444-4444-4444-8444-444444444444';
const shop = 'https://shop.example';

function database({ initial = [], error = null } = {}) {
  const records = initial.map(row => ({ ...row }));
  const calls = [];
  return {
    records, calls,
    from(table) {
      assert.equal(table, 'admin_quote_attachments');
      const request = { table, columns: '', filters: [], inserted: null };
      const execute = async single => {
        calls.push(structuredClone(request));
        if (error) return { data: null, error };
        let rows;
        if (request.inserted) {
          if (records.some(row => row.content_hash === request.inserted.content_hash)) return { data: null, error: { code: '23505' } };
          const row = { id: [id, otherId, thirdId][records.length], ...request.inserted };
          records.push(row);
          rows = [row];
        } else {
          rows = records.filter(row => request.filters.every(filter =>
            filter.type === 'in' ? filter.value.includes(row[filter.column]) : row[filter.column] === filter.value));
        }
        const values = rows.map(row => Object.fromEntries(request.columns.split(',').map(key => [key, row[key]])));
        return { data: single ? values[0] ?? null : values, error: null };
      };
      return {
        select(columns) { request.columns = columns; return this; },
        eq(column, value) { request.filters.push({ type: 'eq', column, value }); return this; },
        in(column, value) { request.filters.push({ type: 'in', column, value }); return this; },
        insert(value) { request.inserted = value; return this; },
        maybeSingle() { return execute(true); },
        single() { return execute(true); },
        then(resolve, reject) { return execute(false).then(resolve, reject); },
      };
    },
  };
}

function moduleFor(db = database()) {
  return load('src/lib/admin-quotes/attachments.ts', {
    'server-only': {}, 'node:crypto': crypto, 'pdf-lib': pdfLib, zod: { z },
    '@/lib/supabase/admin': { createSupabaseAdminClient: () => db }, './attachment-policy': policy,
  });
}

async function fixture(pageCount = 2, interactive = false) {
  const document = await pdfLib.PDFDocument.create({ updateMetadata: false });
  const font = await document.embedFont(pdfLib.StandardFonts.Helvetica);
  for (let index = 0; index < pageCount; index++) {
    const page = document.addPage(index % 2 ? [420, 297] : [300, 450]);
    page.drawText(`Mockup page ${index + 1}`, { x: 25, y: 200, size: 18, font });
    if (index % 2) page.setRotation(pdfLib.degrees(90));
  }
  if (interactive) {
    document.addJavaScript('startup', 'app.alert("fixture-script");');
    await document.attach(Buffer.from('fixture-embedded-file'), 'unused.txt');
    const action = document.context.obj({ S: 'JavaScript', JS: pdfLib.PDFString.of('app.alert("page-action");') });
    const annotation = document.context.register(document.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0,0,20,20], A: action }));
    const page = document.getPage(0);
    page.node.set(pdfLib.PDFName.of('Annots'), document.context.obj([annotation]));
    page.node.set(pdfLib.PDFName.of('AA'), document.context.obj({ O: action }));
    document.catalog.set(pdfLib.PDFName.of('OpenAction'), action);
  }
  return document;
}

function contentStreams(document, page) {
  const contents = page.node.Contents();
  const references = contents instanceof pdfLib.PDFArray ? contents.asArray() : [contents];
  return references.map(reference => Buffer.from(pdfLib.decodePDFRawStream(document.context.lookup(reference)).decode()).toString('utf8'));
}

const normalization = moduleFor();
const source = await fixture();
const originalBytes = await source.save({ addDefaultPage: false });
const originalDocument = await pdfLib.PDFDocument.load(originalBytes, { updateMetadata: false });
const normalized = await normalization.normalizeQuoteAttachment(originalBytes);
const attachment = { id, name: 'Maquete.pdf', size: normalized.byteSize, pageCount: normalized.pageCount };
const savedRow = overrides => ({
  id, filename: 'Maquete.pdf', byte_size: normalized.byteSize, page_count: normalized.pageCount,
  pdf_base64: normalized.base64, content_hash: normalized.contentHash, created_by: adminId, ...overrides,
});

test('normalization preserves every page, orientation and drawing content, with deterministic snapshots', async () => {
  const result = await normalization.normalizeQuoteAttachment(originalBytes);
  assert.equal(result.byteSize, result.bytes.byteLength);
  assert.ok(result.byteSize <= policy.MAX_QUOTE_ATTACHMENT_BYTES);
  assert.equal(result.base64, Buffer.from(result.bytes).toString('base64'));
  assert.equal(result.contentHash, normalized.contentHash);
  assert.deepEqual(result.bytes, normalized.bytes);
  const copy = await pdfLib.PDFDocument.load(result.bytes, { updateMetadata: false });
  assert.equal(copy.getPageCount(), 2);
  for (let index = 0; index < 2; index++) {
    assert.deepEqual(copy.getPage(index).getSize(), source.getPage(index).getSize());
    assert.equal(copy.getPage(index).getRotation().angle, source.getPage(index).getRotation().angle);
    assert.deepEqual(contentStreams(copy, copy.getPage(index)), contentStreams(originalDocument, originalDocument.getPage(index)));
  }
});

test('normalization removes page annotations, actions, catalogue scripts and embedded files', async () => {
  const document = await fixture(2, true);
  const bytes = await document.save({ addDefaultPage: false });
  const original = await pdfLib.PDFDocument.load(bytes, { updateMetadata: false });
  const output = await normalization.normalizeQuoteAttachment(bytes);
  const copy = await pdfLib.PDFDocument.load(output.bytes, { updateMetadata: false });
  assert.equal(copy.getPageCount(), 2);
  for (const field of ['Names', 'OpenAction', 'AA', 'AcroForm']) assert.equal(copy.catalog.has(pdfLib.PDFName.of(field)), false);
  for (const page of copy.getPages()) {
    assert.equal(page.node.has(pdfLib.PDFName.of('Annots')), false);
    assert.equal(page.node.has(pdfLib.PDFName.of('AA')), false);
  }
  const objects = copy.context.enumerateIndirectObjects().map(([, object]) => object.toString()).join('\n');
  assert.doesNotMatch(objects, /fixture-script|page-action|unused\.txt|\/JavaScript|\/EmbeddedFiles/);
  assert.deepEqual(contentStreams(copy, copy.getPage(0)), contentStreams(original, original.getPage(0)));
});

test('invalid, oversized, empty, protected and form PDFs are refused instead of being silently changed', async () => {
  await assert.rejects(normalization.normalizeQuoteAttachment(Buffer.from('not a PDF')), error => error.status === 422);
  await assert.rejects(normalization.normalizeQuoteAttachment(new Uint8Array()), error => error.status === 413);
  await assert.rejects(normalization.normalizeQuoteAttachment(new Uint8Array(policy.MAX_QUOTE_ATTACHMENT_BYTES + 1)), error => error.status === 413);
  const empty = await fixture(0);
  await assert.rejects(normalization.normalizeQuoteAttachment(await empty.save({ addDefaultPage: false })), /entre 1 e 12/);
  const tooMany = await fixture(13);
  await assert.rejects(normalization.normalizeQuoteAttachment(await tooMany.save()), /entre 1 e 12/);
  const form = await fixture(1);
  form.getForm().createTextField('Client name').setText('Unflattened field');
  await assert.rejects(normalization.normalizeQuoteAttachment(await form.save()), /formulários/);
  const protectedDocument = await fixture(1);
  // A structurally valid PDF marked as encrypted must be refused before any
  // attempt to read protected contents. No decryption is performed here.
  protectedDocument.context.trailerInfo.Encrypt = protectedDocument.context.register(protectedDocument.context.obj({ Filter: 'Standard' }));
  await assert.rejects(normalization.normalizeQuoteAttachment(await protectedDocument.save()), /protegido/);
});

test('unexpected interactive actions in copied resources are rejected', async () => {
  const document = await fixture(1);
  const resources = document.getPage(0).node.Resources();
  resources.set(pdfLib.PDFName.of('UnexpectedAction'), document.context.obj({ S: 'JavaScript', JS: pdfLib.PDFString.of('app.alert("resource-action")') }));
  await assert.rejects(normalization.normalizeQuoteAttachment(await document.save()), /interativo/);
});

test('persistence reuses identical normalized PDFs and stores only canonical server metadata', async () => {
  const db = database();
  const api = moduleFor(db);
  const first = await api.persistQuoteAttachment(adminId, normalized, '../Maquete cliente.pdf');
  const repeated = await api.persistQuoteAttachment(adminId, normalized, 'A differently named copy.pdf');
  assert.deepEqual(first, repeated);
  assert.equal(first.name, 'Maquete cliente.pdf');
  assert.equal(first.size, normalized.byteSize);
  assert.equal(first.pageCount, 2);
  assert.equal(db.records.length, 1);
  assert.equal(db.calls.filter(call => call.inserted).length, 1);
  assert.equal(db.records[0].created_by, adminId);
  assert.equal(db.records[0].content_hash, normalized.contentHash);
});

test('attachment validation rejects missing IDs, duplicate IDs, wrong metadata and aggregate limits', async () => {
  const db = database({ initial: [savedRow()] });
  const api = moduleFor(db);
  await api.validateQuoteAttachments();
  await api.validateQuoteAttachments([]);
  assert.equal(db.calls.length, 0);
  await api.validateQuoteAttachments([attachment]);
  await api.validateQuoteAttachments([{ ...attachment, name: 'Maquete principal' }]);
  await assert.rejects(api.validateQuoteAttachments([{ ...attachment, id: otherId }]), error => error.status === 404);
  await assert.rejects(api.validateQuoteAttachments([{ ...attachment, size: attachment.size + 1 }]), /versão guardada/);
  await assert.rejects(api.validateQuoteAttachments([{ ...attachment, pageCount: 1 }]), /versão guardada/);
  await assert.rejects(api.validateQuoteAttachments([attachment, attachment]), /duas vezes/);
  await assert.rejects(api.validateQuoteAttachments([attachment, { ...attachment, id: attachment.id.toUpperCase() }]), /duas vezes/);
  await assert.rejects(api.validateQuoteAttachments([attachment, { ...attachment, id: otherId }, { ...attachment, id: thirdId }, { ...attachment, id: adminId }]), /até 3/);
  await assert.rejects(api.validateQuoteAttachments([
    { ...attachment, size: 1024 * 1024 + 1 }, { ...attachment, id: otherId, size: 1024 * 1024 },
  ]), error => error.status === 413);
  const failed = moduleFor(database({ error: { message: 'private infrastructure detail' } }));
  await assert.rejects(failed.validateQuoteAttachments([attachment]), error => error.status === 503 && !error.message.includes('private'));
});

test('historical attachment loading is complete and integrity checked; missing pages are never omitted silently', async () => {
  const api = moduleFor(database({ initial: [savedRow()] }));
  const map = await api.loadQuoteAttachments([attachment]);
  assert.equal(map.size, 1);
  assert.deepEqual(map.get(id), normalized.bytes);
  assert.equal((await api.loadQuoteAttachments()).size, 0);
  const downloaded = await api.getQuoteAttachment(id);
  assert.equal(downloaded.name, 'Maquete.pdf');
  assert.deepEqual(downloaded.bytes, normalized.bytes);
  assert.equal(await api.getQuoteAttachment('not-a-uuid'), null);
  await assert.rejects(api.loadQuoteAttachments([attachment, { ...attachment, id: otherId }]), error => error.status === 404 && /incompleto/.test(error.message));
  for (const corrupt of [{ pdf_base64: 'JVBERi0AAAAA' }, { content_hash: '0'.repeat(64) }, { byte_size: normalized.byteSize + 1 }]) {
    const invalid = moduleFor(database({ initial: [savedRow(corrupt)] }));
    await assert.rejects(invalid.getQuoteAttachment(id), error => error.status === 503);
  }
  const failed = moduleFor(database({ error: { message: 'private SQL detail' } }));
  await assert.rejects(failed.loadQuoteAttachments([attachment]), error => error.status === 503 && /incompleto/.test(error.message));
});

test('filenames are safe for download headers and preserve ordinary Portuguese names', () => {
  assert.equal(policy.sanitizeQuoteAttachmentFilename('C:\\folder\\Maquete São João.PDF'), 'Maquete São João.pdf');
  assert.equal(policy.sanitizeQuoteAttachmentFilename('../../evil\r\nX-Test: value.pdf'), 'evil X-Test value.pdf');
  assert.equal(policy.sanitizeQuoteAttachmentFilename('.pdf'), 'Maquete.pdf');
  const long = policy.sanitizeQuoteAttachmentFilename('a'.repeat(175) + '😀.pdf');
  assert.ok(long.length <= 180);
  assert.doesNotThrow(() => policy.quoteAttachmentDisposition(long));
  const header = policy.quoteAttachmentDisposition('../Maquete São João.pdf');
  assert.match(header, /^attachment; filename="Maquete Sao Joao\.pdf";/);
  assert.match(header, /filename\*=UTF-8''Maquete%20S%C3%A3o%20Jo%C3%A3o\.pdf/);
  assert.doesNotMatch(header, /[\r\n]/);
});

function routes({ denied = false, missing = false, fail = false } = {}) {
  const calls = [];
  const imports = {
    '@/lib/auth/assert-admin': { assertAdminAccess: async path => {
      calls.push('authorize');
      assert.equal(path, '/admin/orcamentos');
      if (denied) throw Error('DENIED');
      return { userId: adminId };
    } },
    '@/lib/admin-quotes/attachment-policy': policy,
    '@/lib/admin-quotes/attachments': {
      normalizeQuoteAttachment: async bytes => { calls.push(['normalize', bytes.byteLength]); if (fail) throw Error('private parser detail'); return normalized; },
      persistQuoteAttachment: async (actor, _normalized, name) => { calls.push(['persist', actor, name]); return attachment; },
      getQuoteAttachment: async asset => { calls.push(['get', asset]); if (fail) throw Error('private SQL detail'); return missing ? null : { bytes: normalized.bytes, name: 'Maquete São João.pdf', size: normalized.byteSize, pageCount: 2 }; },
    },
  };
  return {
    calls,
    POST: load('src/app/api/admin/orcamentos/anexos/route.ts', imports).POST,
    GET: load('src/app/api/admin/orcamentos/anexos/[attachmentId]/route.ts', imports).GET,
  };
}

function uploadRequest(headers = {}) {
  const form = new FormData();
  form.set('file', new File([originalBytes], 'Maquete.pdf', { type: 'application/octet-stream' }));
  form.set('actorId', otherId);
  return new Request(`${shop}/api/admin/orcamentos/anexos`, { method: 'POST', headers: { origin: shop, ...headers }, body: form });
}
const context = () => ({ params: Promise.resolve({ attachmentId: id }) });
const getRequest = () => new Request(`${shop}/api/admin/orcamentos/anexos/${id}`);
function assertPrivate(response) {
  assert.match(response.headers.get('Cache-Control'), /private.*no-store/);
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
}

test('attachment endpoints authenticate before parsing or accessing data and reject cross-origin uploads', async () => {
  for (const operation of [h => h.POST(uploadRequest()), h => h.GET(getRequest(), context())]) {
    const h = routes({ denied: true });
    await assert.rejects(operation(h), /DENIED/);
    assert.deepEqual(h.calls, ['authorize']);
  }
  for (const headers of [{ origin: 'https://attacker.example' }, { origin: '' }, { 'sec-fetch-site': 'cross-site' }]) {
    const h = routes();
    const response = await h.POST(uploadRequest(headers));
    assert.equal(response.status, 403);
    assertPrivate(response);
    assert.deepEqual(h.calls, ['authorize']);
  }
});

test('upload reads bounded multipart bytes, ignores claimed actor and hides infrastructure errors', async () => {
  const h = routes();
  const response = await h.POST(uploadRequest());
  assert.equal(response.status, 200);
  assertPrivate(response);
  assert.deepEqual(h.calls.find(call => call[0] === 'persist'), ['persist', adminId, 'Maquete.pdf']);
  assert.deepEqual((await response.json()).data, attachment);

  const oversized = routes();
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(policy.MAX_QUOTE_ATTACHMENT_BYTES)); controller.enqueue(new Uint8Array(64 * 1024 + 1)); },
    cancel() { cancelled = true; },
  });
  const large = new Request(`${shop}/api/admin/orcamentos/anexos`, {
    method: 'POST', duplex: 'half', body,
    headers: { origin: shop, 'content-type': 'multipart/form-data; boundary=example', 'content-length': '1' },
  });
  const rejected = await oversized.POST(large);
  assert.equal(rejected.status, 413);
  assertPrivate(rejected);
  assert.deepEqual(oversized.calls, ['authorize']);
  assert.equal(cancelled, true);
  const failed = await routes({ fail: true }).POST(uploadRequest());
  assert.equal(failed.status, 500);
  assert.doesNotMatch(await failed.text(), /private|parser detail/);
});

test('downloads are authenticated private PDF attachments with safe filenames and explicit missing errors', async () => {
  const response = await routes().GET(getRequest(), context());
  assert.equal(response.status, 200);
  assertPrivate(response);
  assert.equal(response.headers.get('Content-Type'), 'application/pdf');
  assert.equal(response.headers.get('Content-Length'), String(normalized.byteSize));
  assert.match(response.headers.get('Content-Disposition'), /^attachment; filename="Maquete Sao Joao\.pdf"/);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), normalized.bytes);
  const missing = await routes({ missing: true }).GET(getRequest(), context());
  assert.equal(missing.status, 404);
  assertPrivate(missing);
  assert.match(await missing.text(), /não encontrada/);
  const failed = await routes({ fail: true }).GET(getRequest(), context());
  assert.equal(failed.status, 500);
  assert.doesNotMatch(await failed.text(), /private|SQL/);
});
