"use client";

import { useEffect, useRef, useState } from "react";
import { Download, FileText, Loader2, Paperclip, Trash2, X } from "lucide-react";
import type { QuoteActionResult, QuoteAttachment } from "@/lib/admin-quotes/types";
import { quoteButtonClass, quoteFieldId } from "./QuoteUi";

const MAX_FILES = 3;
const MAX_BYTES = 2 * 1024 * 1024;
const smallButton = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs font-medium text-neutral-700 transition hover:border-neutral-400 disabled:cursor-not-allowed disabled:opacity-50";

function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes.toLocaleString("pt-PT")} B`;
  const megabytes = bytes >= 1024 * 1024;
  return `${(bytes / (megabytes ? 1024 * 1024 : 1024)).toLocaleString("pt-PT", { maximumFractionDigits: 1 })} ${megabytes ? "MB" : "KB"}`;
}

async function uploadPdf(file: File, signal: AbortSignal): Promise<QuoteAttachment> {
  const body = new FormData(); body.append("file", file);
  let response: Response;
  try {
    response = await fetch("/api/admin/orcamentos/anexos", {
      method: "POST", body, credentials: "same-origin", cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
    });
  } catch (cause) {
    if (signal.aborted) throw cause;
    throw new Error("Não foi possível carregar o PDF. Verifique a ligação e tente novamente.");
  }
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("Não foi possível carregar o PDF. Confirme a sessão e tente novamente.");
  }
  let result: QuoteActionResult<QuoteAttachment>;
  try { result = await response.json() as QuoteActionResult<QuoteAttachment>; }
  catch { throw new Error("Não foi possível confirmar o ficheiro recebido. Tente novamente."); }
  if (!result || typeof result !== "object" || typeof result.ok !== "boolean") {
    throw new Error("Não foi possível confirmar o ficheiro recebido. Tente novamente.");
  }
  if (!response.ok || !result.ok) {
    throw new Error(!result.ok && result.error ? result.error : "Não foi possível guardar o PDF. Tente novamente.");
  }
  const attachment = result.data;
  if (!attachment || typeof attachment.id !== "string" || !attachment.id || typeof attachment.name !== "string" || !attachment.name
    || !Number.isSafeInteger(attachment.size) || attachment.size <= 0 || !Number.isSafeInteger(attachment.pageCount) || attachment.pageCount < 1) {
    throw new Error("Não foi possível confirmar os dados do PDF recebido. Tente novamente.");
  }
  return attachment;
}

type Props = {
  attachments: QuoteAttachment[];
  disabled: boolean;
  error?: string;
  onChange: (attachments: QuoteAttachment[]) => void;
  onBusyChange: (busy: boolean) => void;
};

export default function QuoteAttachmentPicker({ attachments, disabled, error, onChange, onBusyChange }: Props) {
  const [uploading, setUploading] = useState(false);
  const [uploadName, setUploadName] = useState("");
  const [message, setMessage] = useState("");
  const request = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const totalBytes = attachments.reduce((sum, attachment) => sum + attachment.size, 0);
  const controlsDisabled = disabled || uploading;
  const full = attachments.length >= MAX_FILES || totalBytes >= MAX_BYTES;

  useEffect(() => () => {
    const active = request.current; request.current = null;
    active?.abort(); onBusyChange(false);
  }, [onBusyChange]);

  function cancel() {
    request.current?.abort(); request.current = null;
    onBusyChange(false); setUploading(false); setUploadName(""); setMessage("");
  }

  async function upload(file: File) {
    if (disabled || request.current) return;
    if (file.type !== "application/pdf" && !(file.type === "" && /\.pdf$/i.test(file.name))) { setMessage("Escolha um ficheiro PDF."); return; }
    if (!file.size || file.size > MAX_BYTES) { setMessage("O PDF deve ter até 2 MB e não pode estar vazio."); return; }
    if (attachments.length >= MAX_FILES) { setMessage("Pode adicionar até três PDFs ao orçamento."); return; }
    if (totalBytes + file.size > MAX_BYTES) { setMessage("O conjunto dos anexos pode ter até 2 MB. Reduza o tamanho do PDF ou remova um anexo."); return; }
    const controller = new AbortController(); request.current = controller;
    onBusyChange(true); setUploading(true); setUploadName(file.name); setMessage("");
    try {
      const attachment = await uploadPdf(file, controller.signal);
      if (controller.signal.aborted || request.current !== controller) return;
      if (attachments.some((existing) => existing.id === attachment.id)) { setMessage("Este PDF já está anexado ao orçamento."); return; }
      if (attachment.size > MAX_BYTES || totalBytes + attachment.size > MAX_BYTES) {
        setMessage("O conjunto dos anexos pode ter até 2 MB. Reduza o tamanho do PDF ou remova um anexo."); return;
      }
      onChange([...attachments, attachment]);
    } catch (cause) {
      if (!controller.signal.aborted && request.current === controller) {
        setMessage(cause instanceof Error ? cause.message : "Não foi possível carregar o PDF. Tente novamente.");
      }
    } finally {
      if (request.current === controller) {
        request.current = null; onBusyChange(false); setUploading(false); setUploadName("");
      }
    }
  }

  const errorId = `${quoteFieldId("attachments")}-error`;
  return <div id={quoteFieldId("attachments")} tabIndex={-1} aria-busy={uploading} aria-invalid={Boolean(message || error)} aria-describedby={message || error ? errorId : undefined}>
    <p className="text-sm leading-6 text-neutral-600">As páginas destes PDFs são incluídas no fim do orçamento exportado. Os ficheiros ficam guardados com cada revisão.</p>
    {attachments.length ? <ul className="mt-4 space-y-3" aria-label="PDFs anexados">
      {attachments.map((attachment, index) => <li key={attachment.id} id={quoteFieldId(`attachments.${index}`)} className="flex flex-wrap items-center gap-3 rounded-xl border border-neutral-200 bg-neutral-50/60 p-3 sm:p-4">
        <FileText className="h-7 w-7 shrink-0 text-orange-600" aria-hidden="true" />
        <div className="min-w-0 flex-1"><p className="break-words text-sm font-medium text-neutral-800">{attachment.name}</p><p className="mt-1 text-xs text-neutral-500">{attachment.pageCount.toLocaleString("pt-PT")} {attachment.pageCount === 1 ? "página" : "páginas"} · {fileSize(attachment.size)}</p></div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <a href={`/api/admin/orcamentos/anexos/${attachment.id}`} download={attachment.name} className={smallButton} aria-label={`Descarregar ${attachment.name}`}><Download className="h-3.5 w-3.5" aria-hidden="true" />Descarregar</a>
          <button type="button" className={`${smallButton} hover:border-red-300 hover:text-red-700`} disabled={controlsDisabled} onClick={() => { setMessage(""); onChange(attachments.filter((existing) => existing.id !== attachment.id)); }} aria-label={`Remover ${attachment.name}`}><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />Remover</button>
        </div>
      </li>)}
    </ul> : <div className="mt-4 rounded-xl border border-dashed border-neutral-300 bg-neutral-50 px-4 py-6 text-center"><Paperclip className="mx-auto h-6 w-6 text-neutral-400" aria-hidden="true" /><p className="mt-2 text-sm text-neutral-600">Sem maquetes ou anexos.</p></div>}
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <button type="button" className={quoteButtonClass} disabled={controlsDisabled || full} onClick={() => input.current?.click()}><Paperclip className="h-4 w-4" aria-hidden="true" />Adicionar PDF</button>
      <p className="text-xs tabular-nums text-neutral-500">{attachments.length} / {MAX_FILES} ficheiros · {fileSize(totalBytes)} / 2 MB</p>
    </div>
    <input ref={input} type="file" accept="application/pdf,.pdf" className="hidden" disabled={controlsDisabled || full} aria-label="Adicionar maquete ou anexo em PDF" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void upload(file); }} />
    <p className="mt-2 text-xs leading-5 text-neutral-500">Até três PDFs, com um máximo de 2 MB por ficheiro e de 2 MB no conjunto.</p>
    {uploading ? <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg bg-neutral-50 px-3 py-2"><p role="status" className="flex min-w-0 flex-1 items-center gap-2 text-xs text-neutral-600"><Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" /><span className="break-words">A carregar {uploadName}…</span></p><button type="button" className={smallButton} onClick={cancel}><X className="h-3.5 w-3.5" aria-hidden="true" />Cancelar carregamento</button></div> : null}
    {message || error ? <p id={errorId} role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs leading-5 text-red-800">{message || error}</p> : null}
  </div>;
}
