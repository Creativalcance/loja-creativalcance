import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';

const require = createRequire(import.meta.url);
function load(file, imports) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require: name => imports[name] ?? require(name), crypto: webcrypto });
  return exports;
}
const types = load('src/lib/admin-quotes/types.ts', {});
const model = load('src/lib/admin-quotes/model.ts', { './types': types });
const quoteId = '460c0a73-312e-4be6-b3ac-b819614b41a4';
const sessionAdmin = '563d785c-4d15-4470-9c52-896156b521f9';
function input() {
  const doc = model.createEmptyQuote();
  doc.customer.company = 'Cliente de ensaio';
  doc.items = [{ ...model.createEmptyQuoteItem(), name: 'Artigo', unitPrice: 395 }];
  return doc;
}
function persisted(doc = input(), revision = 2) {
  return { id: quoteId, number: 'ORC-2026-000001', revision, document: doc, totals: model.calculateQuote(doc), archived: false, createdAt: '2026-12-21T12:00:00Z', updatedAt: '2026-12-21T12:00:00Z' };
}
function harness({ authorized = true, rpcError = null, throws = false, original = persisted(), imagesAvailable = true, attachmentsAvailable = true } = {}) {
  const calls = [];
  const actions = load('src/lib/admin-quotes/actions.ts', {
    '@/lib/auth/assert-admin': { assertAdminAccess: async path => {
      assert.equal(path, '/admin/orcamentos');
      if (!authorized) throw new Error('denied');
      return { userId: sessionAdmin };
    } },
    '@/lib/supabase/admin': { createSupabaseAdminClient: () => {
      calls.push({ kind: 'database' });
      return { rpc: async (name, args) => {
        calls.push({ kind: 'rpc', name, args });
        if (throws) throw Error('private database details');
        return { error: rpcError, data: persisted(args.p_document ?? original.document, (args.p_expected_revision ?? 0) + 1) };
      } };
    } },
    '@/lib/commerce/minimum-order-quantity': { getEffectiveMinimumOrderQuantity: () => 1 },
    'next/cache': { revalidatePath: path => calls.push({ kind: 'refresh', path }) },
    './model': model,
    './images': { validateQuoteImages: async () => imagesAvailable },
    './attachments': { validateQuoteAttachments: async () => { if (!attachmentsAvailable) throw new Error('missing attachment'); } },
    './data': { getQuote: async id => { calls.push({ kind: 'read', id }); return original; } },
  });
  return { actions, calls };
}

test('saving and duplicating preserve PDF snapshot references while removal leaves the old revision intact', async () => {
  const doc = input();
  const attachment = { id: '357829cb-2cb2-4c65-90a0-81d02db8eac5', name: 'Maquete.pdf', size: 1024, pageCount: 2 };
  doc.attachments = [attachment];
  doc.validUntil = '';
  const original = persisted(doc);
  const h = harness({ original });
  assert.equal((await h.actions.saveQuoteAction(doc, quoteId, 2)).ok, true);
  assert.equal(h.calls.find(c => c.kind === 'rpc').args.p_document.attachments[0].id, attachment.id);
  const copy = harness({ original });
  assert.equal((await copy.actions.duplicateQuoteAction(quoteId, 2)).ok, true);
  assert.equal(copy.calls.find(c => c.kind === 'rpc').args.p_document.attachments[0].id, attachment.id);
  const removed = harness({ original });
  assert.equal((await removed.actions.saveQuoteAction({ ...doc, attachments: [] }, quoteId, 2)).ok, true);
  assert.equal(original.document.attachments[0].id, attachment.id);
  assert.equal(removed.calls.find(c => c.kind === 'rpc').args.p_totals.grossCents, original.totals.grossCents);
});

test('an unavailable PDF prevents a mutation and never exposes database details', async () => {
  const h = harness({ attachmentsAvailable: false });
  const result = await h.actions.saveQuoteAction(input());
  assert.equal(result.ok, false);
  assert.match(result.error, /anexo/);
  assert.equal(h.calls.some(c => c.kind === 'rpc'), false);
});

test('every mutation and lookup authenticates before reaching the private database', async () => {
  const h = harness({ authorized: false });
  for (const invoke of [
    () => h.actions.saveQuoteAction(input()),
    () => h.actions.duplicateQuoteAction(quoteId, 2),
    () => h.actions.setQuoteArchiveAction(quoteId, 2, true),
    () => h.actions.searchQuoteCatalogAction('caneca', 100),
    () => h.actions.searchQuoteCustomersAction('cliente'),
  ]) await assert.rejects(invoke(), /denied/);
  assert.equal(h.calls.length, 0);
});

test('save computes the price and actor on the server and validates before opening the database', async () => {
  const h = harness();
  const candidate = { ...input(), totals: { grossCents: 1 }, createdBy: 'attacker', number: 'FORGED' };
  const result = await h.actions.saveQuoteAction(candidate);
  assert.equal(result.ok, true);
  const mutation = h.calls.find(call => call.kind === 'rpc');
  assert.equal(mutation.name, 'admin_quote_mutate');
  assert.equal(mutation.args.p_actor, sessionAdmin);
  assert.equal(mutation.args.p_totals.netCents, 39500);
  assert.equal(mutation.args.p_totals.grossCents, 48585);
  assert.equal(mutation.args.p_id, null);
  assert.equal(mutation.args.p_expected_revision, null);
  assert.equal('totals' in mutation.args.p_document, false);
  assert.equal('createdBy' in mutation.args.p_document, false);
  assert.equal('number' in mutation.args.p_document, false);
  assert.ok(h.calls.some(call => call.kind === 'refresh'));

  const invalid = harness();
  const doc = input(); doc.items[0].quantity = -1;
  assert.equal((await invalid.actions.saveQuoteAction(doc)).ok, false);
  assert.equal(invalid.calls.length, 0);
});

test('existing quote saves require a valid expected revision and pass it to the transactional boundary', async () => {
  for (const [id, revision] of [[quoteId, undefined], ['invalid', 2], [quoteId, 0], [quoteId, 2.5], [undefined, 2]]) {
    const h = harness();
    assert.equal((await h.actions.saveQuoteAction(input(), id, revision)).ok, false);
    assert.equal(h.calls.length, 0);
  }
  const h = harness();
  assert.equal((await h.actions.saveQuoteAction(input(), quoteId, 2)).ok, true);
  const args = h.calls.find(call => call.kind === 'rpc').args;
  assert.equal(args.p_id, quoteId);
  assert.equal(args.p_expected_revision, 2);
});

test('a concurrent edit reports a conflict without refresh, false success, or leaked SQL details', async () => {
  const h = harness({ rpcError: { code: '40001', message: 'private table detail' } });
  const result = await h.actions.saveQuoteAction(input(), quoteId, 2);
  assert.equal(result.ok, false);
  assert.match(result.error, /noutra sessão/);
  assert.doesNotMatch(result.error, /private/);
  assert.equal(h.calls.some(call => call.kind === 'refresh'), false);
});

test('saving, duplicating and removing a thumbnail preserve prices and the prior snapshot', async () => {
  const doc = input();
  const image = { id: '659111af-93d6-4f4e-9ef7-0818267b7ef3', alt: 'Fotografia do artigo', kind: 'product' };
  doc.items[0].image = image;
  const saved = harness({ original: persisted(doc) });
  const result = await saved.actions.saveQuoteAction(doc, quoteId, 2);
  assert.equal(result.ok, true);
  assert.equal(result.data.document.items[0].image.id, image.id);
  assert.equal(result.data.totals.grossCents, 48585);

  const duplicated = await saved.actions.duplicateQuoteAction(quoteId, 2);
  assert.equal(duplicated.ok, true);
  assert.equal(duplicated.data.document.items[0].image.id, image.id);
  assert.notEqual(duplicated.data.document.items[0].id, doc.items[0].id);

  const removed = structuredClone(doc); removed.items[0].image = null;
  const withoutImage = await saved.actions.saveQuoteAction(removed, quoteId, 2);
  assert.equal(withoutImage.ok, true);
  assert.equal(withoutImage.data.document.items[0].image, null);
  assert.equal(withoutImage.data.totals.grossCents, 48585);
  assert.equal(doc.items[0].image.id, image.id);
});

test('an unknown thumbnail cannot be persisted in a quote', async () => {
  const h = harness({ imagesAvailable: false });
  const doc = input();
  doc.items[0].image = { id: '659111af-93d6-4f4e-9ef7-0818267b7ef3', alt: 'Artigo', kind: 'product' };
  const result = await h.actions.saveQuoteAction(doc);
  assert.equal(result.ok, false);
  assert.match(result.error, /miniatura/);
  assert.equal(h.calls.some(call => call.kind === 'rpc'), false);
});

test('database exceptions are presented without exposing infrastructure details', async () => {
  const h = harness({ throws: true });
  const result = await h.actions.saveQuoteAction(input());
  assert.equal(result.ok, false);
  assert.match(result.error, /guardar/);
  assert.doesNotMatch(result.error, /private/);
  assert.equal(h.calls.some(call => call.kind === 'refresh'), false);
});

test('a duplicate preserves commercial content but uses fresh dates, draft status and new line identities', async () => {
  const doc = input(); doc.status = 'accepted'; doc.issueDate = '2026-01-01'; doc.validUntil = '2026-01-31';
  const h = harness({ original: persisted(doc) });
  const result = await h.actions.duplicateQuoteAction(quoteId, 2);
  assert.equal(result.ok, true);
  const args = h.calls.find(call => call.kind === 'rpc').args;
  assert.equal(args.p_action, 'duplicate');
  assert.equal(args.p_id, quoteId);
  assert.equal(args.p_expected_revision, 2);
  assert.equal(args.p_document.status, 'draft');
  assert.equal(args.p_document.issueDate, model.quoteToday());
  assert.equal(args.p_document.items[0].unitPrice, 395);
  assert.notEqual(args.p_document.items[0].id, doc.items[0].id);
  assert.equal(args.p_totals.grossCents, 48585);
});

test('duplication cannot silently copy a newer revision than the one the administrator reviewed', async () => {
  const h = harness({ original: persisted(input(), 3) });
  const result = await h.actions.duplicateQuoteAction(quoteId, 2);
  assert.equal(result.ok, false);
  assert.equal(h.calls.some(call => call.kind === 'database'), false);
});

test('archive uses a checked boolean and does not accept replacement document content', async () => {
  const invalid = harness();
  assert.equal((await invalid.actions.setQuoteArchiveAction(quoteId, 2, 'true')).ok, false);
  assert.equal(invalid.calls.length, 0);
  const h = harness();
  assert.equal((await h.actions.setQuoteArchiveAction(quoteId, 2, true)).ok, true);
  const args = h.calls.find(call => call.kind === 'rpc').args;
  assert.equal(args.p_actor, sessionAdmin);
  assert.equal(args.p_action, 'archive');
  assert.equal(args.p_archived, true);
  assert.equal(args.p_document, null);
  assert.equal(args.p_totals, null);
});
