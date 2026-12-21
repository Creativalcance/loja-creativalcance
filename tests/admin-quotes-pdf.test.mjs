import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import * as pdfLib from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { z } from 'zod';

function load(file, imports = {}) {
  const exports = {};
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  // pdf-lib validates Array instances. Run these trusted local modules in the
  // same realm as the actual PDF dependency while still supplying strict mocks.
  vm.runInThisContext(`(function(exports, require) { ${compiled}\n})`, { filename: file })(exports, name => {
    assert.ok(name in imports, `Unexpected import ${name}`);
    return imports[name];
  });
  return exports;
}

const types = load('src/lib/admin-quotes/types.ts');
const model = load('src/lib/admin-quotes/model.ts', { zod: { z }, './types': types });
const { renderQuotePdf } = load('src/lib/admin-quotes/pdf.ts', {
  'server-only': {}, 'node:fs/promises': fsp, 'node:path': path,
  '@pdf-lib/fontkit': fontkit, 'pdf-lib': pdfLib, './types': types,
});

function item(index, overrides = {}) {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    productId: null, variantId: null, reference: `360-${index}`,
    name: index % 2 ? 'Casaco softshell unissexo' : 'Casaco polar para homem',
    description: 'Cor preta. Tamanhos e quantidades de acordo com a proposta.',
    personalization: 'Logótipo no peito e nas costas, sujeito a aprovação da maquete.',
    quantity: 7, unit: 'un.', unitPrice: 39.19, priceIncludesVat: false,
    vatRate: 23, vatExemptionReason: '', discountPercent: 0,
    ...overrides,
  };
}

function quote(overrides = {}) {
  const document = {
    title: 'Vestuário personalizado', reference: 'Oficina do Xixo',
    customerId: null, sourceRequestId: null,
    customer: {
      name: 'João Silva', company: 'Oficina do Xixo', email: 'cliente@example.com',
      phone: '+351 210 000 000', taxId: '500000000', address: 'Rua da Oficina, 12',
      postalCode: '3000-000', city: 'Coimbra', country: 'Portugal',
    },
    issueDate: '2026-12-11', validUntil: '2026-12-31', currency: 'EUR', status: 'draft',
    items: [item(1), item(2, { quantity: 10, unitPrice: 29.962 })],
    discountPercent: 0, shippingNet: 0, shippingVatRate: 23, shippingVatExemptionReason: '',
    paymentTerms: 'Pagamento por transferência bancária.', deliveryTerms: 'Entrega após aprovação da maquete.',
    personalizationTerms: '', publicNotes: '', internalNotes: 'CONFIDENCIAL: margem interna de 38%.',
    ...overrides,
  };
  return {
    id: '00000000-0000-4000-8000-000000000001', number: 'ORC-2026-000123', revision: 3,
    document, totals: model.calculateQuote(document), archived: false,
    createdAt: '2026-12-11T12:00:00Z', updatedAt: '2026-12-11T12:00:00Z',
  };
}

function decodeStream(document, value) {
  const object = document.context.lookup(value);
  return Buffer.from(pdfLib.decodePDFRawStream(object).decode()).toString('utf8');
}

/** Read the generated font Unicode maps, rather than looking for plain text in
 * compressed PDF bytes. This also verifies accented characters survive export. */
function pageText(document, page) {
  const fonts = page.node.Resources().lookup(pdfLib.PDFName.of('Font'), pdfLib.PDFDict);
  const maps = new Map();
  for (const [name, reference] of fonts.entries()) {
    const font = document.context.lookup(reference, pdfLib.PDFDict);
    const cmap = decodeStream(document, font.get(pdfLib.PDFName.of('ToUnicode')));
    const map = new Map();
    for (const section of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
      for (const match of section[1].matchAll(/<([\da-f]+)>\s+<([\da-f]+)>/gi)) {
        const bytes = Buffer.from(match[2], 'hex');
        map.set(match[1].toUpperCase(), bytes.swap16().toString('utf16le'));
      }
    }
    maps.set(name.toString(), map);
  }
  const contents = page.node.Contents();
  const streams = contents instanceof pdfLib.PDFArray ? contents.asArray() : [contents];
  let fontName = '';
  const extracted = [];
  for (const stream of streams) {
    const commands = decodeStream(document, stream);
    for (const token of commands.matchAll(/(\/[\w.-]+)\s+[\d.]+\s+Tf|<([\da-f]+)>\s+Tj/gi)) {
      if (token[1]) { fontName = token[1]; continue; }
      const map = maps.get(fontName);
      extracted.push((token[2].match(/.{1,4}/g) ?? []).map(code => map?.get(code.toUpperCase()) ?? '').join(''));
    }
  }
  return extracted.join('\n');
}

async function inspect(bytes, fixtureName) {
  const document = await pdfLib.PDFDocument.load(bytes);
  if (process.env.QUOTE_PDF_FIXTURES_DIR) {
    await fsp.mkdir(process.env.QUOTE_PDF_FIXTURES_DIR, { recursive: true });
    await fsp.writeFile(path.join(process.env.QUOTE_PDF_FIXTURES_DIR, fixtureName), bytes);
  }
  return { document, texts: document.getPages().map(page => pageText(document, page)) };
}

test('one-page quote includes customer details, both price bases, snapshot totals and ownership, never private notes', async () => {
  const record = quote();
  // An old revision must preserve its saved financial values even if a future
  // implementation of the calculator changes, or the document input differs.
  record.document.items[0].unitPrice = 999.876543;
  record.totals.lines[0].unitNet = 39.190123;
  const { document, texts } = await inspect(await renderQuotePdf(record), 'quote-one-page.pdf');
  assert.equal(document.getPageCount(), 1);
  const text = texts.join('\n');
  for (const expected of [
    'ORC-2026-000123', 'Revisão 3', '11/12/2026', '31/12/2026', 'Oficina do Xixo',
    'João Silva', 'cliente@example.com', '+351 210 000 000', '500000000',
    'Rua da Oficina, 12', '3000-000 Coimbra', 'Portugal', '39,190123 €',
    '48,2037 €', '573,95 €', '132,01 €', '705,96 €', 'TOTAL S/IVA', 'TOTAL C/IVA', 'Portes s/IVA',
    'Pagamento por transferência bancária.', 'Entrega após aprovação da maquete.',
    '1 / 1',
  ]) assert.ok(text.includes(expected), `PDF omits ${expected}`);
  assert.ok(text.replace(/\s+/g, ' ').includes(types.QUOTE_OWNERSHIP_NOTE));
  assert.doesNotMatch(text, /CONFIDENCIAL|margem interna|999,876543/);
  assert.equal(document.getAuthor(), '360 Merchandising | CriativAlcance, Unip. Lda.');
});

test('multipage quote wraps oversized references and descriptions, repeats headers and retains every item and note', async () => {
  const items = Array.from({ length: 100 }, (_, index) => item(index + 1, {
    name: `Artigo ${String(index + 1).padStart(2, '0')} · São João e Águeda`,
    description: index === 2
      ? 'Descrição extensa: ' + 'abcdefghij'.repeat(280) + ' FIM-DESCRICAO'
      : 'Descrição técnica com composição, dimensões, acabamento e utilização previstos. '.repeat(3),
    reference: index === 2 ? 'REFERENCIASEMESPACOS'.repeat(5) : `REFERENCIA-${index + 1}`,
    personalization: index === 10 ? 'Bordado em branco e vermelho. '.repeat(60) + 'FIM-PERSONALIZACAO' : 'Aplicação no peito.',
    vatRate: index % 2 ? 13 : 23,
    discountPercent: index % 3 ? 5 : 0,
  }));
  const record = quote({
    items, discountPercent: 10, shippingNet: 12.5,
    customer: {
      name: 'João da Conceição '.repeat(9), company: 'Empresa de têxteis e brindes '.repeat(6),
      email: 'cliente-de-orcamentos-com-nome-comprido@example.com', phone: '+351 210 000 000',
      taxId: '500000000', address: 'Avenida dos Orçamentos e da Impressão '.repeat(15),
      postalCode: '3000-000', city: 'Vila Nova de Coimbra '.repeat(5), country: 'Portugal',
    },
    paymentTerms: 'Pagamento por transferência bancária, mediante confirmação dos dados indicados no documento. '.repeat(15),
    deliveryTerms: 'Prazo de entrega a confirmar após aprovação e pagamento. '.repeat(20),
    publicNotes: 'Condições públicas com acentuação: orçamento, execução, têxtil e impressão. '.repeat(40) + 'FIM-NOTAS-PUBLICAS',
    personalizationTerms: 'A produção avança após a aprovação da maquete.',
  });
  const { document, texts } = await inspect(await renderQuotePdf(record), 'quote-many-pages.pdf');
  assert.ok(document.getPageCount() >= 5);
  const allText = texts.join('\n');
  for (let index = 1; index <= items.length; index++) assert.ok(allText.includes(`Artigo ${String(index).padStart(2, '0')}`));
  for (const expected of ['FIM-DESCRICAO', 'FIM-PERSONALIZACAO', 'FIM-NOTAS-PUBLICAS', 'IVA 13%', 'IVA 23%', 'Descontos nos artigos', 'Desconto global (10%)', 'aplica-se apenas aos artigos']) {
    assert.ok(allText.includes(expected), `PDF omits ${expected}`);
  }
  assert.doesNotMatch(allText, /CONFIDENCIAL|margem interna/);
  for (let index = 0; index < texts.length; index++) {
    const text = texts[index];
    assert.ok(text.includes('ORÇAMENTO'));
    assert.ok(text.includes(`${index + 1} / ${texts.length}`));
    assert.ok(text.replace(/\s+/g, ' ').includes(types.QUOTE_OWNERSHIP_NOTE));
    if (/Artigo \d+|Artigo \(continuação\)/.test(text)) assert.ok(text.includes('ARTIGO / PERSONALIZAÇÃO'));
    const { width, height } = document.getPage(index).getSize();
    assert.equal(width, 595.28); assert.equal(height, 841.89);
  }
});

test('empty draft exports as a one-page commercial document with zero totals', async () => {
  const record = quote({ items: [] });
  const { document, texts } = await inspect(await renderQuotePdf(record), 'quote-empty-draft.pdf');
  assert.equal(document.getPageCount(), 1);
  const text = texts.join('\n');
  assert.ok(text.includes('Rascunho - sem artigos.'));
  assert.ok(text.includes('0,00 €'));
  assert.ok(text.includes('Documento comercial. Não constitui fatura.'));
  assert.doesNotMatch(text, /CONFIDENCIAL|margem interna/);
});

test('VAT exemption reasons and shipping exemption remain on the customer PDF', async () => {
  const record = quote({
    items: [item(1, { vatRate: 0, vatExemptionReason: 'Motivo de isenção confirmado para este artigo.' })],
    shippingNet: 5, shippingVatRate: 0, shippingVatExemptionReason: 'Motivo de isenção confirmado para os portes.',
  });
  const { texts } = await inspect(await renderQuotePdf(record), 'quote-vat-exempt.pdf');
  const text = texts.join('\n').replace(/\s+/g, ' ');
  assert.ok(text.includes(record.document.items[0].vatExemptionReason));
  assert.ok(text.includes(record.document.shippingVatExemptionReason));
  assert.ok(text.includes('IVA 0%'));
});

test('a PDF cannot silently omit an item missing from the saved totals snapshot', async () => {
  const record = quote(); record.totals.lines = [];
  await assert.rejects(renderQuotePdf(record), /resumo financeiro válido/);
});

function routeHarness({ denied = false, missing = false } = {}) {
  const calls = [];
  const record = quote();
  const route = load('src/app/api/admin/orcamentos/[id]/pdf/route.ts', {
    '@/lib/admin-quotes/data': { getQuote: async (id, revision) => {
      calls.push({ kind: 'guarded-read', id, revision });
      if (denied) throw new Error('FORBIDDEN');
      return missing ? null : { ...record, revision: revision ?? record.revision };
    } },
    '@/lib/admin-quotes/pdf': { renderQuotePdf: async saved => { calls.push({ kind: 'render', revision: saved.revision }); return Buffer.from('%PDF-1.7 fixture'); } },
  });
  return { ...route, calls, context: { params: Promise.resolve({ id: record.id }) } };
}

test('PDF route uses the guarded revision, returns a private attachment and allows explicit inline previews', async () => {
  for (const preview of [false, true]) {
    const h = routeHarness();
    const response = await h.GET(new Request(`https://shop.example/api/admin/orcamentos/id/pdf?revision=2${preview ? '&preview=1' : ''}`), h.context);
    assert.equal(response.status, 200);
    assert.equal(h.calls[0].kind, 'guarded-read'); assert.equal(h.calls[0].revision, 2);
    assert.equal(h.calls[1].kind, 'render'); assert.equal(h.calls[1].revision, 2);
    assert.equal(response.headers.get('Content-Type'), 'application/pdf');
    assert.match(response.headers.get('Cache-Control'), /private.*no-store/);
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(response.headers.get('Content-Disposition'), `${preview ? 'inline' : 'attachment'}; filename="Orcamento-ORC-2026-000123-R2.pdf"`);
  }
});

test('PDF route does not render for denied access, missing records or invalid revisions', async () => {
  const denied = routeHarness({ denied: true });
  await assert.rejects(denied.GET(new Request('https://shop.example/api/admin/orcamentos/id/pdf'), denied.context), /FORBIDDEN/);
  assert.equal(denied.calls.filter(call => call.kind === 'render').length, 0);
  const missing = routeHarness({ missing: true });
  assert.equal((await missing.GET(new Request('https://shop.example/api/admin/orcamentos/id/pdf'), missing.context)).status, 404);
  assert.equal(missing.calls.filter(call => call.kind === 'render').length, 0);
  for (const revision of ['', '0', '-1', '1.5', 'Infinity', '9007199254740992']) {
    const h = routeHarness();
    assert.equal((await h.GET(new Request(`https://shop.example/api/admin/orcamentos/id/pdf?revision=${revision}`), h.context)).status, 400);
    assert.equal(h.calls.length, 0);
  }
});
