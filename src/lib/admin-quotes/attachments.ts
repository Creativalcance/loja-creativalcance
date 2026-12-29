import "server-only";

import { createHash } from "node:crypto";
import { EncryptedPDFError, PDFArray, PDFDict, PDFDocument, PDFName, PDFObject, PDFStream } from "pdf-lib";
import { z } from "zod";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  MAX_QUOTE_ATTACHMENTS, MAX_QUOTE_ATTACHMENT_BYTES, MAX_QUOTE_ATTACHMENT_PAGES,
  MAX_QUOTE_ATTACHMENT_TOTAL_BYTES, QuoteAttachmentError, sanitizeQuoteAttachmentFilename,
} from "./attachment-policy";
import type { QuoteAttachment } from "./types";

const uuid = z.string().uuid();
const attachmentSchema = z.object({
  id: uuid,
  name: z.string().trim().min(1).max(180).refine(value => !/[\u0000-\u001f\u007f]/.test(value)),
  size: z.number().int().positive().max(MAX_QUOTE_ATTACHMENT_BYTES),
  pageCount: z.number().int().positive().max(MAX_QUOTE_ATTACHMENT_PAGES),
});
const attachmentListSchema = z.array(attachmentSchema).max(MAX_QUOTE_ATTACHMENTS);
const MISSING_ATTACHMENT = "Uma maquete anexada já não está disponível. O PDF não foi exportado para evitar um documento incompleto.";
const INVALID_ATTACHMENT = "Um anexo já não corresponde à versão guardada. Reveja as maquetes antes de continuar.";

export type NormalizedQuoteAttachment = {
  bytes: Uint8Array;
  base64: string;
  contentHash: string;
  byteSize: number;
  pageCount: number;
};

// Rendering-related page entries only. Annotations, actions, transitions, file
// references and metadata are not copied into the normalized document.
const PAGE_ENTRIES = new Set([
  "Type", "Parent", "Resources", "Contents", "MediaBox", "CropBox", "BleedBox",
  "TrimBox", "ArtBox", "Rotate", "UserUnit", "Group",
]);
const ACTIVE_ACTIONS = new Set([
  "JavaScript", "Launch", "GoToR", "GoToE", "URI", "SubmitForm", "ImportData",
  "Rendition", "Movie", "Sound", "Named", "SetOCGState",
]);

/** Reject active actions that were unusually placed inside copied resources. */
function assertStaticPdf(document: PDFDocument) {
  const visited = new Set<PDFObject>();
  const visit = (value: PDFObject) => {
    if (visited.has(value)) return;
    visited.add(value);
    if (value instanceof PDFStream) { visit(value.dict); return; }
    if (value instanceof PDFArray) { value.asArray().forEach(visit); return; }
    if (!(value instanceof PDFDict)) return;
    const action = document.context.lookup(value.get(PDFName.of("S")));
    if (action instanceof PDFName && ACTIVE_ACTIONS.has(action.decodeText())) {
      throw new QuoteAttachmentError("O PDF contém conteúdo interativo. Exporte uma cópia estática da maquete antes de a anexar.", 422);
    }
    for (const [key, child] of value.entries()) {
      if (["JS", "AA", "OpenAction", "AcroForm", "XFA"].includes(key.decodeText())) {
        throw new QuoteAttachmentError("O PDF contém conteúdo interativo. Exporte uma cópia estática da maquete antes de a anexar.", 422);
      }
      visit(child);
    }
  };
  for (const [, object] of document.context.enumerateIndirectObjects()) visit(object);
}

export async function normalizeQuoteAttachment(bytes: Uint8Array): Promise<NormalizedQuoteAttachment> {
  if (!bytes.byteLength || bytes.byteLength > MAX_QUOTE_ATTACHMENT_BYTES) {
    throw new QuoteAttachmentError("Escolha um PDF não vazio, até 2 MB.", 413);
  }
  try {
    const source = await PDFDocument.load(bytes, { ignoreEncryption: false, throwOnInvalidObject: true, updateMetadata: false });
    if (source.isEncrypted) throw new QuoteAttachmentError("O PDF está protegido. Envie uma cópia sem proteção.", 422);
    if (source.catalog.has(PDFName.of("AcroForm"))) {
      throw new QuoteAttachmentError("O PDF contém formulários. Exporte uma cópia estática da maquete antes de a anexar.", 422);
    }
    const pageCount = source.getPageCount();
    if (pageCount < 1 || pageCount > MAX_QUOTE_ATTACHMENT_PAGES) {
      throw new QuoteAttachmentError("Cada maquete PDF deve ter entre 1 e 12 páginas.", 422);
    }
    // Remove interactive entries before copying, so their referenced objects are
    // not retained as unused JavaScript, files or annotations in the new PDF.
    for (const page of source.getPages()) {
      for (const key of page.node.keys()) if (!PAGE_ENTRIES.has(key.decodeText())) page.node.delete(key);
    }
    const normalized = await PDFDocument.create({ updateMetadata: false });
    for (const page of await normalized.copyPages(source, source.getPageIndices())) normalized.addPage(page);
    assertStaticPdf(normalized);
    const output = await normalized.save({ addDefaultPage: false, updateFieldAppearances: false, useObjectStreams: true });
    if (output.byteLength > MAX_QUOTE_ATTACHMENT_BYTES) {
      throw new QuoteAttachmentError("O PDF preparado excede 2 MB. Reduza o tamanho do ficheiro antes de o anexar.", 413);
    }
    return {
      bytes: output, base64: Buffer.from(output).toString("base64"),
      contentHash: createHash("sha256").update(output).digest("hex"), byteSize: output.byteLength, pageCount,
    };
  } catch (error) {
    if (error instanceof QuoteAttachmentError) throw error;
    // pdf-lib's ES5 Error subclass does not always retain its prototype, so its
    // exact library-owned message is also needed to classify this refusal.
    if (error instanceof EncryptedPDFError || (error instanceof Error && error.message === new EncryptedPDFError().message)) {
      throw new QuoteAttachmentError("O PDF está protegido. Envie uma cópia sem proteção.", 422);
    }
    throw new QuoteAttachmentError("Não foi possível ler este PDF. Exporte uma nova cópia estática da maquete e tente novamente.", 422);
  }
}

type AttachmentMetadata = { id: string; filename: string; byte_size: number; page_count: number };
type AttachmentRow = AttachmentMetadata & { pdf_base64: string; content_hash: string };
const METADATA_COLUMNS = "id,filename,byte_size,page_count";
const RECORD_COLUMNS = `${METADATA_COLUMNS},pdf_base64,content_hash`;

function documentAttachment(row: AttachmentMetadata): QuoteAttachment {
  return { id: row.id, name: sanitizeQuoteAttachmentFilename(row.filename), size: row.byte_size, pageCount: row.page_count };
}

/** Called only after an administrator has been authenticated by the entry point. */
export async function persistQuoteAttachment(actorId: string, normalized: NormalizedQuoteAttachment, filename: string): Promise<QuoteAttachment> {
  const db = createSupabaseAdminClient();
  const existing = await db.from("admin_quote_attachments").select(METADATA_COLUMNS)
    .eq("content_hash", normalized.contentHash).maybeSingle<AttachmentMetadata>();
  if (existing.error) throw new QuoteAttachmentError("Não foi possível guardar a maquete.", 503);
  if (existing.data) return documentAttachment(existing.data);
  const inserted = await db.from("admin_quote_attachments").insert({
    content_hash: normalized.contentHash, pdf_base64: normalized.base64,
    byte_size: normalized.byteSize, page_count: normalized.pageCount,
    filename: sanitizeQuoteAttachmentFilename(filename), created_by: actorId,
  }).select(METADATA_COLUMNS).single<AttachmentMetadata>();
  if (inserted.error?.code === "23505") {
    const duplicate = await db.from("admin_quote_attachments").select(METADATA_COLUMNS)
      .eq("content_hash", normalized.contentHash).maybeSingle<AttachmentMetadata>();
    if (!duplicate.error && duplicate.data) return documentAttachment(duplicate.data);
  }
  if (inserted.error || !inserted.data) throw new QuoteAttachmentError("Não foi possível guardar a maquete.", 503);
  return documentAttachment(inserted.data);
}

function checkedAttachments(attachments?: QuoteAttachment[]): QuoteAttachment[] {
  const parsed = attachmentListSchema.safeParse(attachments === undefined ? [] : attachments);
  if (!parsed.success) throw new QuoteAttachmentError("Os anexos não são válidos. Pode adicionar até 3 PDFs, com até 12 páginas cada.");
  const values = parsed.data;
  if (new Set(values.map(value => value.id.toLowerCase())).size !== values.length) {
    throw new QuoteAttachmentError("O mesmo anexo não pode ser adicionado duas vezes.");
  }
  if (values.reduce((sum, value) => sum + value.size, 0) > MAX_QUOTE_ATTACHMENT_TOTAL_BYTES) {
    throw new QuoteAttachmentError("As maquetes anexadas não podem exceder 2 MB no total.", 413);
  }
  return values;
}

function verifyMetadata(attachments: QuoteAttachment[], rows: AttachmentMetadata[]) {
  const byId = new Map(rows.map(row => [row.id.toLowerCase(), row]));
  for (const attachment of attachments) {
    const stored = byId.get(attachment.id.toLowerCase());
    if (!stored) throw new QuoteAttachmentError(MISSING_ATTACHMENT, 404);
    if (stored.byte_size !== attachment.size || stored.page_count !== attachment.pageCount) {
      throw new QuoteAttachmentError(INVALID_ATTACHMENT);
    }
  }
}

export async function validateQuoteAttachments(attachments?: QuoteAttachment[]): Promise<void> {
  const values = checkedAttachments(attachments);
  if (!values.length) return;
  const { data, error } = await createSupabaseAdminClient().from("admin_quote_attachments")
    .select(METADATA_COLUMNS).in("id", values.map(value => value.id.toLowerCase()));
  if (error) throw new QuoteAttachmentError("Não foi possível confirmar as maquetes anexadas. Tente novamente.", 503);
  verifyMetadata(values, (data ?? []) as AttachmentMetadata[]);
}

function storedBytes(row: AttachmentRow): Uint8Array {
  if (!Number.isInteger(row.byte_size) || row.byte_size < 1 || row.byte_size > MAX_QUOTE_ATTACHMENT_BYTES
    || !Number.isInteger(row.page_count) || row.page_count < 1 || row.page_count > MAX_QUOTE_ATTACHMENT_PAGES
    || typeof row.pdf_base64 !== "string" || row.pdf_base64.length > 4 * Math.ceil(MAX_QUOTE_ATTACHMENT_BYTES / 3)) {
    throw new QuoteAttachmentError("A maquete guardada não está íntegra. Não foi possível descarregá-la.", 503);
  }
  const bytes = Buffer.from(row.pdf_base64, "base64");
  if (bytes.byteLength !== row.byte_size || bytes.toString("base64") !== row.pdf_base64
    || bytes.subarray(0, 5).toString("ascii") !== "%PDF-"
    || createHash("sha256").update(bytes).digest("hex") !== row.content_hash) {
    throw new QuoteAttachmentError("A maquete guardada não está íntegra. Não foi possível descarregá-la.", 503);
  }
  return new Uint8Array(bytes);
}

export async function getQuoteAttachment(id: string): Promise<{ bytes: Uint8Array; name: string; size: number; pageCount: number } | null> {
  if (!uuid.safeParse(id).success) return null;
  const { data, error } = await createSupabaseAdminClient().from("admin_quote_attachments")
    .select(RECORD_COLUMNS).eq("id", id.toLowerCase()).maybeSingle<AttachmentRow>();
  if (error) throw new QuoteAttachmentError("Não foi possível carregar a maquete.", 503);
  if (!data) return null;
  return { bytes: storedBytes(data), name: sanitizeQuoteAttachmentFilename(data.filename), size: data.byte_size, pageCount: data.page_count };
}

export async function loadQuoteAttachments(attachments?: QuoteAttachment[]): Promise<ReadonlyMap<string, Uint8Array>> {
  const values = checkedAttachments(attachments);
  const result = new Map<string, Uint8Array>();
  if (!values.length) return result;
  const { data, error } = await createSupabaseAdminClient().from("admin_quote_attachments")
    .select(RECORD_COLUMNS).in("id", values.map(value => value.id.toLowerCase()));
  if (error) throw new QuoteAttachmentError("Não foi possível carregar todas as maquetes. O PDF não foi exportado para evitar um documento incompleto.", 503);
  const rows = (data ?? []) as AttachmentRow[];
  verifyMetadata(values, rows);
  const byId = new Map(rows.map(row => [row.id.toLowerCase(), row]));
  for (const attachment of values) result.set(attachment.id, storedBytes(byId.get(attachment.id.toLowerCase())!));
  return result;
}
