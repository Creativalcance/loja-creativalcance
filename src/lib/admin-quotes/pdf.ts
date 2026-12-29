import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, PDFFont, PDFImage, PDFPage, rgb, type RGB } from "pdf-lib";
import { QuoteAttachmentError } from "./attachment-policy";
import { QUOTE_OWNERSHIP_NOTE, QUOTE_STATUS_LABELS, type QuoteItem, type QuoteLineTotals, type QuoteRecord } from "./types";

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 36;
const WIDTH = PAGE_WIDTH - MARGIN * 2;
const CONTENT_BOTTOM = 756;
const CONTENT_TOP = 104;
const COLORS = {
  navy: rgb(27 / 255, 40 / 255, 55 / 255),
  orange: rgb(1, 105 / 255, 0),
  grey: rgb(100 / 255, 113 / 255, 125 / 255),
  line: rgb(220 / 255, 226 / 255, 231 / 255),
  card: rgb(244 / 255, 246 / 255, 248 / 255),
  total: rgb(1, 244 / 255, 236 / 255),
  white: rgb(1, 1, 1),
};

type TextLine = { text: string; font: PDFFont; size: number; height: number; color: RGB };
type ItemTextLine = TextLine & { offset: number };
type Assets = { regular: Buffer; bold: Buffer; logo: Buffer };
let assetsPromise: Promise<Assets> | undefined;

function loadAssets(): Promise<Assets> {
  assetsPromise ??= Promise.all([
    readFile(path.join(process.cwd(), "public/fonts/quote-inter-regular.ttf")),
    readFile(path.join(process.cwd(), "public/fonts/quote-inter-bold.ttf")),
    readFile(path.join(process.cwd(), "public/brand/360-merchandising.png")),
  ]).then(([regular, bold, logo]) => ({ regular, bold, logo }));
  return assetsPromise;
}

function clean(value: string): string {
  return value.normalize("NFC").replace(/\r\n?/g, "\n").replace(/\t/g, " ")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

function wrap(value: string, font: PDFFont, size: number, width: number): string[] {
  const result: string[] = [];
  for (const paragraph of clean(value).split("\n")) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (!words.length) { result.push(""); continue; }
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= width) { line = candidate; continue; }
      if (line) { result.push(line); line = ""; }
      // Product references and URLs can have no spaces. Split them by Unicode
      // code point so a single long value never escapes the printable area.
      for (const character of Array.from(word)) {
        if (line && font.widthOfTextAtSize(line + character, size) > width) {
          result.push(line); line = "";
        }
        line += character;
      }
    }
    if (line) result.push(line);
  }
  return result;
}

const decimal = (value: number, maximumFractionDigits = 2) => new Intl.NumberFormat("pt-PT", {
  minimumFractionDigits: 2, maximumFractionDigits,
}).format(value).replace(/\u00a0|\u202f/g, " ");
const amount = (cents: number) => `${decimal(cents / 100)} €`;
const unitAmount = (value: number) => `${decimal(value, 6)} €`;
const percent = (value: number) => `${new Intl.NumberFormat("pt-PT", { maximumFractionDigits: 3 }).format(value)}%`;
const quantity = (value: number) => new Intl.NumberFormat("pt-PT", { maximumFractionDigits: 3 }).format(value);
function date(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : clean(value);
}

class QuoteLayout {
  page!: PDFPage;
  y = CONTENT_TOP;

  constructor(
    readonly pdf: PDFDocument,
    readonly quote: QuoteRecord,
    readonly regular: PDFFont,
    readonly bold: PDFFont,
    readonly logo: PDFImage,
  ) { this.newPage(); }

  text(value: string, x: number, top: number, size = 9, font = this.regular, color = COLORS.navy) {
    if (!value) return;
    this.page.drawText(clean(value), { x, y: PAGE_HEIGHT - top - size, size, font, color });
  }

  right(value: string, right: number, top: number, size = 9, font = this.regular, color = COLORS.navy, maxWidth = WIDTH) {
    const text = clean(value);
    const measured = font.widthOfTextAtSize(text, size);
    const fittedSize = measured > maxWidth ? size * maxWidth / measured : size;
    this.text(text, right - font.widthOfTextAtSize(text, fittedSize), top, fittedSize, font, color);
  }

  rule(top: number, x = MARGIN, width = WIDTH) {
    this.page.drawLine({ start: { x, y: PAGE_HEIGHT - top }, end: { x: x + width, y: PAGE_HEIGHT - top }, thickness: 0.6, color: COLORS.line });
  }

  rect(x: number, top: number, width: number, height: number, color: RGB) {
    this.page.drawRectangle({ x, y: PAGE_HEIGHT - top - height, width, height, color });
  }

  newPage() {
    this.page = this.pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    this.rect(0, 0, PAGE_WIDTH, 5, COLORS.orange);
    this.page.drawImage(this.logo, { x: MARGIN, y: PAGE_HEIGHT - 24 - 49, width: 218, height: 49 });
    this.right("ORÇAMENTO", PAGE_WIDTH - MARGIN, 26, 10.5, this.bold);
    this.right(this.quote.number, PAGE_WIDTH - MARGIN, 43, 10, this.bold, COLORS.navy, 265);
    this.right(`${date(this.quote.document.issueDate)}  |  Revisão ${this.quote.revision}`, PAGE_WIDTH - MARGIN, 62, 8.5, this.regular, COLORS.grey, 270);
    this.right(QUOTE_STATUS_LABELS[this.quote.document.status], PAGE_WIDTH - MARGIN, 75, 7.3, this.bold, COLORS.grey, 270);
    this.rule(87);
    this.y = CONTENT_TOP;
  }

  ensure(height: number, continuation?: string) {
    if (this.y + height <= CONTENT_BOTTOM) return;
    this.newPage();
    if (continuation) this.heading(continuation);
  }

  heading(value: string) {
    this.ensure(27);
    this.text(value, MARGIN, this.y, 8, this.bold, COLORS.orange);
    this.y += 22;
  }

  paragraph(value: string, options: { size?: number; font?: PDFFont; color?: RGB; x?: number; width?: number; leading?: number; continuation?: string } = {}) {
    const { size = 9, font = this.regular, color = COLORS.navy, x = MARGIN, width = WIDTH, leading = size * 1.45, continuation } = options;
    for (const line of wrap(value, font, size, width)) {
      this.ensure(leading, continuation);
      this.text(line, x, this.y, size, font, color);
      this.y += leading;
    }
  }

  intro() {
    const document = this.quote.document;
    this.heading("PROPOSTA COMERCIAL");
    this.paragraph(document.title || "Proposta de fornecimento", { size: 21, font: this.bold, leading: 26 });
    this.y += 7;
    const metadata = [document.reference ? `Referência: ${document.reference}` : "", document.validUntil ? `Válido até ${date(document.validUntil)}` : "Validade por confirmar"].filter(Boolean).join("  ·  ");
    if (metadata) this.paragraph(metadata, { size: 8.5, color: COLORS.grey, leading: 12 });
    this.y += 15;

    const customer = document.customer;
    const leftWidth = WIDTH * 0.55 - 24;
    const rightX = MARGIN + WIDTH * 0.55;
    const rightWidth = WIDTH * 0.45 - 12;
    const left: TextLine[] = [];
    const right: TextLine[] = [];
    const push = (target: TextLine[], value: string, font: PDFFont, size: number, width: number, color = COLORS.navy) => {
      if (!value) return;
      for (const text of wrap(value, font, size, width)) target.push({ text, font, size, color, height: size * 1.4 });
    };
    push(left, customer.company || customer.name, this.bold, 10, leftWidth);
    if (customer.company && customer.name && customer.name !== customer.company) push(left, customer.name, this.regular, 9, leftWidth);
    push(left, customer.address, this.regular, 9, leftWidth);
    push(left, [customer.postalCode, customer.city].filter(Boolean).join(" "), this.regular, 9, leftWidth);
    push(left, customer.country, this.regular, 9, leftWidth);
    push(right, customer.taxId ? `NIF: ${customer.taxId}` : "", this.regular, 9, rightWidth);
    push(right, customer.email, this.regular, 9, rightWidth);
    push(right, customer.phone ? `Telefone: ${customer.phone}` : "", this.regular, 9, rightWidth);

    // Both columns can continue on a fresh page for unusually long addresses.
    while (left.length || right.length) {
      this.ensure(70);
      const available = CONTENT_BOTTOM - this.y - 37;
      const take = (source: TextLine[]) => {
        const chunk: TextLine[] = []; let height = 0;
        while (source.length && height + source[0].height <= available) {
          const next = source.shift()!; chunk.push(next); height += next.height;
        }
        return { chunk, height };
      };
      const a = take(left), b = take(right);
      const height = Math.max(a.height, b.height, 14) + 35;
      this.rect(MARGIN, this.y, WIDTH, height, COLORS.card);
      this.text("CLIENTE", MARGIN + 12, this.y + 10, 7.5, this.bold, COLORS.grey);
      for (const [part, x] of [[a, MARGIN + 12], [b, rightX]] as const) {
        let top = this.y + 24;
        for (const line of part.chunk) { this.text(line.text, x, top, line.size, line.font, line.color); top += line.height; }
      }
      this.y += height + 18;
      if (left.length || right.length) this.newPage();
    }
  }

  tableHeader(firstRowHeight = 46) {
    this.ensure(30 + firstRowHeight);
    this.rect(MARGIN, this.y, WIDTH, 30, COLORS.navy);
    this.text("ARTIGO / PERSONALIZAÇÃO", MARGIN + 9, this.y + 10, 7.3, this.bold, COLORS.white);
    this.right("QTD.", 293, this.y + 10, 7.3, this.bold, COLORS.white);
    this.right("UNIT. S/IVA", 379, this.y + 6, 7.1, this.bold, COLORS.white);
    this.right("C/IVA na 2.ª linha", 379, this.y + 17, 5.8, this.regular, COLORS.white);
    this.right("DESC.", 418, this.y + 10, 7.1, this.bold, COLORS.white);
    this.right("IVA", 454, this.y + 10, 7.1, this.bold, COLORS.white);
    this.right("TOTAL S/IVA", PAGE_WIDTH - MARGIN - 9, this.y + 6, 7.1, this.bold, COLORS.white);
    this.right("C/IVA na 2.ª linha", PAGE_WIDTH - MARGIN - 9, this.y + 17, 5.8, this.regular, COLORS.white);
    this.y += 30;
  }

  item(item: QuoteItem, saved: QuoteLineTotals, index: number, thumbnail?: PDFImage) {
    const header: ItemTextLine[] = [];
    const body: ItemTextLine[] = [];
    const width = 206;
    const thumbnailSize = 60;
    const headerOffset = thumbnail ? thumbnailSize + 10 : 0;
    const append = (target: ItemTextLine[], value: string, size: number, font = this.regular, color = COLORS.navy, gap = 0, offset = 0) => {
      if (!value) return;
      if (gap) target.push({ text: "", font, size, height: gap, color, offset });
      for (const text of wrap(value, font, size, width - offset)) target.push({ text, font, size, color, height: size * 1.35, offset });
    };
    append(header, item.name, 9.2, this.bold, COLORS.navy, 0, headerOffset);
    if (item.reference) append(header, `Ref. ${item.reference}`, 7.4, this.regular, COLORS.grey, 3, headerOffset);
    if (thumbnail && item.image?.kind === "mockup") append(header, "Simulação de personalização", 7, this.regular, COLORS.grey, 4, headerOffset);
    const headerTextHeight = header.reduce((sum, line) => sum + line.height, 0);
    if (thumbnail && headerTextHeight < thumbnailSize) {
      header.push({ text: "", font: this.regular, size: 8, height: thumbnailSize - headerTextHeight, color: COLORS.navy, offset: 0 });
    }
    append(body, item.description, 8, this.regular, COLORS.navy, 4);
    if (item.personalization) append(body, `Personalização: ${item.personalization}`, 8, this.regular, COLORS.navy, 4);
    if (item.vatRate === 0 && item.vatExemptionReason) append(body, `IVA: ${item.vatExemptionReason}`, 7.5, this.regular, COLORS.grey, 4);
    const lines = [...header, ...body];
    let first = true;
    const totalHeight = lines.reduce((sum, line) => sum + line.height, 18);
    const freshPageHeight = CONTENT_BOTTOM - CONTENT_TOP - 30;
    // Keep the thumbnail/name together with the start of the description. Long
    // descriptions still flow across pages; the photo and prices appear once.
    const firstChunkHeight = Math.min(freshPageHeight, Math.max(50,
      header.reduce((sum, line) => sum + line.height, 18)
      + body.slice(0, 3).reduce((sum, line) => sum + line.height, 0)));
    const startHeight = totalHeight <= freshPageHeight ? Math.max(50, totalHeight) : firstChunkHeight;
    if (index === 0) this.tableHeader(startHeight);
    else if (this.y + startHeight > CONTENT_BOTTOM) {
      this.newPage(); this.tableHeader(startHeight);
    }
    while (lines.length) {
      if (this.y + (first ? firstChunkHeight : 52) > CONTENT_BOTTOM) { this.newPage(); this.tableHeader(); }
      const continuedHeight = first ? 0 : 14;
      const available = CONTENT_BOTTOM - this.y - 18 - continuedHeight;
      const chunk: ItemTextLine[] = []; let height = 0;
      while (lines.length && height + lines[0].height <= available) {
        const line = lines.shift()!; chunk.push(line); height += line.height;
      }
      const rowHeight = Math.max(50, height + 18 + continuedHeight);
      if (index % 2 === 0) this.rect(MARGIN, this.y, WIDTH, rowHeight, COLORS.card);
      let top = this.y + 9;
      if (!first) { this.text("Artigo (continuação)", MARGIN + 9, top, 7.5, this.bold, COLORS.grey); top += 14; }
      if (first && thumbnail) {
        const fitted = thumbnail.scaleToFit(thumbnailSize, thumbnailSize);
        this.rect(MARGIN + 9, top, thumbnailSize, thumbnailSize, COLORS.white);
        this.page.drawImage(thumbnail, {
          x: MARGIN + 9 + (thumbnailSize - fitted.width) / 2,
          y: PAGE_HEIGHT - top - (thumbnailSize + fitted.height) / 2,
          width: fitted.width, height: fitted.height,
        });
      }
      for (const line of chunk) { this.text(line.text, MARGIN + 9 + line.offset, top, line.size, line.font, line.color); top += line.height; }
      if (first) {
        this.right(quantity(item.quantity), 293, this.y + 10, 9, this.bold, COLORS.navy, 32);
        this.right(item.unit || "un.", 293, this.y + 24, 7.2, this.regular, COLORS.grey, 32);
        this.right(unitAmount(saved.unitNet), 379, this.y + 10, 8.5, this.bold, COLORS.navy, 76);
        this.right(unitAmount(saved.unitGross), 379, this.y + 25, 7.6, this.regular, COLORS.grey, 76);
        this.right(percent(item.discountPercent), 418, this.y + 10, 8, this.regular, COLORS.navy, 32);
        this.right(percent(item.vatRate), 454, this.y + 10, 8, this.regular, COLORS.navy, 30);
        this.right(amount(saved.netCents), PAGE_WIDTH - MARGIN - 9, this.y + 10, 9, this.bold, COLORS.navy, 87);
        this.right(amount(saved.grossCents), PAGE_WIDTH - MARGIN - 9, this.y + 25, 8, this.regular, COLORS.grey, 87);
      }
      this.y += rowHeight;
      this.rule(this.y);
      first = false;
      if (lines.length) { this.newPage(); this.tableHeader(); }
    }
  }

  financialSummary() {
    const { document, totals } = this.quote;
    this.y += 14;
    if (document.discountPercent > 0) {
      this.paragraph(`O desconto global de ${percent(document.discountPercent)} aplica-se apenas aos artigos e já está incluído nos totais das linhas.`, { size: 7.5, color: COLORS.grey, leading: 11 });
      this.y += 7;
    }
    const rows: { label: string; value: string; bold?: boolean }[] = [
      { label: "Subtotal dos artigos s/IVA", value: amount(totals.subtotalNetCents) },
    ];
    if (totals.lineDiscountCents) rows.push({ label: "Descontos nos artigos", value: `- ${amount(totals.lineDiscountCents)}` });
    if (totals.documentDiscountCents) rows.push({ label: `Desconto global (${percent(document.discountPercent)})`, value: `- ${amount(totals.documentDiscountCents)}` });
    rows.push({ label: `Portes s/IVA (IVA ${percent(document.shippingVatRate)})`, value: amount(totals.shippingNetCents) });
    rows.push({ label: "Total s/IVA", value: amount(totals.netCents), bold: true });
    for (const tax of totals.taxes) rows.push({ label: `IVA ${percent(tax.rate)} · base ${amount(tax.netCents)}`, value: amount(tax.vatCents) });

    const measuredRows = rows.map((row) => {
      const font = row.bold ? this.bold : this.regular;
      const labelLines = wrap(row.label, font, 8, 195);
      return { ...row, font, labelLines, height: Math.max(19, labelLines.length * 11 + 4) };
    });
    const blockHeight = measuredRows.reduce((sum, row) => sum + row.height, 80);
    this.ensure(Math.min(blockHeight, CONTENT_BOTTOM - CONTENT_TOP));
    this.heading("RESUMO FINANCEIRO");
    for (const row of measuredRows) {
      this.ensure(row.height, "RESUMO FINANCEIRO · CONTINUAÇÃO");
      row.labelLines.forEach((line, index) => this.text(line, MARGIN + 200, this.y + index * 11, 8, row.font, row.bold ? COLORS.navy : COLORS.grey));
      this.right(row.value, PAGE_WIDTH - MARGIN - 11, this.y, 8.6, row.font, COLORS.navy, 105);
      this.y += row.height;
    }
    this.ensure(48, "RESUMO FINANCEIRO · CONTINUAÇÃO");
    this.rect(MARGIN + 191, this.y, WIDTH - 191, 42, COLORS.total);
    this.text("TOTAL C/IVA", MARGIN + 202, this.y + 14, 9, this.bold);
    this.right(amount(totals.grossCents), PAGE_WIDTH - MARGIN - 11, this.y + 9, 17, this.bold, COLORS.orange, 174);
    this.y += 58;
    if (document.shippingVatRate === 0 && totals.shippingNetCents > 0 && document.shippingVatExemptionReason) {
      this.paragraph(`IVA dos portes: ${document.shippingVatExemptionReason}`, { size: 7.7, color: COLORS.grey, leading: 11 });
      this.y += 8;
    }
  }

  conditions() {
    const document = this.quote.document;
    const parts = [
      ["Pagamento", document.paymentTerms],
      ["Entrega", document.deliveryTerms],
      ["Personalização", document.personalizationTerms],
      ["Observações", document.publicNotes],
    ].filter(([, value]) => value.trim());
    if (!parts.length) return;
    this.ensure(58);
    this.heading("CONDIÇÕES DA PROPOSTA");
    for (const [label, value] of parts) {
      const firstLinesHeight = Math.min(24, wrap(value, this.regular, 8.5, WIDTH - 88).length * 12);
      this.ensure(firstLinesHeight, "CONDIÇÕES DA PROPOSTA · CONTINUAÇÃO");
      this.text(label.toUpperCase(), MARGIN, this.y, 7.3, this.bold, COLORS.grey);
      this.paragraph(value, { x: MARGIN + 88, width: WIDTH - 88, size: 8.5, leading: 12, continuation: "CONDIÇÕES DA PROPOSTA · CONTINUAÇÃO" });
      this.y += 7;
    }
  }

  attachmentSummary() {
    const attachments = this.quote.document.attachments ?? [];
    if (!attachments.length) return;
    const lines = attachments.flatMap((attachment, index) => wrap(
      `${index + 1}. ${attachment.name} · ${attachment.pageCount} ${attachment.pageCount === 1 ? "página" : "páginas"}`,
      this.regular, 8, WIDTH,
    ));
    // The full documents always follow the quotation. Do not create an almost
    // empty quotation page just to repeat their filenames in an index.
    if (this.y + 8 + 22 + lines.length * 11 <= CONTENT_BOTTOM) {
      this.y += 8;
      this.heading("ANEXOS INCLUÍDOS NO FINAL");
      for (const line of lines) { this.text(line, MARGIN, this.y, 8, this.regular, COLORS.grey); this.y += 11; }
    } else if (this.y + 15 <= CONTENT_BOTTOM) {
      const count = attachments.reduce((sum, attachment) => sum + attachment.pageCount, 0);
      this.y += 4;
      this.text(`Anexos incluídos no final: ${attachments.length} ${attachments.length === 1 ? "documento" : "documentos"}, ${count} ${count === 1 ? "página" : "páginas"}.`, MARGIN, this.y, 8, this.regular, COLORS.grey);
      this.y += 11;
    }
  }

  footers() {
    const pages = this.pdf.getPages();
    const note = wrap(QUOTE_OWNERSHIP_NOTE, this.regular, 7, WIDTH);
    for (let index = 0; index < pages.length; index++) {
      this.page = pages[index];
      this.rule(772);
      for (let line = 0; line < note.length; line++) this.text(note[line], MARGIN, 780 + line * 10, 7, this.regular, COLORS.grey);
      this.text("Documento comercial. Não constitui fatura.", MARGIN, 802, 6.7, this.regular, COLORS.grey);
      this.text("360-merchandising.com", MARGIN, 813, 7.4, this.bold);
      this.text("info@360-merchandising.com", 215, 813, 7.4, this.regular, COLORS.grey);
      this.right(`${index + 1} / ${pages.length}`, PAGE_WIDTH - MARGIN, 813, 7.4, this.regular, COLORS.grey);
    }
  }
}

/** Render the persisted revision and its financial snapshot, using only supplied assets. */
export async function renderQuotePdf(
  quote: QuoteRecord,
  images?: ReadonlyMap<string, Uint8Array>,
  attachments?: ReadonlyMap<string, Uint8Array>,
): Promise<Uint8Array> {
  const savedLines = new Map(quote.totals.lines.map((line) => [line.id, line]));
  if ((!quote.document.items.length && quote.document.status !== "draft") || quote.document.items.some((item) => !savedLines.has(item.id))) {
    throw new Error("O orçamento não tem um resumo financeiro válido para todos os artigos.");
  }
  const pdf = await PDFDocument.create();
  const attachmentPages: PDFPage[] = [];
  for (const attachment of quote.document.attachments ?? []) {
    const bytes = attachments?.get(attachment.id);
    if (!bytes?.byteLength) {
      throw new QuoteAttachmentError(`O anexo «${clean(attachment.name)}» não está disponível. O PDF não foi exportado para evitar um documento incompleto.`, 404);
    }
    try {
      if (bytes.byteLength !== attachment.size) throw new Error("Attachment size does not match the saved revision");
      const source = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
      if (source.getPageCount() < 1 || source.getPageCount() !== attachment.pageCount) throw new Error("Attachment page count does not match the saved revision");
      attachmentPages.push(...await pdf.copyPages(source, source.getPageIndices()));
    } catch {
      throw new QuoteAttachmentError(`O anexo «${clean(attachment.name)}» não pôde ser lido ou não corresponde à versão guardada. O PDF não foi exportado para evitar um documento incompleto.`, 422);
    }
  }
  const assets = await loadAssets();
  pdf.registerFontkit(fontkit);
  const [regular, bold, logo] = await Promise.all([
    // Keep the original glyph IDs: subsetting these Inter builds drops
    // composite glyph outlines in several PDF viewers.
    pdf.embedFont(assets.regular),
    pdf.embedFont(assets.bold),
    pdf.embedPng(assets.logo),
  ]);
  const thumbnails = new Map<string, PDFImage>();
  const imageIds = new Set(quote.document.items.flatMap((item) => item.image ? [item.image.id] : []));
  for (const id of imageIds) {
    const bytes = images?.get(id);
    if (!bytes?.byteLength) continue;
    try {
      // Copy a possible Buffer view so the JPEG parser receives exactly this
      // asset, rather than a larger backing ArrayBuffer with a non-zero offset.
      const image = await pdf.embedJpg(new Uint8Array(bytes));
      if (Number.isFinite(image.width) && image.width > 0 && Number.isFinite(image.height) && image.height > 0) thumbnails.set(id, image);
    } catch {
      // Missing or damaged optional media must not prevent a historical export.
    }
  }
  pdf.setTitle(`Orçamento ${clean(quote.number)} · Revisão ${quote.revision}`);
  pdf.setAuthor("360 Merchandising | CriativAlcance, Unip. Lda.");
  pdf.setSubject(clean(quote.document.title));
  pdf.setCreator("360 Merchandising");
  pdf.setProducer("360 Merchandising");
  pdf.setLanguage("pt-PT");
  const layout = new QuoteLayout(pdf, quote, regular, bold, logo);
  layout.intro();
  if (quote.document.items.length) {
    quote.document.items.forEach((item, index) => layout.item(item, savedLines.get(item.id)!, index, item.image ? thumbnails.get(item.image.id) : undefined));
  } else {
    layout.paragraph("Rascunho - sem artigos.", { size: 9, color: COLORS.grey });
  }
  layout.financialSummary();
  layout.conditions();
  layout.attachmentSummary();
  // Only the quotation receives our header/footer. The copied attachment pages
  // keep their original content, dimensions, orientation and page numbering.
  layout.footers();
  for (const page of attachmentPages) pdf.addPage(page);
  try {
    return await pdf.save();
  } catch (error) {
    if (attachmentPages.length) throw new QuoteAttachmentError("Não foi possível concluir o PDF com todos os anexos. Nenhum documento foi exportado.", 422);
    throw error;
  }
}
