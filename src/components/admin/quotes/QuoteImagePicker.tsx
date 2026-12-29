"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { Check, ImageOff, Images, Loader2, Trash2, Upload, X } from "lucide-react";
import type { QuoteActionResult, QuoteCatalogImages, QuoteImage } from "@/lib/admin-quotes/types";
import { quoteFieldClass } from "./QuoteUi";

const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const UPLOAD_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const buttonClass = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs font-medium text-neutral-700 transition hover:border-neutral-400 disabled:cursor-not-allowed disabled:opacity-50";

async function imageRequest<T>(url: string, options: RequestInit, signal: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...options, credentials: "same-origin", cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(40_000)]),
    });
  } catch (cause) {
    if (signal.aborted) throw cause;
    throw new Error("Não foi possível carregar a imagem. Verifique a ligação e tente novamente.");
  }
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("Não foi possível carregar a imagem. Confirme a sessão e tente novamente.");
  }
  let result: QuoteActionResult<T>;
  try { result = await response.json() as QuoteActionResult<T>; }
  catch { throw new Error("Não foi possível confirmar a imagem recebida. Tente novamente."); }
  if (!result || typeof result !== "object" || typeof result.ok !== "boolean") {
    throw new Error("Não foi possível confirmar a imagem recebida. Tente novamente.");
  }
  if (!response.ok || !result.ok) {
    throw new Error(!result.ok && result.error ? result.error : "Não foi possível guardar a imagem. Tente novamente.");
  }
  return result.data;
}

export function requestCatalogQuoteImage(productId: string, variantId: string | null, signal: AbortSignal, assetId?: string): Promise<QuoteImage | null> {
  return imageRequest<QuoteImage | null>("/api/admin/orcamentos/imagens", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ productId, variantId, ...(assetId ? { assetId } : {}) }),
  }, signal);
}

export function QuoteImagePreview({ src, alt, compact = false }: { src: string; alt: string; compact?: boolean }) {
  const [unavailable, setUnavailable] = useState(false);
  return <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-lg border border-neutral-200 bg-white ${compact ? "h-12 w-12" : "h-24 w-24"}`}>
    {unavailable
      ? <span className="flex flex-col items-center gap-1 p-1 text-center text-[10px] leading-3 text-neutral-400" role="img" aria-label="Imagem indisponível"><ImageOff className="h-5 w-5" aria-hidden="true" />{!compact ? "Imagem indisponível" : null}</span>
      : <Image src={src} alt={alt} width={200} height={200} unoptimized className="h-full w-full object-contain p-1" onError={() => setUnavailable(true)} />}
  </span>;
}

type Props = {
  id: string;
  name: string;
  productId: string | null;
  variantId: string | null;
  image?: QuoteImage | null;
  disabled: boolean;
  warning?: string;
  error?: string;
  onChange: (image: QuoteImage | null) => void;
  onBusyChange: (busy: boolean) => void;
};

export default function QuoteImagePicker({ id, name, productId, variantId, image, disabled, warning, error, onChange, onBusyChange }: Props) {
  const [busy, setBusy] = useState<"catalog" | "save" | "upload" | null>(null);
  const [message, setMessage] = useState("");
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [gallery, setGallery] = useState<QuoteCatalogImages | null>(null);
  const request = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => () => { request.current?.abort(); onBusyChange(false); }, [onBusyChange]);

  function begin(operation: NonNullable<typeof busy>) {
    if (disabled || request.current) return null;
    const controller = new AbortController();
    request.current = controller;
    onBusyChange(true);
    setBusy(operation); setMessage("");
    return controller;
  }
  function finish(controller: AbortController) {
    if (request.current !== controller) return;
    request.current = null;
    onBusyChange(false);
    setBusy(null);
  }
  function fail(controller: AbortController, cause: unknown) {
    if (controller.signal.aborted || request.current !== controller) return;
    setMessage(cause instanceof Error && cause.name !== "TimeoutError" ? cause.message : "A imagem demorou demasiado a responder. Tente novamente.");
  }
  function closeGallery() {
    if (request.current) {
      request.current.abort(); request.current = null; setBusy(null);
      onBusyChange(false);
    }
    setGalleryOpen(false);
  }

  async function loadGallery() {
    if (!productId) return;
    const controller = begin("catalog");
    if (!controller) return;
    setGalleryOpen(true); setGallery(null);
    try {
      const params = new URLSearchParams({ productId });
      if (variantId) params.set("variantId", variantId);
      const data = await imageRequest<QuoteCatalogImages>(`/api/admin/orcamentos/imagens/catalogo?${params}`, {}, controller.signal);
      if (!controller.signal.aborted && request.current === controller) setGallery(data);
    } catch (cause) { fail(controller, cause); }
    finally { finish(controller); }
  }

  async function chooseCatalogImage(assetId?: string) {
    if (!productId) return;
    const controller = begin("save");
    if (!controller) return;
    try {
      const chosen = await requestCatalogQuoteImage(productId, variantId, controller.signal, assetId);
      if (controller.signal.aborted || request.current !== controller) return;
      if (chosen) { onChange(chosen); setGalleryOpen(false); }
      else setMessage("Não existe uma fotografia recomendada para esta seleção. Escolha uma imagem do catálogo ou carregue um ficheiro.");
    } catch (cause) { fail(controller, cause); }
    finally { finish(controller); }
  }

  async function upload(file: File) {
    if (!UPLOAD_TYPES.has(file.type)) { setMessage("Escolha uma imagem JPG, PNG ou WebP."); return; }
    if (!file.size || file.size > MAX_UPLOAD_BYTES) { setMessage("A imagem deve ter até 4 MB e não pode estar vazia."); return; }
    const controller = begin("upload");
    if (!controller) return;
    try {
      const body = new FormData();
      body.append("file", file); body.append("alt", name.slice(0, 240) || "Imagem do artigo");
      const uploaded = await imageRequest<QuoteImage | null>("/api/admin/orcamentos/imagens", { method: "POST", body }, controller.signal);
      if (controller.signal.aborted || request.current !== controller) return;
      if (!uploaded) throw new Error("Não foi possível guardar a imagem. Tente novamente.");
      onChange(uploaded); setGalleryOpen(false);
    } catch (cause) { fail(controller, cause); }
    finally { finish(controller); }
  }

  const controlsDisabled = disabled || busy !== null;
  return <section id={id} tabIndex={-1} aria-labelledby={`${id}-title`} aria-busy={busy !== null} className="rounded-xl border border-neutral-200 bg-neutral-50/60 p-3 sm:p-4">
    <div className="flex flex-wrap items-start gap-3">
      {image ? <QuoteImagePreview key={image.id} src={`/api/admin/orcamentos/imagens/${image.id}`} alt={image.alt || name || "Imagem do artigo"} /> : null}
      <div className="min-w-0 flex-1">
        <h4 id={`${id}-title`} className="text-xs font-semibold text-neutral-700">Imagem do artigo <span className="font-normal text-neutral-400">· opcional</span></h4>
        <p className="mt-1 text-xs leading-5 text-neutral-500">{image ? "Esta miniatura será incluída no PDF." : "Adicione uma fotografia para ajudar o cliente a identificar o artigo."}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {productId && !image ? <button type="button" className={buttonClass} disabled={controlsDisabled} onClick={() => void chooseCatalogImage()}><Images className="h-3.5 w-3.5" aria-hidden="true" />Usar imagem do catálogo</button> : null}
          {productId ? <button type="button" className={buttonClass} disabled={controlsDisabled} onClick={() => void loadGallery()}><Images className="h-3.5 w-3.5" aria-hidden="true" />Escolher no catálogo</button> : null}
          <button type="button" className={buttonClass} disabled={controlsDisabled} onClick={() => fileInput.current?.click()}><Upload className="h-3.5 w-3.5" aria-hidden="true" />{image ? "Substituir imagem" : "Carregar imagem"}</button>
          {image ? <button type="button" className={`${buttonClass} hover:border-red-300 hover:text-red-700`} disabled={controlsDisabled} onClick={() => { setMessage(""); setGalleryOpen(false); onChange(null); }}><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />Remover imagem</button> : null}
        </div>
        <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" className="hidden" disabled={controlsDisabled} aria-label={`Carregar imagem de ${name || "artigo"}`} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void upload(file); }} />
        <p className="mt-2 text-[11px] leading-5 text-neutral-400">JPG, PNG ou WebP até 4 MB.</p>
      </div>
    </div>
    {image ? <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_230px]">
      <div><label htmlFor={`${id}-alt`} className="mb-1.5 block text-xs font-medium text-neutral-600">Descrição da imagem</label><input id={`${id}-alt`} value={image.alt} maxLength={240} disabled={controlsDisabled} onChange={(event) => onChange({ ...image, alt: event.target.value })} className={quoteFieldClass} /></div>
      <div><label htmlFor={`${id}-kind`} className="mb-1.5 block text-xs font-medium text-neutral-600">Tipo de imagem</label><select id={`${id}-kind`} value={image.kind} disabled={controlsDisabled} onChange={(event) => onChange({ ...image, kind: event.target.value === "mockup" ? "mockup" : "product" })} className={quoteFieldClass}><option value="product">Fotografia do artigo</option><option value="mockup">Simulação de personalização</option></select></div>
    </div> : null}
    {image?.kind === "mockup" ? <p className="mt-2 text-xs leading-5 text-neutral-500">A legenda «Simulação de personalização» será incluída no PDF.</p> : null}
    {busy ? <p role="status" className="mt-3 flex items-center gap-2 text-xs text-neutral-600"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{busy === "catalog" ? "A carregar as fotografias…" : busy === "upload" ? "A carregar a imagem…" : "A preparar a miniatura…"}</p> : null}
    {message || error ? <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs leading-5 text-red-800">{message || error}</p> : null}
    {warning && !image && !message ? <p role="status" className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">{warning}</p> : null}
    {galleryOpen ? <div className="mt-4 border-t border-neutral-200 pt-3">
      <div className="flex items-center justify-between gap-3"><h5 className="text-xs font-semibold text-neutral-700">Fotografias do catálogo</h5><button type="button" className="flex min-h-9 min-w-9 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-200/50" onClick={closeGallery} aria-label="Fechar seleção de fotografias"><X className="h-4 w-4" aria-hidden="true" /></button></div>
      {gallery?.images.length ? <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {gallery.images.map((option, index) => <button key={option.id} type="button" disabled={controlsDisabled} onClick={() => void chooseCatalogImage(option.id)} className="flex flex-col items-center rounded-xl border border-neutral-200 bg-white p-2 text-center transition hover:border-orange-400 focus-visible:outline-2 focus-visible:outline-orange-500 disabled:cursor-not-allowed disabled:opacity-50" aria-label={`Usar fotografia ${index + 1}: ${option.alt}`}>
          <QuoteImagePreview key={option.url} src={option.url} alt={option.alt || `Fotografia ${index + 1}`} />
          <span className="mt-2 block text-[11px] leading-4 text-neutral-600">{option.matchesVariant ? "Variante escolhida" : "Imagem geral · confirmar cor"}</span>
          {option.id === gallery.recommendedId ? <span className="mt-1 flex items-center gap-1 text-[10px] font-medium text-orange-700"><Check className="h-3 w-3" aria-hidden="true" />Recomendada</span> : null}
        </button>)}
      </div> : gallery ? <p className="mt-2 text-xs leading-5 text-neutral-500">Não existem fotografias disponíveis para esta seleção. Pode carregar uma imagem.</p> : null}
    </div> : null}
  </section>;
}
