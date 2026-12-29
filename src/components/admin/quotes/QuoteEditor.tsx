"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Archive, ArchiveRestore, ArrowLeft, Check, Copy, Download, Eye, FileClock, FileText, Link2, Loader2, LockKeyhole, PackagePlus, Plus, Save, Undo2, UserRound } from "lucide-react";
import { duplicateQuoteAction, saveQuoteAction, setQuoteArchiveAction } from "@/lib/admin-quotes/actions";
import { calculateQuote, createEmptyQuoteItem, formatQuoteMoney, isQuoteExpired, quoteInputSchema } from "@/lib/admin-quotes/model";
import { QUOTE_OWNERSHIP_NOTE, QUOTE_STATUSES, QUOTE_STATUS_LABELS, type QuoteCustomer, type QuoteHistoryEntry, type QuoteInput, type QuoteItem, type QuoteRecord } from "@/lib/admin-quotes/types";
import QuoteCatalogPicker from "./QuoteCatalogPicker";
import QuoteAttachmentPicker from "./QuoteAttachmentPicker";
import QuoteCustomerPicker from "./QuoteCustomerPicker";
import QuoteDecimalInput from "./QuoteDecimalInput";
import QuoteDialog from "./QuoteDialog";
import QuoteItemCard from "./QuoteItemCard";
import useQuoteLeaveGuard from "./useQuoteLeaveGuard";
import { formatQuoteDate, formatQuoteDateTime, QuoteField, QuoteSection, QuoteStatusBadge, quoteButtonClass, quoteFieldClass, quoteFieldId, quoteFieldProps, quotePrimaryButtonClass } from "./QuoteUi";

type Operation = "save" | "download" | "preview" | "duplicate" | "archive" | "history";
type Props = { initialDocument: QuoteInput; initialRecord?: QuoteRecord | null; history?: QuoteHistoryEntry[] };
type Preview = { url: string; filename: string; revision: number; historical: boolean; number: string };

const historyLabels: Record<string, string> = {
  created: "Orçamento criado", updated: "Alterações guardadas", saved: "Alterações guardadas", duplicated: "Orçamento duplicado",
  archived: "Orçamento arquivado", unarchived: "Orçamento reativado", restored: "Orçamento reativado",
};

function pdfOperationError(error: unknown, fallback: string) {
  if (error instanceof Error && (error.message.startsWith("Não foi possível gerar o PDF") || error.message.startsWith("O PDF recebido está vazio"))) return error.message;
  return fallback;
}

export default function QuoteEditor({ initialDocument, initialRecord = null, history = [] }: Props) {
  const router = useRouter();
  const [quote, setQuote] = useState(initialDocument);
  const [record, setRecord] = useState<QuoteRecord | null>(initialRecord);
  const [savedJson, setSavedJson] = useState(JSON.stringify(initialDocument));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<Operation | null>(null);
  const operationRef = useRef(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [customerSearchOpen, setCustomerSearchOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const newPreviewRoute = useRef<string | null>(null);
  const [lastDeleted, setLastDeleted] = useState<{ item: QuoteItem; index: number } | null>(null);
  const [newestItemId, setNewestItemId] = useState<string | null>(null);
  const [imageWarnings, setImageWarnings] = useState<Record<string, string>>({});
  const [pendingImageCount, setPendingImageCount] = useState(0);
  const pendingImages = useRef(new Set<string>());
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const pendingAttachment = useRef(false);
  const onAttachmentBusyChange = useCallback((loading: boolean) => {
    pendingAttachment.current = loading;
    setAttachmentBusy(loading);
  }, []);
  const onImageBusyChange = useCallback((itemId: string, loading: boolean) => {
    if (pendingImages.current.has(itemId) === loading) return;
    if (loading) pendingImages.current.add(itemId);
    else pendingImages.current.delete(itemId);
    setPendingImageCount(pendingImages.current.size);
  }, []);
  const isDirty = JSON.stringify(quote) !== savedJson;
  const hasUnsavedChanges = isDirty || (!record && Boolean(quote.sourceRequestId));
  const archived = record?.archived ?? false;
  const disabled = Boolean(busy) || archived;
  const operationDisabled = Boolean(busy) || pendingImageCount > 0 || attachmentBusy;
  const expired = isQuoteExpired(quote);
  const zeroPriceItems = quote.items.filter((item) => item.unitPrice === 0);
  const currentRevisionChanged = Boolean(initialRecord && record && initialRecord.revision > record.revision);
  const calculation = useMemo(() => {
    try { return { totals: calculateQuote(quote), error: "" }; }
    catch (error) { return { totals: null, error: error instanceof Error ? error.message : "Verifique os valores dos artigos e dos portes." }; }
  }, [quote]);
  const totals = calculation.totals;

  useQuoteLeaveGuard(hasUnsavedChanges || pendingImageCount > 0 || attachmentBusy);
  useEffect(() => () => { if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current); }, []);

  function clearFieldErrors(paths: string[]) {
    setFieldErrors((previous) => Object.fromEntries(Object.entries(previous).filter(([path]) => !paths.some((prefix) => path === prefix || path.startsWith(`${prefix}.`)))));
    setNotice("");
  }

  function updateField<K extends keyof QuoteInput>(field: K, value: QuoteInput[K]) {
    setQuote((previous) => ({ ...previous, [field]: value }));
    clearFieldErrors([field]);
  }

  function updateCustomer<K extends keyof QuoteCustomer>(field: K, value: QuoteCustomer[K]) {
    setQuote((previous) => ({ ...previous, customer: { ...previous.customer, [field]: value } }));
    clearFieldErrors([`customer.${field}`, ...(field === "company" ? ["customer.name"] : [])]);
  }

  function updateItem(id: string, patch: Partial<QuoteItem>) {
    setQuote((previous) => ({ ...previous, items: previous.items.map((item) => item.id === id ? { ...item, ...patch } : item) }));
    if ("image" in patch) setImageWarnings((previous) => Object.fromEntries(Object.entries(previous).filter(([itemId]) => itemId !== id)));
    const index = quote.items.findIndex((item) => item.id === id);
    clearFieldErrors(["items", ...Object.keys(patch).map((field) => `items.${index}.${field}`)]);
  }

  function addItem(item: QuoteItem, imageWarning?: string) {
    if (quote.items.length >= 100 || disabled) return;
    setQuote((previous) => ({ ...previous, items: [...previous.items, item] }));
    setNewestItemId(item.id);
    clearFieldErrors(["items"]);
    if (imageWarning) setImageWarnings((previous) => ({ ...previous, [item.id]: imageWarning }));
    setCatalogOpen(false);
    window.setTimeout(() => {
      const element = document.getElementById(quoteFieldId(`items.${quote.items.length}.name`));
      element?.scrollIntoView({ behavior: "smooth", block: "center" });
      element?.focus({ preventScroll: true });
    }, 60);
  }

  function moveItem(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= quote.items.length) return;
    const items = [...quote.items];
    [items[index], items[target]] = [items[target], items[index]];
    updateField("items", items);
  }

  function duplicateItem(index: number) {
    if (quote.items.length >= 100) return;
    const item = { ...quote.items[index], id: crypto.randomUUID() };
    const items = [...quote.items]; items.splice(index + 1, 0, item);
    updateField("items", items); setNewestItemId(item.id);
  }

  function removeItem(index: number) {
    setLastDeleted({ item: quote.items[index], index });
    updateField("items", quote.items.filter((_, position) => position !== index));
  }

  function undoRemove() {
    if (!lastDeleted || quote.items.length >= 100) return;
    const items = [...quote.items]; items.splice(Math.min(lastDeleted.index, items.length), 0, lastDeleted.item);
    updateField("items", items); setNewestItemId(lastDeleted.item.id); setLastDeleted(null);
  }

  function focusField(path: string) {
    const element = document.getElementById(quoteFieldId(path))
      ?? (path.startsWith("attachments") ? document.getElementById(quoteFieldId("attachments")) : null);
    const details = element?.closest("details");
    if (details) details.open = true;
    window.requestAnimationFrame(() => {
      (element ?? document.getElementById("quote-items-section"))?.scrollIntoView({ behavior: "smooth", block: "center" });
      element?.focus({ preventScroll: true });
    });
  }

  function applyRecord(saved: QuoteRecord) {
    setRecord(saved); setQuote(saved.document); setSavedJson(JSON.stringify(saved.document));
    setFieldErrors({}); setSaveError(""); setLastDeleted(null);
  }

  async function persist(): Promise<QuoteRecord | null> {
    if (record && !isDirty) return record;
    const parsed = quoteInputSchema.safeParse(quote);
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        let path = issue.path.join(".");
        if (issue.path[0] === "items" && issue.path[2] === "unitPrice" && quote.items[Number(issue.path[1])]?.priceIncludesVat) {
          path = `items.${Number(issue.path[1])}.unitGross`;
        }
        if (!errors[path]) errors[path] = issue.message;
      }
      setFieldErrors(errors); setSaveError("O orçamento ainda não foi guardado. Corrija os campos assinalados.");
      focusField(Object.keys(errors)[0]);
      return null;
    }
    const result = await saveQuoteAction(parsed.data, record?.id, record?.revision);
    if (!result.ok) { setSaveError(result.error); return null; }
    applyRecord(result.data);
    setNotice(`Orçamento ${result.data.number} guardado. Versão ${result.data.revision}.`);
    return result.data;
  }

  async function getPdf(saved: QuoteRecord, revision: number, historical: boolean, display: boolean) {
    const url = `/api/admin/orcamentos/${saved.id}/pdf?revision=${revision}${display ? "&preview=1" : ""}`;
    const response = await fetch(url, { credentials: "same-origin", cache: "no-store" });
    if (!response.ok || !response.headers.get("content-type")?.includes("application/pdf")) {
      if (response.headers.get("content-type")?.includes("application/json")) {
        const detail: unknown = await response.json().catch(() => null);
        if (detail && typeof detail === "object" && "error" in detail && typeof detail.error === "string" && detail.error.startsWith("Não foi possível gerar o PDF")) {
          throw new Error(detail.error);
        }
      }
      throw new Error("Não foi possível gerar o PDF. O orçamento guardado continua disponível. Tente novamente ou atualize a sessão.");
    }
    const blob = await response.blob();
    if (!blob.size) throw new Error("O PDF recebido está vazio. Tente novamente.");
    const objectUrl = URL.createObjectURL(blob);
    const filename = `${saved.number.replace(/[^\p{L}\p{N}_-]/gu, "-")}_v${revision}.pdf`;
    if (display) {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = objectUrl;
      setPreview({ url: objectUrl, filename, revision, historical, number: saved.number });
    } else {
      const anchor = document.createElement("a");
      anchor.href = objectUrl; anchor.download = filename;
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    }
  }

  async function run(operation: Exclude<Operation, "history">) {
    if (operationRef.current || pendingImages.current.size || pendingAttachment.current) return;
    operationRef.current = true; setBusy(operation); setSaveError(""); setNotice("");
    const wasNew = !record;
    let saved: QuoteRecord | null = null;
    try {
      saved = await persist();
      if (!saved) return;
      if (operation === "download" || operation === "preview") await getPdf(saved, saved.revision, false, operation === "preview");
      if (operation === "duplicate") {
        const result = await duplicateQuoteAction(saved.id, saved.revision);
        if (!result.ok) { setSaveError(result.error); return; }
        router.push(`/admin/orcamentos/${result.data.id}`); return;
      }
      if (operation === "archive") {
        const result = await setQuoteArchiveAction(saved.id, saved.revision, !saved.archived);
        if (!result.ok) { setSaveError(result.error); return; }
        applyRecord(result.data);
        setNotice(result.data.archived ? "Orçamento arquivado. Pode reativá-lo a qualquer momento." : "Orçamento reativado e disponível para edição.");
      }
      if (wasNew) {
        if (operation === "preview") newPreviewRoute.current = `/admin/orcamentos/${saved.id}`;
        else router.replace(`/admin/orcamentos/${saved.id}`, { scroll: false });
      } else router.refresh();
    } catch (error) {
      setSaveError(pdfOperationError(error, "Não foi possível concluir a operação. Os dados introduzidos continuam nesta página. Verifique a ligação e tente novamente."));
      if (wasNew && saved) newPreviewRoute.current = `/admin/orcamentos/${saved.id}`;
    } finally {
      operationRef.current = false; setBusy(null);
    }
  }

  async function previewHistory(revision: number) {
    if (operationRef.current || pendingImages.current.size || pendingAttachment.current || !record) return;
    operationRef.current = true; setBusy("history"); setSaveError("");
    try { await getPdf(record, revision, true, true); }
    catch (error) { setSaveError(pdfOperationError(error, "Não foi possível abrir esta versão do PDF. Verifique a ligação e tente novamente.")); }
    finally { operationRef.current = false; setBusy(null); }
  }

  function closePreview() {
    setPreview(null);
    if (previewUrlRef.current) { URL.revokeObjectURL(previewUrlRef.current); previewUrlRef.current = null; }
    if (newPreviewRoute.current && !isDirty) {
      const route = newPreviewRoute.current; newPreviewRoute.current = null;
      router.replace(route, { scroll: false });
    }
  }

  const errorFor = (path: string) => fieldErrors[path];
  const inputProps = (path: string) => quoteFieldProps(path, errorFor(path));
  const saveLabel = busy === "save" ? "A guardar…" : "Guardar";
  const pdfLabel = busy === "download" ? "A preparar PDF…" : (!record || isDirty) ? "Guardar e descarregar PDF" : "Descarregar PDF";
  const previewLabel = busy === "preview" ? "A preparar…" : (!record || isDirty) ? "Guardar e pré-visualizar" : "Pré-visualizar PDF";

  return <main className="min-h-screen bg-neutral-100 pb-10 text-neutral-950">
    <header className="bg-neutral-950 px-4 pb-8 pt-7 text-white sm:px-6">
      <div className="mx-auto max-w-[1480px]">
        <Link href="/admin/orcamentos" className="inline-flex min-h-9 items-center gap-2 text-sm text-white/65 transition hover:text-white"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Orçamentos</Link>
        <div className="mt-5 flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-medium uppercase tracking-[0.18em] text-orange-300">360 Merchandising · Administração</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">{record?.number ?? "Novo orçamento"}</h1>
            <p className="mt-2 text-sm text-white/55">{record ? `Versão ${record.revision} · Criado em ${formatQuoteDate(record.createdAt)}` : "Prepare a proposta comercial e guarde o PDF para enviar ao cliente."}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <QuoteStatusBadge status={quote.status} expired={expired} />
            {archived ? <span className="rounded-full border border-white/20 px-3 py-1 text-xs font-medium text-white/75">Arquivado</span> : null}
            {quote.sourceRequestId ? <Link href={`/admin/pedidos-de-orcamento/${quote.sourceRequestId}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-white/20 px-3 text-xs font-medium text-white/75 hover:bg-white/10"><Link2 className="h-3.5 w-3.5" aria-hidden="true" />Pedido de origem</Link> : null}
          </div>
        </div>
      </div>
    </header>

    <div className="mx-auto max-w-[1480px] px-4 pt-6 sm:px-6">
      {archived ? <p className="mb-5 flex items-center gap-2 rounded-xl border border-neutral-300 bg-white p-4 text-sm text-neutral-600"><Archive className="h-4 w-4 shrink-0" aria-hidden="true" />Este orçamento está arquivado. Pode reativá-lo no final da página para alterar os dados.</p> : null}
      {expired && !archived ? <p className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">A validade deste orçamento terminou em {formatQuoteDate(quote.validUntil)}. Reveja as condições e a data de validade antes de voltar a apresentá-lo ao cliente.</p> : null}
      {currentRevisionChanged ? <div role="alert" className="mb-5 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm leading-6 text-amber-900">Existe uma versão mais recente deste orçamento. As alterações introduzidas nesta página foram preservadas. <a href={`/admin/orcamentos/${record?.id}`} target="_blank" rel="noopener noreferrer" className="font-semibold underline underline-offset-2">Consultar a versão atual noutra janela</a>.</div> : null}
      <form id="quote-editor-form" noValidate onSubmit={(event) => { event.preventDefault(); if (!archived) void run("save"); }}>
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
          <fieldset disabled={disabled} className="min-w-0 space-y-5">
            <legend className="sr-only">Dados do orçamento</legend>
            <QuoteSection number="01" title="Cliente" description="Preencha os dados ou selecione uma conta registada." actions={<button type="button" className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-orange-700 hover:bg-orange-50 disabled:opacity-50" onClick={() => setCustomerSearchOpen(!customerSearchOpen)} disabled={disabled}><UserRound className="h-4 w-4" aria-hidden="true" />{customerSearchOpen ? "Fechar pesquisa" : "Procurar cliente"}</button>}>
              {customerSearchOpen ? <div className="mb-5"><QuoteCustomerPicker disabled={disabled} onSelect={(option) => {
                setQuote((previous) => ({ ...previous, customerId: option.id, customer: option.customer }));
                clearFieldErrors(["customer"]); setCustomerSearchOpen(false);
              }} /></div> : null}
              {quote.customerId ? <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-800"><span className="inline-flex items-center gap-1.5"><Link2 className="h-3.5 w-3.5" aria-hidden="true" />Cliente registado associado. Pode ajustar os dados desta proposta.</span><button type="button" className="min-h-8 font-semibold underline underline-offset-2" onClick={() => updateField("customerId", null)}>Usar apenas dados manuais</button></div> : null}
              <div className="grid gap-4 sm:grid-cols-2">
                <QuoteField label="Nome do cliente / contacto" path="customer.name" error={errorFor("customer.name")} hint="Preencha o nome ou a empresa."><input {...inputProps("customer.name")} value={quote.customer.name} onChange={(event) => updateCustomer("name", event.target.value)} maxLength={180} autoComplete="off" className={quoteFieldClass} /></QuoteField>
                <QuoteField label="Empresa" path="customer.company" error={errorFor("customer.company")}><input {...inputProps("customer.company")} value={quote.customer.company} onChange={(event) => updateCustomer("company", event.target.value)} maxLength={180} autoComplete="off" className={quoteFieldClass} /></QuoteField>
                <QuoteField label="Endereço de e-mail" path="customer.email" error={errorFor("customer.email")}><input {...inputProps("customer.email")} type="email" value={quote.customer.email} onChange={(event) => updateCustomer("email", event.target.value)} maxLength={254} autoComplete="off" className={quoteFieldClass} /></QuoteField>
                <div className="grid grid-cols-2 gap-3">
                  <QuoteField label="Telefone" path="customer.phone" error={errorFor("customer.phone")}><input {...inputProps("customer.phone")} type="tel" value={quote.customer.phone} onChange={(event) => updateCustomer("phone", event.target.value)} maxLength={60} autoComplete="off" className={quoteFieldClass} /></QuoteField>
                  <QuoteField label="NIF / identificação fiscal" path="customer.taxId" error={errorFor("customer.taxId")}><input {...inputProps("customer.taxId")} value={quote.customer.taxId} onChange={(event) => updateCustomer("taxId", event.target.value)} maxLength={40} autoComplete="off" className={quoteFieldClass} /></QuoteField>
                </div>
                <QuoteField label="Morada" path="customer.address" error={errorFor("customer.address")} className="sm:col-span-2"><textarea {...inputProps("customer.address")} value={quote.customer.address} onChange={(event) => updateCustomer("address", event.target.value)} maxLength={600} rows={2} autoComplete="off" className={`${quoteFieldClass} resize-y`} /></QuoteField>
                <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-3">
                  <QuoteField label="Código postal" path="customer.postalCode" error={errorFor("customer.postalCode")}><input {...inputProps("customer.postalCode")} value={quote.customer.postalCode} onChange={(event) => updateCustomer("postalCode", event.target.value)} maxLength={30} autoComplete="off" className={quoteFieldClass} /></QuoteField>
                  <QuoteField label="Localidade" path="customer.city" error={errorFor("customer.city")}><input {...inputProps("customer.city")} value={quote.customer.city} onChange={(event) => updateCustomer("city", event.target.value)} maxLength={120} autoComplete="off" className={quoteFieldClass} /></QuoteField>
                </div>
                <QuoteField label="País" path="customer.country" error={errorFor("customer.country")}><input {...inputProps("customer.country")} value={quote.customer.country} onChange={(event) => updateCustomer("country", event.target.value)} maxLength={100} autoComplete="off" className={quoteFieldClass} /></QuoteField>
              </div>
            </QuoteSection>

            <QuoteSection number="02" title="Documento">
              <div className="grid gap-4 sm:grid-cols-2">
                <QuoteField label="Título da proposta" path="title" error={errorFor("title")} required><input {...inputProps("title")} value={quote.title} onChange={(event) => updateField("title", event.target.value)} maxLength={160} className={quoteFieldClass} /></QuoteField>
                <QuoteField label="Referência do cliente / projeto" path="reference" error={errorFor("reference")}><input {...inputProps("reference")} value={quote.reference} onChange={(event) => updateField("reference", event.target.value)} maxLength={120} className={quoteFieldClass} /></QuoteField>
                <div className="grid grid-cols-2 gap-3">
                  <QuoteField label="Data" path="issueDate" error={errorFor("issueDate")} required><input {...inputProps("issueDate")} type="date" min="2000-01-01" max="2100-12-31" value={quote.issueDate} onChange={(event) => updateField("issueDate", event.target.value)} className={quoteFieldClass} /></QuoteField>
                  <QuoteField label="Validade (opcional)" path="validUntil" error={errorFor("validUntil")} hint="Deixe em branco se não estiver definida."><input {...inputProps("validUntil")} type="date" min={quote.issueDate || "2000-01-01"} max="2100-12-31" value={quote.validUntil} onChange={(event) => updateField("validUntil", event.target.value)} className={quoteFieldClass} />{quote.validUntil ? <button type="button" className="mt-1 inline-flex min-h-8 items-center text-xs font-medium text-neutral-500 underline underline-offset-2 hover:text-neutral-900" disabled={disabled} onClick={() => updateField("validUntil", "")}>Limpar validade</button> : null}</QuoteField>
                </div>
                <QuoteField label="Estado" path="status" error={errorFor("status")} hint="O estado «Enviado» regista um envio manual. Não envia e-mails."><select {...inputProps("status")} value={quote.status} onChange={(event) => updateField("status", event.target.value as QuoteInput["status"])} className={quoteFieldClass}>{QUOTE_STATUSES.map((status) => <option key={status} value={status}>{QUOTE_STATUS_LABELS[status]}</option>)}</select></QuoteField>
              </div>
              {record ? <p className="mt-4 text-xs text-neutral-500">Número atribuído: <span className="font-semibold text-neutral-700">{record.number}</span> · Moeda: EUR</p> : <p className="mt-4 text-xs text-neutral-500">O número do orçamento é atribuído ao guardar. Moeda: EUR.</p>}
            </QuoteSection>

            <div id="quote-items-section" className="scroll-mt-24">
              <QuoteSection number="03" title="Artigos e serviços" description="Edite o preço sem IVA ou com IVA. O último campo editado determina a base do cálculo." actions={<span className="rounded-full bg-neutral-100 px-2.5 py-1 text-xs font-medium text-neutral-600">{quote.items.length}/100</span>}>
                {quote.items.length ? <div className="space-y-3">{quote.items.map((item, index) => <QuoteItemCard key={item.id} item={item} index={index} count={quote.items.length} totals={totals?.lines[index]} errors={fieldErrors} disabled={disabled} initiallyOpen={item.id === newestItemId || (index === 0 && !initialRecord)} imageWarning={imageWarnings[item.id]} onImageBusyChange={onImageBusyChange} onChange={(patch) => updateItem(item.id, patch)} onMove={(direction) => moveItem(index, direction)} onDuplicate={() => duplicateItem(index)} onDelete={() => removeItem(index)} />)}</div> : <div className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50 px-5 py-8 text-center"><PackagePlus className="mx-auto h-8 w-8 text-neutral-400" aria-hidden="true" /><p className="mt-3 text-sm font-medium text-neutral-700">Adicione o primeiro artigo</p><p className="mt-1 text-xs leading-6 text-neutral-500">Escolha um produto do catálogo ou introduza um produto ou serviço manualmente.</p></div>}
                {errorFor("items") ? <p id={`${quoteFieldId("items")}-error`} className="mt-3 text-sm text-red-700">{errorFor("items")}</p> : null}
                {lastDeleted ? <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-neutral-100 px-3 py-2 text-xs text-neutral-600" role="status"><span>Artigo removido: {lastDeleted.item.name || "Sem designação"}</span><button type="button" onClick={undoRemove} disabled={disabled || quote.items.length >= 100} className="inline-flex min-h-8 items-center gap-1 font-semibold text-neutral-800"><Undo2 className="h-3.5 w-3.5" aria-hidden="true" />Anular remoção</button></div> : null}
                <div className="mt-4 flex flex-wrap gap-2">
                  <button type="button" disabled={disabled || quote.items.length >= 100} onClick={() => setCatalogOpen(true)} className={quoteButtonClass}><PackagePlus className="h-4 w-4" aria-hidden="true" />Adicionar do catálogo</button>
                  <button type="button" disabled={disabled || quote.items.length >= 100} onClick={() => addItem(createEmptyQuoteItem())} className={quoteButtonClass}><Plus className="h-4 w-4" aria-hidden="true" />Artigo manual</button>
                </div>
                {zeroPriceItems.length ? <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs leading-6 text-amber-900">Há {zeroPriceItems.length === 1 ? "um artigo com preço 0,00 €" : `${zeroPriceItems.length} artigos com preço 0,00 €`}. Confirme se são gratuitos ou complete o preço antes de enviar o orçamento.</p> : null}
                <datalist id="quote-units"><option value="un." /><option value="lote" /><option value="serviço" /><option value="hora" /><option value="m²" /></datalist>
                <datalist id="quote-vat-rates"><option value="23" /><option value="13" /><option value="6" /><option value="0" /></datalist>
              </QuoteSection>
            </div>

            <QuoteSection number="04" title="Descontos e portes">
              <div className="grid gap-4 sm:grid-cols-3">
                <QuoteField label="Desconto global (%)" path="discountPercent" error={errorFor("discountPercent")} hint="Aplicado aos artigos após os descontos individuais. Portes excluídos."><QuoteDecimalInput {...inputProps("discountPercent")} value={quote.discountPercent} onChange={(value) => updateField("discountPercent", value)} /></QuoteField>
                <QuoteField label="Portes sem IVA (€)" path="shippingNet" error={errorFor("shippingNet")}><QuoteDecimalInput {...inputProps("shippingNet")} value={quote.shippingNet} onChange={(value) => updateField("shippingNet", value)} /></QuoteField>
                <QuoteField label="IVA dos portes (%)" path="shippingVatRate" error={errorFor("shippingVatRate")}><QuoteDecimalInput {...inputProps("shippingVatRate")} value={quote.shippingVatRate} onChange={(value) => updateField("shippingVatRate", value)} list="quote-vat-rates" /></QuoteField>
              </div>
              {quote.shippingVatRate === 0 && quote.shippingNet > 0 ? <div className="mt-4"><QuoteField label="Motivo da aplicação de IVA a 0% nos portes" path="shippingVatExemptionReason" error={errorFor("shippingVatExemptionReason")} required><input {...inputProps("shippingVatExemptionReason")} value={quote.shippingVatExemptionReason} onChange={(event) => updateField("shippingVatExemptionReason", event.target.value)} maxLength={300} className={quoteFieldClass} /></QuoteField></div> : null}
            </QuoteSection>

            <QuoteSection number="05" title="Condições comerciais" description="Estas condições são incluídas no PDF entregue ao cliente.">
              <div className="space-y-4">
                <QuoteField label="Condições de pagamento" path="paymentTerms" error={errorFor("paymentTerms")}><textarea {...inputProps("paymentTerms")} rows={3} value={quote.paymentTerms} onChange={(event) => updateField("paymentTerms", event.target.value)} maxLength={1500} placeholder="Prazo, método de pagamento e condições acordadas." className={`${quoteFieldClass} resize-y`} /></QuoteField>
                <QuoteField label="Prazo e condições de entrega" path="deliveryTerms" error={errorFor("deliveryTerms")}><textarea {...inputProps("deliveryTerms")} rows={3} value={quote.deliveryTerms} onChange={(event) => updateField("deliveryTerms", event.target.value)} maxLength={1500} placeholder="Prazo de produção, destino e condições de entrega." className={`${quoteFieldClass} resize-y`} /></QuoteField>
                <QuoteField label="Condições de personalização" path="personalizationTerms" error={errorFor("personalizationTerms")}><textarea {...inputProps("personalizationTerms")} rows={3} value={quote.personalizationTerms} onChange={(event) => updateField("personalizationTerms", event.target.value)} maxLength={2000} placeholder="Aprovação da maquete, ficheiros e condições de produção." className={`${quoteFieldClass} resize-y`} /></QuoteField>
              </div>
            </QuoteSection>

            <QuoteSection number="06" title="Notas">
              <div className="space-y-5">
                <QuoteField label="Observações para o cliente" path="publicNotes" error={errorFor("publicNotes")} hint="Visíveis no PDF."><textarea {...inputProps("publicNotes")} rows={4} value={quote.publicNotes} onChange={(event) => updateField("publicNotes", event.target.value)} maxLength={5000} className={`${quoteFieldClass} resize-y`} /></QuoteField>
                <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4">
                  <p className="mb-3 inline-flex items-center gap-1.5 text-xs font-semibold text-amber-900"><LockKeyhole className="h-3.5 w-3.5" aria-hidden="true" />Uso interno · excluído do PDF</p>
                  <QuoteField label="Notas internas" path="internalNotes" error={errorFor("internalNotes")}><textarea {...inputProps("internalNotes")} rows={4} value={quote.internalNotes} onChange={(event) => updateField("internalNotes", event.target.value)} maxLength={5000} className={`${quoteFieldClass} resize-y`} /></QuoteField>
                </div>
              </div>
            </QuoteSection>

            <QuoteSection number="07" title="Maquetes e anexos">
              <QuoteAttachmentPicker attachments={quote.attachments ?? []} disabled={disabled} error={errorFor("attachments") || Object.entries(fieldErrors).find(([path]) => path.startsWith("attachments."))?.[1]} onChange={(attachments) => updateField("attachments", attachments)} onBusyChange={onAttachmentBusyChange} />
            </QuoteSection>
          </fieldset>

          <aside className="min-w-0 space-y-4 xl:sticky xl:top-6">
            <section className="overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm" aria-labelledby="quote-totals-title">
              <div className="border-b border-neutral-100 px-5 py-4"><h2 id="quote-totals-title" className="text-lg font-semibold tracking-tight">Resumo do orçamento</h2><p className="mt-1 text-xs text-neutral-500">Valores em euros · cálculo em tempo real</p></div>
              {totals ? <div className="p-5">
                <dl className="space-y-3 text-sm tabular-nums">
                  <div className="flex justify-between gap-3"><dt className="text-neutral-500">Artigos sem IVA</dt><dd className="font-medium">{formatQuoteMoney(totals.subtotalNetCents)}</dd></div>
                  {totals.lineDiscountCents > 0 ? <div className="flex justify-between gap-3"><dt className="text-neutral-500">Descontos dos artigos</dt><dd className="text-emerald-700">−{formatQuoteMoney(totals.lineDiscountCents)}</dd></div> : null}
                  {totals.documentDiscountCents > 0 ? <div className="flex justify-between gap-3"><dt className="text-neutral-500">Desconto global ({quote.discountPercent}%)</dt><dd className="text-emerald-700">−{formatQuoteMoney(totals.documentDiscountCents)}</dd></div> : null}
                  <div className="flex justify-between gap-3"><dt className="text-neutral-500">Portes sem IVA</dt><dd className="font-medium">{formatQuoteMoney(totals.shippingNetCents)}</dd></div>
                  <div className="flex justify-between gap-3 border-t border-neutral-200 pt-4"><dt className="font-semibold">Total sem IVA</dt><dd className="text-lg font-semibold">{formatQuoteMoney(totals.netCents)}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-neutral-500">IVA</dt><dd className="font-medium">{formatQuoteMoney(totals.vatCents)}</dd></div>
                </dl>
                <div className="mt-5 rounded-xl bg-neutral-950 px-4 py-4 text-white"><p className="text-xs text-white/65">Total com IVA</p><p className="mt-1 break-words text-3xl font-semibold tracking-tight tabular-nums">{formatQuoteMoney(totals.grossCents)}</p></div>
                {totals.taxes.length ? <div className="mt-5">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-500">Discriminação do IVA</h3>
                  <table className="mt-2 w-full text-left text-xs tabular-nums"><thead className="text-neutral-500"><tr><th className="py-2 font-medium">Taxa</th><th className="py-2 text-right font-medium">Base</th><th className="py-2 text-right font-medium">IVA</th></tr></thead><tbody>{totals.taxes.map((tax) => <tr key={tax.rate} className="border-t border-neutral-100"><td className="py-2">{tax.rate.toLocaleString("pt-PT")}%</td><td className="py-2 text-right">{formatQuoteMoney(tax.netCents)}</td><td className="py-2 text-right">{formatQuoteMoney(tax.vatCents)}</td></tr>)}</tbody></table>
                </div> : null}
                {isDirty || !record ? <p className="mt-4 text-xs leading-5 text-amber-800">Valores ainda por guardar. A pré-visualização e a descarga do PDF guardam primeiro as alterações.</p> : <p className="mt-4 text-xs leading-5 text-neutral-500">PDF correspondente à versão {record.revision} guardada.</p>}
              </div> : <div role="alert" className="p-5 text-sm leading-6 text-red-700"><AlertCircle className="mb-2 h-5 w-5" aria-hidden="true" />{calculation.error}<p className="mt-2 text-xs">O resumo será atualizado quando os valores forem corrigidos.</p></div>}
            </section>

            <section className="rounded-2xl border border-neutral-200 bg-white p-5 text-sm shadow-sm">
              <p className="flex items-center gap-2 font-semibold"><FileText className="h-4 w-4 text-orange-600" aria-hidden="true" />Entidade de faturação</p>
              <p className="mt-3 text-xs leading-6 text-neutral-600">{QUOTE_OWNERSHIP_NOTE}</p>
              <p className="mt-3 border-t border-neutral-100 pt-3 text-xs text-neutral-500">Orçamento comercial. Não constitui fatura.</p>
            </section>
          </aside>
        </div>
      </form>

      {record ? <section className="mt-6 overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm" aria-labelledby="quote-history-title">
        <div className="flex items-start gap-3 border-b border-neutral-100 px-5 py-5 sm:px-6"><FileClock className="mt-0.5 h-5 w-5 text-orange-600" aria-hidden="true" /><div><h2 id="quote-history-title" className="text-lg font-semibold">Histórico de versões</h2><p className="mt-1 text-sm leading-6 text-neutral-500">Consulte o documento exatamente como ficou guardado em cada versão.</p>{hasUnsavedChanges ? <p className="mt-2 text-xs leading-5 text-amber-800">Os PDFs do histórico não incluem as alterações que estão por guardar nesta página.</p> : null}</div></div>
        {history.length ? <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-left text-sm"><thead className="bg-neutral-50 text-xs text-neutral-500"><tr><th className="px-5 py-3 font-medium">Versão</th><th className="px-5 py-3 font-medium">Alteração</th><th className="px-5 py-3 font-medium">Data / utilizador</th><th className="px-5 py-3 text-right font-medium">Total c/ IVA</th><th className="px-5 py-3 text-right font-medium">Documento</th></tr></thead><tbody>{history.map((entry) => <tr key={entry.revision} className="border-t border-neutral-100"><td className="px-5 py-4 font-semibold">v.{entry.revision}{entry.revision === record.revision ? <span className="ml-2 text-[10px] font-medium uppercase text-orange-700">Atual</span> : null}</td><td className="px-5 py-4"><p className="text-sm">{historyLabels[entry.event] || "Alteração guardada"}</p><p className="mt-1 text-xs text-neutral-500">{QUOTE_STATUS_LABELS[entry.status]}</p></td><td className="px-5 py-4"><time dateTime={entry.createdAt} className="text-sm">{formatQuoteDateTime(entry.createdAt)}</time><p className="mt-1 text-xs text-neutral-500">{entry.actorName || "Administração"}</p></td><td className="px-5 py-4 text-right tabular-nums">{formatQuoteMoney(entry.grossCents)}</td><td className="px-5 py-4 text-right"><button type="button" disabled={operationDisabled} onClick={() => void previewHistory(entry.revision)} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-orange-700 transition hover:bg-orange-50 disabled:opacity-50"><Eye className="h-4 w-4" aria-hidden="true" />PDF v.{entry.revision}</button></td></tr>)}</tbody></table></div> : <p className="px-6 py-6 text-sm text-neutral-500">O histórico estará disponível ao abrir este orçamento na sua página.</p>}
      </section> : null}

      <section aria-label="Ações do orçamento" className="mt-6 rounded-2xl border border-neutral-200 bg-white p-5 shadow-sm sm:p-6">
        {saveError || Object.keys(fieldErrors).length ? <div role="alert" className="mb-5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <p className="flex items-start gap-2 font-medium"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{saveError || "Corrija os campos assinalados."}</p>
          {Object.keys(fieldErrors).length ? <ul className="mt-2 space-y-1 pl-6">{Object.entries(fieldErrors).map(([path, message]) => <li key={path}><button type="button" className="text-left underline decoration-red-300 underline-offset-2 hover:decoration-red-700" onClick={() => focusField(path)}>{path.startsWith("items.") ? `Artigo ${Number(path.split(".")[1]) + 1}: ` : ""}{message}</button></li>)}</ul> : <p className="mt-2 pl-6 text-xs leading-5">Os dados introduzidos continuam nesta página.{record ? <> <a href={`/admin/orcamentos/${record.id}`} target="_blank" rel="noopener noreferrer" className="font-semibold underline">Consultar o orçamento guardado noutra janela</a>.</> : null}</p>}
        </div> : null}
        {notice ? <p role="status" className="mb-5 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800"><Check className="h-4 w-4 shrink-0" aria-hidden="true" />{notice}</p> : null}

        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className={`flex items-center gap-2 text-xs ${isDirty || !record ? "text-amber-800" : "text-neutral-500"}`} role="status" aria-live="polite">
            {busy || pendingImageCount > 0 || attachmentBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : isDirty || !record ? <span className="h-2 w-2 rounded-full bg-amber-500" /> : <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />}
            {busy ? "Operação em curso…" : attachmentBusy ? "A carregar anexos. Aguarde antes de guardar ou exportar." : pendingImageCount > 0 ? "A carregar miniaturas. Aguarde antes de guardar ou exportar." : isDirty ? "Alterações por guardar" : !record ? "Ainda não guardado" : `Guardado em ${formatQuoteDateTime(record.updatedAt)}`}
          </p>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            {!archived ? <button type="submit" form="quote-editor-form" disabled={operationDisabled || (Boolean(record) && !isDirty)} className={quoteButtonClass}><Save className="h-4 w-4" aria-hidden="true" />{saveLabel}</button> : null}
            <button type="button" disabled={operationDisabled} onClick={() => void run("preview")} className={quoteButtonClass}><Eye className="h-4 w-4" aria-hidden="true" /><span className="hidden sm:inline">{previewLabel}</span><span className="sm:hidden">{isDirty || !record ? "Guardar e ver PDF" : "Ver PDF"}</span></button>
            <button type="button" disabled={operationDisabled} onClick={() => void run("download")} className={`${quotePrimaryButtonClass} flex-1 sm:flex-none`}>{busy === "download" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}{pdfLabel}</button>
          </div>
        </div>

        {record ? <div className="mt-5 border-t border-neutral-100 pt-5">
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void run("duplicate")} disabled={operationDisabled} className={quoteButtonClass}><Copy className="h-4 w-4" aria-hidden="true" />{isDirty ? "Guardar e duplicar" : "Duplicar orçamento"}</button>
            <button type="button" onClick={() => void run("archive")} disabled={operationDisabled} className={quoteButtonClass}>{archived ? <ArchiveRestore className="h-4 w-4" aria-hidden="true" /> : <Archive className="h-4 w-4" aria-hidden="true" />}{archived ? "Reativar orçamento" : isDirty ? "Guardar e arquivar" : "Arquivar orçamento"}</button>
          </div>
          <p className="mt-3 text-xs leading-5 text-neutral-500">A duplicação cria um novo rascunho. O arquivo mantém o documento e o histórico.</p>
        </div> : null}
      </section>
    </div>

    <QuoteCatalogPicker open={catalogOpen} onClose={() => setCatalogOpen(false)} onAdd={addItem} />
    <QuoteDialog open={Boolean(preview)} onClose={closePreview} wide title={preview ? `${preview.number} · PDF da versão ${preview.revision}` : "Pré-visualização do PDF"} description={preview?.historical ? "Documento do histórico. Esta consulta mantém as alterações atuais do editor." : "Documento guardado, pronto para descarregar e enviar ao cliente."}>
      {preview ? <div>
        {preview.historical && hasUnsavedChanges ? <p className="mb-4 rounded-lg bg-amber-50 p-3 text-sm leading-6 text-amber-900">Este PDF é uma versão anterior guardada. As alterações atuais continuam por guardar no editor.</p> : null}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-neutral-500">{preview.historical ? "Versão do histórico" : "Versão guardada"} · {preview.revision}</p><a href={preview.url} download={preview.filename} className={quotePrimaryButtonClass}><Download className="h-4 w-4" aria-hidden="true" />Descarregar este PDF</a></div>
        <iframe src={preview.url} title={`Orçamento ${preview.number}, versão ${preview.revision}`} className="h-[62dvh] w-full rounded-lg border border-neutral-200 bg-neutral-100" />
        <p className="mt-3 text-xs leading-5 text-neutral-500">{QUOTE_OWNERSHIP_NOTE}</p>
      </div> : null}
    </QuoteDialog>
  </main>;
}
