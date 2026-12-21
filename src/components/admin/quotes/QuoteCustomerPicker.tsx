"use client";

import { useRef, useState } from "react";
import { Building2, Loader2, Search, UserRound } from "lucide-react";
import { searchQuoteCustomersAction } from "@/lib/admin-quotes/actions";
import type { QuoteCustomerOption } from "@/lib/admin-quotes/types";
import { quoteButtonClass, quoteFieldClass } from "./QuoteUi";

export default function QuoteCustomerPicker({ onSelect, disabled }: { onSelect: (option: QuoteCustomerOption) => void; disabled?: boolean }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<QuoteCustomerOption[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const activeRequest = useRef(0);

  async function search() {
    if (loading || disabled) return;
    if (query.trim().length < 2) { setError("Escreva pelo menos dois caracteres para pesquisar."); return; }
    const request = ++activeRequest.current;
    setLoading(true);
    setError("");
    try {
      const result = await searchQuoteCustomersAction(query.trim());
      if (request !== activeRequest.current) return;
      if (result.ok) setResults(result.data);
      else { setResults(null); setError(result.error); }
    } catch {
      if (request === activeRequest.current) setError("Não foi possível pesquisar os clientes. Tente novamente.");
    } finally {
      if (request === activeRequest.current) setLoading(false);
    }
  }

  return <div className="rounded-xl border border-orange-200 bg-orange-50/40 p-4">
    <label htmlFor="quote-customer-search" className="mb-2 block text-sm font-medium text-neutral-800">Pesquisar clientes registados</label>
    <div className="flex flex-col gap-2 sm:flex-row">
      <input id="quote-customer-search" type="search" value={query} disabled={disabled || loading} maxLength={100} placeholder="Nome, empresa, e-mail ou NIF" className={quoteFieldClass}
        onChange={(event) => { setQuery(event.target.value); setResults(null); setError(""); }}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void search(); } }} />
      <button type="button" className={`${quoteButtonClass} shrink-0`} disabled={disabled || loading} onClick={() => void search()}>
        {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}
        {loading ? "A pesquisar…" : "Pesquisar"}
      </button>
    </div>
    {error ? <p role="alert" className="mt-3 text-sm text-red-700">{error}</p> : null}
    {results ? <div aria-live="polite" className="mt-3">
      {results.length === 0 ? <p className="text-sm leading-6 text-neutral-600">Não foram encontrados clientes. Pode preencher os dados manualmente.</p> : <ul className="max-h-64 space-y-2 overflow-y-auto">
        {results.map((option) => <li key={option.id}>
          <button type="button" disabled={disabled} onClick={() => onSelect(option)} className="flex w-full items-start gap-3 rounded-xl border border-neutral-200 bg-white p-3 text-left transition hover:border-orange-400 focus-visible:outline-2 focus-visible:outline-orange-500">
            {option.customer.company ? <Building2 className="mt-0.5 h-5 w-5 shrink-0 text-orange-600" aria-hidden="true" /> : <UserRound className="mt-0.5 h-5 w-5 shrink-0 text-orange-600" aria-hidden="true" />}
            <span className="min-w-0 flex-1">
              <span className="block break-words text-sm font-semibold text-neutral-950">{option.customer.company || option.customer.name}</span>
              {option.customer.company && option.customer.name ? <span className="mt-0.5 block text-xs text-neutral-600">{option.customer.name}</span> : null}
              <span className="mt-1 block break-all text-xs text-neutral-500">{[option.customer.email, option.customer.taxId ? `NIF ${option.customer.taxId}` : ""].filter(Boolean).join(" · ") || "Sem e-mail registado"}</span>
            </span>
            <span className="shrink-0 text-xs font-semibold text-orange-700">Selecionar</span>
          </button>
        </li>)}
      </ul>}
    </div> : null}
  </div>;
}
