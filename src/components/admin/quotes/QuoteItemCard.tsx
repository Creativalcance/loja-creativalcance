"use client";

import { useCallback, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, Copy, Trash2 } from "lucide-react";
import { formatQuoteMoney, getQuoteUnitPrices } from "@/lib/admin-quotes/model";
import type { QuoteItem, QuoteLineTotals } from "@/lib/admin-quotes/types";
import QuoteDecimalInput from "./QuoteDecimalInput";
import QuoteImagePicker, { QuoteImagePreview } from "./QuoteImagePicker";
import { formatQuoteQuantity, QuoteField, quoteFieldClass, quoteFieldId, quoteFieldProps } from "./QuoteUi";

type Props = {
  item: QuoteItem; index: number; count: number; totals?: QuoteLineTotals;
  errors: Record<string, string>; disabled: boolean; initiallyOpen: boolean;
  imageWarning?: string; onImageBusyChange: (itemId: string, busy: boolean) => void;
  onChange: (patch: Partial<QuoteItem>) => void;
  onMove: (direction: -1 | 1) => void; onDuplicate: () => void; onDelete: () => void;
};

export default function QuoteItemCard({ item, index, count, totals, errors, disabled, initiallyOpen, imageWarning, onImageBusyChange, onChange, onMove, onDuplicate, onDelete }: Props) {
  const [open, setOpen] = useState(initiallyOpen);
  const imageBusyChange = useCallback((busy: boolean) => onImageBusyChange(item.id, busy), [item.id, onImageBusyChange]);
  const path = (key: string) => `items.${index}.${key}`;
  const error = (key: string) => errors[path(key)];
  const props = (key: string) => quoteFieldProps(path(key), error(key));
  let unitNet: number | null = item.priceIncludesVat ? null : item.unitPrice;
  let unitGross: number | null = item.priceIncludesVat ? item.unitPrice : null;
  try { const prices = getQuoteUnitPrices(item); unitNet = prices.net; unitGross = prices.gross; } catch { /* Invalid input is reported by the editor without replacing the entered price. */ }
  const hasError = Object.keys(errors).some((key) => key.startsWith(`items.${index}.`));
  const iconButton = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-2.5 text-xs font-medium text-neutral-600 transition hover:border-neutral-400 hover:text-neutral-950 disabled:pointer-events-none disabled:opacity-35";

  return <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} className={`group overflow-hidden rounded-xl border ${hasError ? "border-red-300" : "border-neutral-200"} bg-white`}>
    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3 bg-neutral-50/80 px-4 py-4 marker:hidden [&::-webkit-details-marker]:hidden">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-neutral-200 bg-white text-xs font-semibold text-neutral-500">{index + 1}</span>
      {item.image ? <QuoteImagePreview key={item.image.id} compact src={`/api/admin/orcamentos/imagens/${item.image.id}`} alt={item.image.alt || item.name || "Imagem do artigo"} /> : null}
      <span className="min-w-0 flex-1">
        <span className="block break-words text-sm font-semibold text-neutral-900">{item.name || "Artigo sem designação"}</span>
        <span className="mt-1 block text-xs text-neutral-500">{item.reference ? `${item.reference} · ` : ""}{formatQuoteQuantity(item.quantity)} {item.unit || "un."}{item.productId ? " · Catálogo" : " · Manual"}</span>
      </span>
      <span className="order-5 ml-auto basis-full text-right tabular-nums sm:order-none sm:basis-auto">
        <span className="block text-sm font-semibold text-neutral-950">{totals ? formatQuoteMoney(totals.netCents) : "—"}<span className="ml-1 text-[11px] font-normal text-neutral-500">s/ IVA</span></span>
        <span className="mt-0.5 block text-xs text-neutral-500">{totals ? `${formatQuoteMoney(totals.grossCents)} c/ IVA` : "Verificar valores"}</span>
      </span>
      <ChevronDown className="order-4 h-4 w-4 shrink-0 text-neutral-400 transition group-open:rotate-180 sm:order-none" aria-hidden="true" />
    </summary>
    <div className="space-y-4 border-t border-neutral-200 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-neutral-500">Artigo {index + 1} de {count}</p>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={iconButton} onClick={() => onMove(-1)} disabled={disabled || index === 0} title="Mover artigo para cima" aria-label={`Mover artigo ${index + 1} para cima`}><ArrowUp className="h-3.5 w-3.5" /></button>
          <button type="button" className={iconButton} onClick={() => onMove(1)} disabled={disabled || index === count - 1} title="Mover artigo para baixo" aria-label={`Mover artigo ${index + 1} para baixo`}><ArrowDown className="h-3.5 w-3.5" /></button>
          <button type="button" className={iconButton} onClick={onDuplicate} disabled={disabled || count >= 100}><Copy className="h-3.5 w-3.5" aria-hidden="true" />Duplicar</button>
          <button type="button" className={`${iconButton} hover:border-red-300 hover:text-red-700`} onClick={onDelete} disabled={disabled}><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />Remover</button>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-[160px_minmax(0,1fr)]">
        <QuoteField label="Referência" path={path("reference")} error={error("reference")}><input {...props("reference")} value={item.reference} onChange={(event) => onChange({ reference: event.target.value })} maxLength={100} className={quoteFieldClass} /></QuoteField>
        <QuoteField label="Designação" path={path("name")} error={error("name")} required><input {...props("name")} value={item.name} onChange={(event) => onChange({ name: event.target.value })} maxLength={240} placeholder="Nome do produto ou serviço" className={quoteFieldClass} /></QuoteField>
      </div>
      <QuoteImagePicker key={`${item.id}:${item.productId ?? "manual"}:${item.variantId ?? ""}`} id={quoteFieldId(path("image"))} name={item.name} productId={item.productId} variantId={item.variantId} image={item.image} disabled={disabled} warning={imageWarning} error={error("image") || error("image.id") || error("image.alt") || error("image.kind")} onChange={(image) => onChange({ image })} onBusyChange={imageBusyChange} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <QuoteField label="Quantidade" path={path("quantity")} error={error("quantity")} required><QuoteDecimalInput {...props("quantity")} value={item.quantity} onChange={(quantity) => onChange({ quantity })} decimals={3} /></QuoteField>
        <QuoteField label="Unidade" path={path("unit")} error={error("unit")} required><input {...props("unit")} value={item.unit} onChange={(event) => onChange({ unit: event.target.value })} maxLength={20} list="quote-units" className={quoteFieldClass} /></QuoteField>
        <QuoteField label="Preço un. s/ IVA" path={path("unitPrice")} error={error("unitPrice")} hint={!item.priceIncludesVat ? "Base do cálculo" : undefined}>
          <QuoteDecimalInput {...props("unitPrice")} value={unitNet} onChange={(unitPrice) => onChange({ unitPrice, priceIncludesVat: false })} decimals={6} className={!item.priceIncludesVat ? "border-orange-300" : ""} />
        </QuoteField>
        <QuoteField label="Preço un. c/ IVA" path={path("unitGross")} error={error("unitGross")} hint={item.priceIncludesVat ? "Base do cálculo" : undefined}>
          <QuoteDecimalInput {...props("unitGross")} value={unitGross} onChange={(unitPrice) => onChange({ unitPrice, priceIncludesVat: true })} decimals={6} className={item.priceIncludesVat ? "border-orange-300" : ""} />
        </QuoteField>
        <QuoteField label="IVA (%)" path={path("vatRate")} error={error("vatRate")}><QuoteDecimalInput {...props("vatRate")} value={item.vatRate} onChange={(vatRate) => onChange({ vatRate })} list="quote-vat-rates" /></QuoteField>
        <QuoteField label="Desconto (%)" path={path("discountPercent")} error={error("discountPercent")}><QuoteDecimalInput {...props("discountPercent")} value={item.discountPercent} onChange={(discountPercent) => onChange({ discountPercent })} /></QuoteField>
      </div>
      {item.vatRate === 0 ? <QuoteField label="Motivo da aplicação de IVA a 0%" path={path("vatExemptionReason")} error={error("vatExemptionReason")} required hint="Indique o motivo aplicável a este artigo. Será incluído no PDF.">
        <input {...props("vatExemptionReason")} value={item.vatExemptionReason} onChange={(event) => onChange({ vatExemptionReason: event.target.value })} maxLength={300} className={quoteFieldClass} />
      </QuoteField> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <QuoteField label="Descrição completa" path={path("description")} error={error("description")}><textarea {...props("description")} value={item.description} onChange={(event) => onChange({ description: event.target.value })} rows={3} maxLength={3000} placeholder="Material, dimensões, características…" className={`${quoteFieldClass} resize-y`} /></QuoteField>
        <QuoteField label="Personalização do artigo" path={path("personalization")} error={error("personalization")}><textarea {...props("personalization")} value={item.personalization} onChange={(event) => onChange({ personalization: event.target.value })} rows={3} maxLength={2000} placeholder="Técnica, posição, cores, dimensões de impressão…" className={`${quoteFieldClass} resize-y`} /></QuoteField>
      </div>
      <div className="flex flex-wrap justify-end gap-x-5 gap-y-1 border-t border-neutral-100 pt-3 text-xs tabular-nums text-neutral-500">
        {totals && (totals.lineDiscountCents || totals.documentDiscountCents) ? <span>Descontos s/ IVA: {formatQuoteMoney(totals.lineDiscountCents + totals.documentDiscountCents)}</span> : null}
        <span>IVA: {totals ? formatQuoteMoney(totals.vatCents) : "—"}</span>
        <span className="font-semibold text-neutral-800">Total do artigo c/ IVA: {totals ? formatQuoteMoney(totals.grossCents) : "—"}</span>
      </div>
    </div>
  </details>;
}
