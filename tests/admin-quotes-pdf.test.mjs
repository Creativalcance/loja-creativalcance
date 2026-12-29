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
const attachmentPolicy = load('src/lib/admin-quotes/attachment-policy.ts', { zod: { z }, 'pdf-lib': pdfLib, './types': types });
const { QuoteAttachmentError } = attachmentPolicy;
const model = load('src/lib/admin-quotes/model.ts', { zod: { z }, './types': types, './attachment-policy': attachmentPolicy });
const { renderQuotePdf } = load('src/lib/admin-quotes/pdf.ts', {
  'server-only': {}, 'node:fs/promises': fsp, 'node:path': path,
  '@pdf-lib/fontkit': fontkit, 'pdf-lib': pdfLib, './types': types, './attachment-policy': attachmentPolicy,
});

// Small, self-contained JPEG fixtures: two coloured panels in opposite aspect
// ratios make cropping/stretching visible in the optional rendered fixtures.
const landscapeJpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAYADADASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAAAAgE/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/EABUBAQEAAAAAAAAAAAAAAAAAAAYH/8QAGBEBAAMBAAAAAAAAAAAAAAAAAAZDgsL/2gAMAwEAAhEDEQA/ANoCTLAJ6UKnoyiN2egqYU65ADILUKAja0iegMojdnoKmFOuQAyC3//Z', 'base64');
const portraitJpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAwABgDASIAAhEBAxEB/8QAFwABAQEBAAAAAAAAAAAAAAAABwAIBP/EABgQAQADAQAAAAAAAAAAAAAAAAAHRYPC/8QAFAEBAAAAAAAAAAAAAAAAAAAAB//EABoRAAEFAQAAAAAAAAAAAAAAAAABAwY1gbL/2gAMAwEAAhEDEQA/AO0ey3Va8EIey3Va8D+P2De8qI0irnM6QPEkSwwNCj2W6rXghD2W6rXgaR+wb3lRPkVc5nSB4kiWGBoUey3Va8EIey3Va8DSP2De8qJ8irnM6QPEkSwwP//Z', 'base64');
const landscapeId = '10000000-0000-4000-8000-000000000001';
const portraitId = '10000000-0000-4000-8000-000000000002';
const attachmentIdA = '20000000-0000-4000-8000-000000000001';
const attachmentIdB = '20000000-0000-4000-8000-000000000002';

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
    title: 'Vestuário personalizado', reference: 'Cliente de ensaio',
    customerId: null, sourceRequestId: null,
    customer: {
      name: 'João Silva', company: 'Cliente de ensaio', email: 'cliente@example.com',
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

function pageContents(document, page) {
  const contents = page.node.Contents();
  if (!contents) return [];
  return (contents instanceof pdfLib.PDFArray ? contents.asArray() : [contents]).map(stream => decodeStream(document, stream));
}

async function attachmentFixture(id, name, labels) {
  const pdf = await pdfLib.PDFDocument.create();
  const font = await pdf.embedFont(pdfLib.StandardFonts.Helvetica);
  const picture = await pdf.embedJpg(new Uint8Array(landscapeJpeg));
  for (const [index, label] of labels.entries()) {
    const [width, height] = index % 2 ? [480, 320] : [320, 480];
    const page = pdf.addPage([width, height]);
    page.setCropBox(5, 7, width - 10, height - 14);
    if (index % 2) page.setRotation(pdfLib.degrees(90));
    page.drawRectangle({ x: 20, y: 30, width: width - 40, height: height - 60, borderWidth: 2, borderColor: pdfLib.rgb(1, 0.4, 0) });
    page.drawText(label, { x: 30, y: 80, font, size: 12 });
    page.drawImage(picture, { x: 30, y: 120, width: 80, height: 40 });
  }
  const bytes = await pdf.save({ addDefaultPage: false });
  return {
    snapshot: { id, name, size: bytes.byteLength, pageCount: labels.length },
    bytes, document: await pdfLib.PDFDocument.load(bytes),
  };
}

/** Inspect actual image placements in the exported PDF, including the graphics
 * transforms. This verifies visible size, aspect ratio and page boundaries. */
function jpegPlacements(document, page) {
  if (!page.node.Resources().get(pdfLib.PDFName.of('XObject'))) return [];
  const objects = page.node.Resources().lookup(pdfLib.PDFName.of('XObject'), pdfLib.PDFDict);
  const contents = page.node.Contents();
  const streams = contents instanceof pdfLib.PDFArray ? contents.asArray() : [contents];
  const multiply = (a, b) => [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
  ];
  let matrix = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const result = [];
  for (const stream of streams) {
    for (const command of decodeStream(document, stream).split('\n').map(line => line.trim())) {
      if (command === 'q') { stack.push([...matrix]); continue; }
      if (command === 'Q') { matrix = stack.pop(); continue; }
      if (command.endsWith(' cm')) {
        matrix = multiply(matrix, command.split(/\s+/).slice(0, 6).map(Number));
        continue;
      }
      const draw = /^\/(\S+) Do$/.exec(command);
      if (!draw) continue;
      const reference = objects.get(pdfLib.PDFName.of(draw[1]));
      const image = document.context.lookup(reference);
      if (!(image instanceof pdfLib.PDFRawStream) || image.dict.get(pdfLib.PDFName.of('Filter'))?.toString() !== '/DCTDecode') continue;
      const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [
        matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5],
      ]);
      const xs = corners.map(point => point[0]), ys = corners.map(point => point[1]);
      result.push({
        reference: reference.toString(), bytes: image.getContents(),
        pixelWidth: image.dict.lookup(pdfLib.PDFName.of('Width'), pdfLib.PDFNumber).asNumber(),
        pixelHeight: image.dict.lookup(pdfLib.PDFName.of('Height'), pdfLib.PDFNumber).asNumber(),
        x: Math.min(...xs), y: Math.min(...ys),
        width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys),
      });
    }
  }
  return result;
}

/** Read the generated font Unicode maps, rather than looking for plain text in
 * compressed PDF bytes. This also verifies accented characters survive export. */
function pageText(document, page) {
  if (!page.node.Resources().get(pdfLib.PDFName.of('Font'))) return '';
  const fonts = page.node.Resources().lookup(pdfLib.PDFName.of('Font'), pdfLib.PDFDict);
  const maps = new Map();
  for (const [name, reference] of fonts.entries()) {
    const font = document.context.lookup(reference, pdfLib.PDFDict);
    if (!font.get(pdfLib.PDFName.of('ToUnicode'))) {
      // The synthetic attachment fixtures use an ASCII subset of Helvetica.
      maps.set(name.toString(), null);
      continue;
    }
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
      extracted.push(map === null ? Buffer.from(token[2], 'hex').toString('latin1')
        : (token[2].match(/.{1,4}/g) ?? []).map(code => map?.get(code.toUpperCase()) ?? '').join(''));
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
    'ORC-2026-000123', 'Revisão 3', '11/12/2026', '31/12/2026', 'Cliente de ensaio',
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

test('product thumbnails preserve the supplied JPEGs and proportions, with a caption only for mockups', async () => {
  const record = quote({
    items: [
      item(1, { name: 'Caneta azul', description: 'Corpo azul e escrita azul.', personalization: 'Marca no corpo.', image: { id: landscapeId, alt: 'Caneta azul', kind: 'product' } }),
      item(2, { name: 'Espelho branco', description: 'Tampa exterior branca.', personalization: '', image: { id: portraitId, alt: 'Simulação na tampa', kind: 'mockup' } }),
    ],
    paymentTerms: '', deliveryTerms: '',
  });
  // A Buffer slice can share unrelated bytes before/after the actual JPEG.
  const padded = Buffer.concat([Buffer.from('prefix'), landscapeJpeg, Buffer.from('suffix')]);
  const bytes = new Map([
    [landscapeId, padded.subarray(6, 6 + landscapeJpeg.length)],
    [portraitId, portraitJpeg],
    ['unreferenced-image', landscapeJpeg],
  ]);
  const { document, texts } = await inspect(await renderQuotePdf(record, bytes), 'quote-with-thumbnails.pdf');
  assert.equal(document.getPageCount(), 1);
  const pictures = document.getPages().flatMap(page => jpegPlacements(document, page));
  assert.equal(pictures.length, 2);
  assert.deepEqual(pictures.map(picture => [picture.pixelWidth, picture.pixelHeight]), [[48, 24], [24, 48]]);
  for (const [index, picture] of pictures.entries()) {
    assert.deepEqual(Buffer.from(picture.bytes), index ? portraitJpeg : landscapeJpeg);
    assert.ok(Math.abs(picture.width / picture.height - picture.pixelWidth / picture.pixelHeight) < 1e-8);
    assert.ok(Math.max(picture.width, picture.height) >= 56.69 && Math.max(picture.width, picture.height) <= 70.87, 'Thumbnail should be 20–25 mm');
    assert.ok(picture.x >= 36 && picture.x + picture.width <= 251, 'Thumbnail must stay in the article column');
  }
  const text = texts.join('\n');
  assert.equal(text.match(/Simulação de personalização/g)?.length, 1);
  for (const expected of ['Caneta azul', 'Espelho branco', 'Corpo azul e escrita azul.', 'Personalização: Marca no corpo.', 'Tampa exterior branca.']) assert.ok(text.includes(expected));
  assert.ok(text.includes(model.formatQuoteMoney(record.totals.grossCents).replace(/\u00a0|\u202f/g, ' ')));
  assert.doesNotMatch(text, /CONFIDENCIAL|margem interna/);
});

test('unavailable or invalid thumbnails retain the text-only export, including old revisions without image fields', async () => {
  const legacy = quote();
  const withImages = quote({ items: [
    item(1, { image: { id: landscapeId, alt: 'Imagem inválida', kind: 'product' } }),
    item(2, { quantity: 10, unitPrice: 29.962, image: { id: portraitId, alt: 'Imagem indisponível', kind: 'mockup' } }),
  ] });
  const baseline = await inspect(await renderQuotePdf(legacy), 'quote-legacy-without-images.pdf');
  for (const bytes of [undefined, new Map([[landscapeId, Buffer.from('not a jpeg')], ['unreferenced-image', landscapeJpeg]])]) {
    const { document, texts } = await inspect(await renderQuotePdf(withImages, bytes), 'quote-unavailable-images.pdf');
    assert.equal(document.getPageCount(), baseline.document.getPageCount());
    assert.deepEqual(texts, baseline.texts);
    assert.equal(document.getPages().flatMap(page => jpegPlacements(document, page)).length, 0);
    assert.doesNotMatch(texts.join('\n'), /Simulação de personalização/);
  }
});

test('thumbnails paginate with their article, reuse shared bytes and leave long descriptions and footer readable', async () => {
  const items = Array.from({ length: 9 }, (_, index) => item(index + 1, {
    name: `Artigo com fotografia ${index + 1}`,
    reference: index === 0 ? 'REFERENCIASEMESPACOS'.repeat(5) : `FOTO-${index + 1}`,
    description: index === 0 ? 'Descrição extensa: ' + 'abcdefghij'.repeat(250) + ' FIM-DESCRICAO-COM-FOTO' : 'Composição, dimensões e acabamento confirmados.',
    personalization: index === 0 ? 'Aplicação do logótipo a uma cor. '.repeat(45) + 'FIM-PERSONALIZACAO-COM-FOTO' : 'Logótipo no artigo.',
    image: { id: index === 0 ? portraitId : landscapeId, alt: `Fotografia ${index + 1}`, kind: index === 0 ? 'mockup' : 'product' },
  }));
  const record = quote({ items });
  const { document, texts } = await inspect(await renderQuotePdf(record, new Map([[landscapeId, landscapeJpeg], [portraitId, portraitJpeg]])), 'quote-thumbnails-many-pages.pdf');
  assert.ok(document.getPageCount() >= 3 && document.getPageCount() <= 8);
  const pictures = document.getPages().flatMap(page => jpegPlacements(document, page));
  assert.equal(pictures.length, items.length, 'Each item has one photo, even when its description continues');
  assert.equal(new Set(pictures.map(picture => picture.reference)).size, 2, 'Shared images must not bloat the PDF');
  for (const picture of pictures) {
    assert.ok(picture.y >= 841.89 - 756 - 0.01, 'Photo overlaps the footer');
    assert.ok(picture.y + picture.height <= 841.89 - 104 + 0.01, 'Photo overlaps the page header');
    assert.ok(picture.x >= 36 && picture.x + picture.width <= 251);
  }
  const text = texts.join('\n').replace(/\s+/g, ' ');
  for (let index = 1; index <= items.length; index++) assert.ok(text.includes(`Artigo com fotografia ${index}`));
  for (const expected of ['FIM-DESCRICAO-COM-FOTO', 'FIM-PERSONALIZACAO-COM-FOTO', 'TOTAL C/IVA', 'Pagamento por transferência bancária.']) assert.ok(text.includes(expected));
  assert.equal(text.match(/Simulação de personalização/g)?.length, 1);
  for (let index = 0; index < texts.length; index++) {
    const page = texts[index];
    if (page.includes('ARTIGO / PERSONALIZAÇÃO')) assert.match(page.replace(/\s+/g, ' '), /Artigo com fotografia|Artigo \(continuação\)/, 'A table header should not be stranded on its own');
    assert.ok(page.includes(`${index + 1} / ${texts.length}`));
    assert.ok(page.replace(/\s+/g, ' ').includes(types.QUOTE_OWNERSHIP_NOTE));
  }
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

test('complete PDF attachments follow the quotation in snapshot order without redrawing pages, and coexist with thumbnails', async () => {
  const a = await attachmentFixture(attachmentIdA, 'Maquete Polar.pdf', ['POLAR-FRENTE', 'POLAR-COSTAS']);
  const b = await attachmentFixture(attachmentIdB, 'Maquete Softshell.pdf', ['SOFTSHELL-FRENTE']);
  const record = quote({
    items: [item(1, { image: { id: landscapeId, alt: 'Simulação no casaco', kind: 'mockup' } })],
    attachments: [a.snapshot, b.snapshot], validUntil: '',
  });
  const { document, texts } = await inspect(await renderQuotePdf(record, new Map([[landscapeId, landscapeJpeg]]),
    new Map([[attachmentIdB, b.bytes], ['unreferenced', Buffer.from('not a PDF')], [attachmentIdA, a.bytes]])), 'quote-with-complete-attachments.pdf');
  assert.equal(document.getPageCount(), 4);
  assert.equal(jpegPlacements(document, document.getPage(0)).length, 1);
  assert.ok(texts[0].includes('Simulação de personalização'));
  assert.ok(texts[0].includes('ANEXOS INCLUÍDOS NO FINAL'));
  assert.ok(texts[0].includes('Maquete Polar.pdf'));
  assert.ok(texts[0].includes('Maquete Softshell.pdf'));
  assert.ok(texts[0].includes('Validade por confirmar'));
  assert.doesNotMatch(texts[0], /Válido até|31\/12\/2026/);
  assert.ok(texts[0].includes('1 / 1'), 'The quotation keeps its own pagination, without marking up attachment pages');
  const originals = [[a.document, a.document.getPage(0)], [a.document, a.document.getPage(1)], [b.document, b.document.getPage(0)]];
  for (const [index, [source, original]] of originals.entries()) {
    const copied = document.getPage(index + 1);
    assert.deepEqual(pageContents(document, copied), pageContents(source, original), 'Text, vector drawing and image commands must stay original');
    assert.deepEqual(copied.getMediaBox(), original.getMediaBox());
    assert.deepEqual(copied.getCropBox(), original.getCropBox());
    assert.deepEqual(copied.getRotation(), original.getRotation());
    assert.deepEqual(jpegPlacements(document, copied).map(image => Buffer.from(image.bytes)), jpegPlacements(source, original).map(image => Buffer.from(image.bytes)));
    assert.equal(texts[index + 1], pageText(source, original));
    assert.doesNotMatch(texts[index + 1], /ORÇAMENTO|CriativAlcance/);
  }
  assert.deepEqual(texts.slice(1), ['POLAR-FRENTE', 'POLAR-COSTAS', 'SOFTSHELL-FRENTE']);
});

test('historical revisions include only their saved attachments even when the asset map contains newer files', async () => {
  const old = await attachmentFixture(attachmentIdA, 'Maquete anterior.pdf', ['MAQUETE-ANTERIOR']);
  const current = await attachmentFixture(attachmentIdB, 'Maquete atual.pdf', ['MAQUETE-ATUAL']);
  const assets = new Map([[attachmentIdB, current.bytes], [attachmentIdA, old.bytes]]);
  for (const [revision, source] of [[1, old], [2, current]]) {
    const record = quote({ items: [item(1)], attachments: [source.snapshot] });
    record.revision = revision;
    const { document, texts } = await inspect(await renderQuotePdf(record, undefined, assets), `quote-attachment-revision-${revision}.pdf`);
    assert.equal(document.getPageCount(), 2);
    assert.ok(texts[0].includes(`Revisão ${revision}`));
    assert.equal(texts[1], revision === 1 ? 'MAQUETE-ANTERIOR' : 'MAQUETE-ATUAL');
  }
});

test('an absent, unreadable or inconsistent attachment fails explicitly instead of exporting an incomplete PDF', async () => {
  const source = await attachmentFixture(attachmentIdA, 'Maquete obrigatória.pdf', ['MAQUETE']);
  const record = quote({ attachments: [source.snapshot] });
  for (const assets of [undefined, new Map(), new Map([[attachmentIdA, new Uint8Array()]])]) {
    await assert.rejects(renderQuotePdf(record, undefined, assets), error => error instanceof QuoteAttachmentError && error.status === 404 && /Maquete obrigatória\.pdf|documento incompleto/.test(error.message));
  }
  const malformed = new Uint8Array(source.bytes.byteLength).fill(32);
  await assert.rejects(renderQuotePdf(record, undefined, new Map([[attachmentIdA, malformed]])), error => error instanceof QuoteAttachmentError && error.status === 422);
  for (const metadata of [{ ...source.snapshot, size: source.snapshot.size + 1 }, { ...source.snapshot, pageCount: 2 }]) {
    const wrongSnapshot = quote({ attachments: [metadata] });
    await assert.rejects(renderQuotePdf(wrongSnapshot, undefined, new Map([[attachmentIdA, source.bytes]])), error => error instanceof QuoteAttachmentError && error.status === 422);
  }
  const empty = await attachmentFixture(attachmentIdA, 'Maquete vazia.pdf', []);
  await assert.rejects(renderQuotePdf(quote({ attachments: [empty.snapshot] }), undefined, new Map([[attachmentIdA, empty.bytes]])), error => error instanceof QuoteAttachmentError && error.status === 422);
});

test('an absent validity is stated honestly, and legacy quotes ignore unrelated attachment bytes', async () => {
  const record = quote({ validUntil: '' });
  const { document, texts } = await inspect(await renderQuotePdf(record, undefined, new Map([[attachmentIdA, Buffer.from('not referenced')]])), 'quote-validity-unconfirmed.pdf');
  assert.equal(document.getPageCount(), 1);
  const text = texts.join('\n');
  assert.ok(text.includes('Validade por confirmar'));
  assert.doesNotMatch(text, /Válido até|31\/12\/2026|ANEXOS INCLUÍDOS/);
});

function routeHarness({ denied = false, missing = false, legacy = false, attachmentFailure = null, renderFailure = null, pdfSize = null } = {}) {
  const calls = [];
  const record = quote({ attachments: legacy ? undefined : [{ id: attachmentIdB, name: 'Atual.pdf', size: 3, pageCount: 1 }] });
  const oldDocument = { ...record.document, attachments: legacy ? undefined : [{ id: attachmentIdA, name: 'Anterior.pdf', size: 3, pageCount: 1 }] };
  let selected = record;
  record.document.items[0].image = { id: landscapeId, alt: 'Imagem guardada', kind: 'product' };
  const images = new Map([[landscapeId, landscapeJpeg]]);
  const attachments = new Map([[attachmentIdA, Buffer.from('old')], [attachmentIdB, Buffer.from('new')]]);
  const route = load('src/app/api/admin/orcamentos/[id]/pdf/route.ts', {
    '@/lib/admin-quotes/data': { getQuote: async (id, revision) => {
      calls.push({ kind: 'guarded-read', id, revision });
      if (denied) throw new Error('FORBIDDEN');
      selected = { ...record, document: revision === 2 ? oldDocument : record.document, revision: revision ?? record.revision };
      return missing ? null : selected;
    } },
    '@/lib/admin-quotes/images': { loadQuoteImages: async items => {
      assert.equal(items, selected.document.items);
      calls.push({ kind: 'images' });
      return images;
    } },
    '@/lib/admin-quotes/attachments': { loadQuoteAttachments: async references => {
      assert.equal(references, selected.document.attachments);
      calls.push({ kind: 'attachments', ids: references?.map(attachment => attachment.id) ?? [] });
      if (attachmentFailure) throw attachmentFailure;
      return attachments;
    } },
    '@/lib/admin-quotes/attachment-policy': attachmentPolicy,
    '@/lib/admin-quotes/pdf': { renderQuotePdf: async (saved, suppliedImages, suppliedAttachments) => {
      assert.equal(suppliedImages, images);
      assert.equal(suppliedAttachments, attachments);
      assert.equal(saved, selected);
      calls.push({ kind: 'render', revision: saved.revision });
      if (renderFailure) throw renderFailure;
      return pdfSize === null ? Buffer.from('%PDF-1.7 fixture') : Buffer.alloc(pdfSize);
    } },
  });
  return { ...route, calls, context: { params: Promise.resolve({ id: record.id }) } };
}

test('PDF route uses the guarded revision, returns a private attachment and allows explicit inline previews', async () => {
  for (const preview of [false, true]) {
    const h = routeHarness();
    const response = await h.GET(new Request(`https://shop.example/api/admin/orcamentos/id/pdf?revision=2${preview ? '&preview=1' : ''}`), h.context);
    assert.equal(response.status, 200);
    assert.equal(h.calls[0].kind, 'guarded-read'); assert.equal(h.calls[0].revision, 2);
    assert.equal(h.calls[1].kind, 'images');
    assert.equal(h.calls[2].kind, 'attachments'); assert.deepEqual(h.calls[2].ids, [attachmentIdA]);
    assert.equal(h.calls[3].kind, 'render'); assert.equal(h.calls[3].revision, 2);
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

test('PDF route returns explicit private errors for attachment failures and never returns partial PDF bytes', async () => {
  for (const options of [
    { attachmentFailure: new QuoteAttachmentError('Uma maquete anexada já não está disponível.', 404), expectedStatus: 404 },
    { renderFailure: new QuoteAttachmentError('A maquete anexada não pôde ser lida.', 422), expectedStatus: 422 },
    { renderFailure: new Error('PRIVATE parser or infrastructure details'), expectedStatus: 500 },
  ]) {
    const h = routeHarness(options);
    const response = await h.GET(new Request('https://shop.example/api/admin/orcamentos/id/pdf'), h.context);
    assert.equal(response.status, options.expectedStatus);
    assert.match(response.headers.get('Content-Type'), /application\/json/);
    assert.match(response.headers.get('Cache-Control'), /private.*no-store/);
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(response.headers.get('Content-Disposition'), null);
    const body = await response.json();
    assert.match(body.error, /^Não foi possível gerar o PDF/);
    assert.doesNotMatch(body.error, /PRIVATE/);
    if (options.attachmentFailure) {
      assert.match(body.error, /maquete anexada já não está disponível/);
      assert.equal(h.calls.filter(call => call.kind === 'render').length, 0);
    }
  }
});

test('PDF route caps the final response at 4 MiB and still supports legacy documents without attachments', async () => {
  const limit = 4 * 1024 * 1024;
  const accepted = routeHarness({ pdfSize: limit, legacy: true });
  const response = await accepted.GET(new Request('https://shop.example/api/admin/orcamentos/id/pdf'), accepted.context);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'application/pdf');
  assert.deepEqual(accepted.calls.find(call => call.kind === 'attachments').ids, []);
  const oversized = routeHarness({ pdfSize: limit + 1 });
  const rejected = await oversized.GET(new Request('https://shop.example/api/admin/orcamentos/id/pdf'), oversized.context);
  assert.equal(rejected.status, 413);
  assert.match(rejected.headers.get('Cache-Control'), /private.*no-store/);
  assert.equal(rejected.headers.get('Content-Disposition'), null);
  const body = await rejected.json();
  assert.match(body.error, /^Não foi possível gerar o PDF/);
  assert.match(body.error, /4 MiB/);
});
