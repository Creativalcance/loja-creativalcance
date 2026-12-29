"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, PackageSearch, Plus, Search } from "lucide-react";
import { searchQuoteCatalogAction } from "@/lib/admin-quotes/actions";
import { createEmptyQuoteItem } from "@/lib/admin-quotes/model";
import type { QuoteCatalogProduct, QuoteItem } from "@/lib/admin-quotes/types";
import QuoteDecimalInput from "./QuoteDecimalInput";
import QuoteDialog from "./QuoteDialog";
import { requestCatalogQuoteImage } from "./QuoteImagePicker";
import { formatQuoteQuantity, formatQuoteUnitPrice, quoteButtonClass, quoteFieldClass, quotePrimaryButtonClass } from "./QuoteUi";

function applicablePrice(product: QuoteCatalogProduct, quantity: number, variantId: string): number | null {
  const matching = product.priceTiers.filter((tier) =>
    (!tier.variantId || tier.variantId === variantId) && quantity >= tier.quantityMin && (tier.quantityMax === null || quantity <= tier.quantityMax));
  matching.sort((a, b) => Number(Boolean(b.variantId)) - Number(Boolean(a.variantId)) || b.quantityMin - a.quantityMin);
  // unitPriceNet is only a fallback when no tier data was supplied. Otherwise a
  // gap in the tiers must remain unpriced, rather than importing a different tier.
  return matching[0]?.unitPriceNet ?? (product.priceTiers.length === 0 ? product.unitPriceNet : null);
}

function CatalogProductCard({ product, initialQuantity, onAdd }: {
  product: QuoteCatalogProduct; initialQuantity: number; onAdd: (item: QuoteItem, imageWarning?: string) => void;
}) {
  const [quantity, setQuantity] = useState(Math.max(initialQuantity, product.minQuantity || 1));
  const [variantId, setVariantId] = useState(product.variants.length === 1 ? product.variants[0].id : "");
  const [adding, setAdding] = useState(false);
  const imageRequest = useRef<AbortController | null>(null);
  useEffect(() => () => { imageRequest.current?.abort(); imageRequest.current = null; }, []);
  const unitPrice = applicablePrice(product, quantity, variantId);
  const selectedVariant = product.variants.find((variant) => variant.id === variantId);
  const tiers = product.priceTiers.filter((tier) => !tier.variantId || tier.variantId === variantId);
  const minimum = Math.max(1, product.minQuantity || 1);
  const quantityValid = quantity >= minimum && quantity <= 1_000_000 && Math.abs(quantity - Number(quantity.toFixed(3))) < 1e-10;

  async function add() {
    if (!quantityValid || imageRequest.current) return;
    const item: QuoteItem = {
      ...createEmptyQuoteItem(), productId: product.productId, variantId: variantId || null,
      reference: selectedVariant?.reference || product.reference,
      name: selectedVariant ? `${product.name} — ${selectedVariant.label}`.slice(0, 240) : product.name.slice(0, 240),
      description: product.description.slice(0, 3000), quantity, unitPrice: unitPrice ?? 0,
    };
    const controller = new AbortController();
    imageRequest.current = controller; setAdding(true);
    let warning = "";
    try {
      item.image = await requestCatalogQuoteImage(product.productId, variantId || null, controller.signal);
      if (!item.image) warning = "Artigo adicionado sem miniatura: não existe uma fotografia recomendada para esta seleção. Pode escolher uma imagem do catálogo ou carregar um ficheiro.";
    } catch (cause) {
      if (controller.signal.aborted) return;
      warning = `Artigo adicionado sem miniatura. ${cause instanceof Error ? cause.message : "Não foi possível carregar a fotografia."} Pode voltar a tentar nos controlos da imagem.`;
    } finally {
      if (imageRequest.current === controller) { imageRequest.current = null; setAdding(false); }
    }
    if (!controller.signal.aborted) onAdd(item, warning || undefined);
  }

  return <article className="rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5">
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <p className="text-xs font-medium text-neutral-500">{product.reference || "Sem referência"}</p>
        <h3 className="mt-1 break-words text-base font-semibold text-neutral-950">{product.name}</h3>
      </div>
      <div className="shrink-0 text-right">
        <p className="text-base font-semibold tabular-nums text-neutral-950">{unitPrice === null ? "Por definir" : formatQuoteUnitPrice(unitPrice)}</p>
        <p className="mt-0.5 text-xs text-neutral-500">por unidade, sem IVA</p>
      </div>
    </div>
    {product.description ? <p className="mt-2 line-clamp-2 text-sm leading-6 text-neutral-500">{product.description}</p> : null}
    <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_140px]">
      <div>
        <label htmlFor={`catalog-variant-${product.productId}`} className="mb-1.5 block text-xs font-medium text-neutral-600">Variante / cor / tamanho</label>
        <select id={`catalog-variant-${product.productId}`} value={variantId} disabled={adding} onChange={(event) => { if (!imageRequest.current) setVariantId(event.target.value); }} className={quoteFieldClass}>
          <option value="">{product.variants.length ? "A definir no orçamento" : "Sem variantes disponíveis"}</option>
          {product.variants.map((variant) => <option key={variant.id} value={variant.id}>{variant.label}{variant.reference ? ` · ${variant.reference}` : ""}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor={`catalog-qty-${product.productId}`} className="mb-1.5 block text-xs font-medium text-neutral-600">Quantidade</label>
        <QuoteDecimalInput id={`catalog-qty-${product.productId}`} value={quantity} disabled={adding} onChange={(value) => { if (!imageRequest.current) setQuantity(value); }} decimals={3} aria-invalid={!quantityValid} />
        {!quantityValid ? <p className="mt-1 text-xs text-red-700">Mínimo: {formatQuoteQuantity(minimum)}. Use até três casas decimais.</p> : minimum > 1 ? <p className="mt-1 text-xs text-neutral-500">Mínimo: {formatQuoteQuantity(minimum)}</p> : null}
      </div>
    </div>
    {tiers.length ? <details className="mt-3 text-sm">
      <summary className="cursor-pointer py-1 font-medium text-neutral-600 hover:text-neutral-950">Consultar escalões de preço ({tiers.length})</summary>
      <div className="mt-2 max-h-44 overflow-y-auto rounded-lg border border-neutral-200">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-neutral-50 text-neutral-500"><tr><th className="px-3 py-2 font-medium">Quantidade</th><th className="px-3 py-2 font-medium">Aplicação</th><th className="px-3 py-2 text-right font-medium">Un. s/ IVA</th></tr></thead>
          <tbody>{tiers.map((tier, index) => <tr key={`${tier.variantId}-${tier.quantityMin}-${index}`} className="border-t border-neutral-100">
            <td className="px-3 py-2 tabular-nums">{formatQuoteQuantity(tier.quantityMin)}{tier.quantityMax === null ? "+" : `–${formatQuoteQuantity(tier.quantityMax)}`}</td>
            <td className="px-3 py-2 text-neutral-500">{tier.variantId ? "Variante escolhida" : "Geral"}</td>
            <td className="px-3 py-2 text-right tabular-nums">{formatQuoteUnitPrice(tier.unitPriceNet)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </details> : null}
    {unitPrice === null ? <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">Sem preço disponível para esta seleção. O artigo será adicionado a 0 € para preencher o preço manualmente.</p> : null}
    <div className="mt-4 flex justify-end"><button type="button" onClick={() => void add()} disabled={!quantityValid || adding} className={quotePrimaryButtonClass}>{adding ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}{adding ? "A preparar artigo e imagem…" : "Adicionar ao orçamento"}</button></div>
  </article>;
}

export default function QuoteCatalogPicker({ open, onClose, onAdd }: { open: boolean; onClose: () => void; onAdd: (item: QuoteItem, imageWarning?: string) => void }) {
  const [query, setQuery] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [searchedQuantity, setSearchedQuantity] = useState(1);
  const [products, setProducts] = useState<QuoteCatalogProduct[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const activeRequest = useRef(0);

  async function search() {
    if (loading) return;
    if (query.trim().length < 2) { setError("Escreva pelo menos dois caracteres do nome ou da referência."); return; }
    if (quantity < 1 || quantity > 1_000_000) { setError("Indique uma quantidade entre 1 e 1 000 000."); return; }
    const request = ++activeRequest.current;
    setLoading(true); setError("");
    try {
      const result = await searchQuoteCatalogAction(query.trim(), quantity);
      if (request !== activeRequest.current) return;
      if (result.ok) { setProducts(result.data); setSearchedQuantity(quantity); }
      else { setError(result.error); setProducts(null); }
    } catch {
      if (request === activeRequest.current) setError("Não foi possível pesquisar o catálogo. Tente novamente.");
    } finally {
      if (request === activeRequest.current) setLoading(false);
    }
  }

  return <QuoteDialog open={open} onClose={onClose} title="Adicionar do catálogo" description="Escolha o artigo, a variante e a quantidade. Os dados e o preço ficam editáveis no orçamento.">
    <form onSubmit={(event) => { event.preventDefault(); void search(); }} className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_120px_auto]">
      <div>
        <label htmlFor="quote-catalog-search" className="mb-1.5 block text-sm font-medium text-neutral-700">Produto ou referência</label>
        <input id="quote-catalog-search" type="search" autoComplete="off" value={query} maxLength={120} disabled={loading} placeholder="Ex.: caneca, saco, referência…" className={quoteFieldClass} onChange={(event) => { setQuery(event.target.value); setProducts(null); setError(""); }} />
      </div>
      <div>
        <label htmlFor="quote-catalog-quantity" className="mb-1.5 block text-sm font-medium text-neutral-700">Quantidade</label>
        <QuoteDecimalInput id="quote-catalog-quantity" value={quantity} onChange={setQuantity} decimals={3} disabled={loading} />
      </div>
      <button type="submit" disabled={loading} className={quoteButtonClass}>{loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}{loading ? "A pesquisar…" : "Pesquisar"}</button>
    </form>
    {error ? <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p> : null}
    <div className="mt-5" aria-live="polite" aria-busy={loading}>
      {products === null && !loading ? <div className="rounded-2xl border border-dashed border-neutral-200 px-5 py-10 text-center">
        <PackageSearch className="mx-auto h-8 w-8 text-neutral-400" aria-hidden="true" />
        <p className="mt-3 text-sm text-neutral-600">Pesquise o catálogo para consultar as variantes e os preços por quantidade.</p>
      </div> : products?.length === 0 ? <p className="rounded-xl bg-neutral-50 p-5 text-sm leading-6 text-neutral-600">Não foram encontrados artigos. Tente outro nome ou feche esta janela para adicionar um artigo manual.</p> : <div className="space-y-4">
        {products?.map((product) => <CatalogProductCard key={`${product.productId}-${searchedQuantity}`} product={product} initialQuantity={searchedQuantity} onAdd={onAdd} />)}
      </div>}
    </div>
  </QuoteDialog>;
}
