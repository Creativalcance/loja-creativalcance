import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, ArrowRight, Archive, CheckCheck, ChevronLeft, ChevronRight, Download, FileText, Plus, Search, Send } from "lucide-react";
import { listQuotes } from "@/lib/admin-quotes/data";
import { formatQuoteMoney, isQuoteExpired } from "@/lib/admin-quotes/model";
import { QUOTE_STATUSES, QUOTE_STATUS_LABELS } from "@/lib/admin-quotes/types";
import { formatQuoteDate, QuoteStatusBadge } from "@/components/admin/quotes/QuoteUi";

export const dynamic = "force-dynamic";
export const metadata = { title: "Orçamentos | Administração 360 Merchandising" };

type SearchParams = Record<string, string | string[] | undefined>;
const first = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;

export default async function AdminQuotesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const search = await searchParams;
  const query = (first(search.q) || "").trim().slice(0, 120);
  const requestedStatus = first(search.status) || "";
  const status = [...QUOTE_STATUSES, "expired"].includes(requestedStatus) ? requestedStatus : "";
  const archived = first(search.archived) === "1";
  const pageNumber = Number.parseInt(first(search.page) || "1", 10);
  const page = Number.isFinite(pageNumber) && pageNumber > 0 ? Math.min(pageNumber, 100000) : 1;
  const result = await listQuotes({ q: query, status, archived, page });
  const totalPages = Math.max(1, Math.ceil(result.total / result.pageSize));
  const start = result.total === 0 ? 0 : (result.page - 1) * result.pageSize + 1;
  const end = Math.min(result.page * result.pageSize, result.total);

  function pageHref(nextPage: number, archiveView = archived) {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    if (status) params.set("status", status);
    if (archiveView) params.set("archived", "1");
    if (nextPage > 1) params.set("page", String(nextPage));
    return `/admin/orcamentos${params.size ? `?${params}` : ""}`;
  }

  if (result.page > totalPages) redirect(pageHref(totalPages));

  const filterClass = "min-h-11 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2.5 text-sm text-neutral-900 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/15";

  return <main className="min-h-screen bg-neutral-950 px-4 py-8 text-white sm:px-6 sm:py-10">
    <div className="mx-auto max-w-[1480px]">
      <Link href="/admin" className="inline-flex min-h-9 items-center gap-2 text-sm text-white/60 hover:text-white"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Administração</Link>
      <div className="mt-6 flex flex-wrap items-end justify-between gap-5">
        <div><p className="text-xs font-medium uppercase tracking-[0.18em] text-orange-300">Gestão comercial</p><h1 className="mt-2 text-4xl font-semibold tracking-tight">Orçamentos</h1><p className="mt-3 max-w-2xl text-sm leading-6 text-white/55">Prepare propostas, acompanhe os estados e consulte cada versão do PDF.</p></div>
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/pedidos-de-orcamento" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-white/20 px-4 py-2.5 text-sm font-medium text-white/80 transition hover:bg-white/10">Pedidos recebidos</Link>
          <Link href="/admin/orcamentos/novo" className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-orange-700"><Plus className="h-4 w-4" aria-hidden="true" />Novo orçamento</Link>
        </div>
      </div>

      <section aria-label="Indicadores dos orçamentos não arquivados" className="mt-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 sm:p-5"><p className="flex items-center gap-2 text-xs text-white/50"><FileText className="h-4 w-4" aria-hidden="true" />Rascunhos</p><p className="mt-3 text-3xl font-semibold tabular-nums">{result.stats.draft.toLocaleString("pt-PT")}</p></div>
        <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 sm:p-5"><p className="flex items-center gap-2 text-xs text-white/50"><Send className="h-4 w-4" aria-hidden="true" />Enviados</p><p className="mt-3 text-3xl font-semibold tabular-nums">{result.stats.sent.toLocaleString("pt-PT")}</p></div>
        <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 sm:p-5"><p className="flex items-center gap-2 text-xs text-white/50"><CheckCheck className="h-4 w-4" aria-hidden="true" />Aceites</p><p className="mt-3 text-3xl font-semibold tabular-nums">{result.stats.accepted.toLocaleString("pt-PT")}</p></div>
        <div className="rounded-2xl border border-orange-500/25 bg-orange-500/[0.08] p-4 sm:p-5"><p className="text-xs text-orange-200/75">Valor aceite com IVA</p><p className="mt-3 break-words text-2xl font-semibold tracking-tight tabular-nums text-orange-100 sm:text-3xl">{formatQuoteMoney(result.stats.acceptedGrossCents)}</p></div>
      </section>
      <p className="mt-2 text-xs leading-5 text-white/40">Indicadores globais dos orçamentos não arquivados. Enviados inclui os que já expiraram.</p>

      <section className="mt-7 overflow-hidden rounded-2xl border border-white/10 bg-white text-neutral-950 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 px-4 py-4 sm:px-6">
          <nav className="flex gap-1 rounded-xl bg-neutral-100 p-1" aria-label="Arquivo dos orçamentos">
            <Link href={pageHref(1, false)} aria-current={!archived ? "page" : undefined} className={`rounded-lg px-4 py-2 text-sm font-medium transition ${!archived ? "bg-white text-neutral-950 shadow-sm" : "text-neutral-500 hover:text-neutral-950"}`}>Ativos</Link>
            <Link href={pageHref(1, true)} aria-current={archived ? "page" : undefined} className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium transition ${archived ? "bg-white text-neutral-950 shadow-sm" : "text-neutral-500 hover:text-neutral-950"}`}><Archive className="h-3.5 w-3.5" aria-hidden="true" />Arquivados</Link>
          </nav>
          <p className="text-xs tabular-nums text-neutral-500">{result.total.toLocaleString("pt-PT")} {result.total === 1 ? "orçamento" : "orçamentos"}</p>
        </div>
        <form action="/admin/orcamentos" method="get" className="grid items-end gap-3 border-b border-neutral-200 bg-neutral-50/60 p-4 sm:grid-cols-[minmax(0,1fr)_180px_auto] sm:px-6">
          {archived ? <input type="hidden" name="archived" value="1" /> : null}
          <div><label htmlFor="quote-list-search" className="mb-1.5 block text-xs font-medium text-neutral-600">Pesquisar</label><input id="quote-list-search" name="q" type="search" defaultValue={query} maxLength={120} placeholder="Número, cliente, empresa ou título" className={filterClass} /></div>
          <div><label htmlFor="quote-list-status" className="mb-1.5 block text-xs font-medium text-neutral-600">Estado</label><select id="quote-list-status" name="status" defaultValue={status} className={filterClass}><option value="">Todos os estados</option>{QUOTE_STATUSES.map((value) => <option key={value} value={value}>{QUOTE_STATUS_LABELS[value]}</option>)}<option value="expired">Expirado</option></select></div>
          <button type="submit" className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-neutral-950 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-neutral-800"><Search className="h-4 w-4" aria-hidden="true" />Filtrar</button>
          {query || status ? <p className="text-xs text-neutral-500 sm:col-span-3">Filtros aplicados.{query ? <> Pesquisa: <span className="font-medium text-neutral-700">{query}</span>.</> : null} <Link href={archived ? "/admin/orcamentos?archived=1" : "/admin/orcamentos"} className="ml-1 font-semibold text-orange-700 underline-offset-2 hover:underline">Limpar filtros</Link></p> : null}
        </form>

        {result.quotes.length ? <>
          <div className="hidden overflow-x-auto md:block"><table className="w-full min-w-[880px] text-left text-sm"><thead className="border-b border-neutral-200 bg-neutral-50 text-xs text-neutral-500"><tr><th className="px-6 py-3.5 font-medium">Orçamento</th><th className="px-4 py-3.5 font-medium">Cliente</th><th className="px-4 py-3.5 font-medium">Datas</th><th className="px-4 py-3.5 font-medium">Estado</th><th className="px-4 py-3.5 text-right font-medium">Valor</th><th className="px-6 py-3.5 text-right font-medium"><span className="sr-only">Ações</span></th></tr></thead><tbody>
            {result.quotes.map((quote) => <tr key={quote.id} className="border-b border-neutral-100 transition last:border-0 hover:bg-orange-50/30">
              <td className="max-w-[250px] px-6 py-5"><Link href={`/admin/orcamentos/${quote.id}`} className="font-semibold text-neutral-950 underline-offset-4 hover:text-orange-700 hover:underline">{quote.number}</Link><p className="mt-1 truncate text-xs text-neutral-500" title={quote.title}>{quote.title}</p><p className="mt-1 text-[11px] text-neutral-400">Versão {quote.revision}</p></td>
              <td className="max-w-[250px] px-4 py-5"><p className="truncate font-medium" title={quote.customerName}>{quote.customerName || "Sem nome"}</p>{quote.customerEmail ? <p className="mt-1 truncate text-xs text-neutral-500" title={quote.customerEmail}>{quote.customerEmail}</p> : null}</td>
              <td className="whitespace-nowrap px-4 py-5 text-xs"><p className="text-neutral-600">{formatQuoteDate(quote.issueDate)}</p><p className={`mt-1 ${isQuoteExpired(quote) ? "font-medium text-amber-700" : "text-neutral-400"}`}>{quote.validUntil ? `Até ${formatQuoteDate(quote.validUntil)}` : "Validade por confirmar"}</p></td>
              <td className="px-4 py-5"><QuoteStatusBadge status={quote.status} expired={isQuoteExpired(quote)} /></td>
              <td className="whitespace-nowrap px-4 py-5 text-right tabular-nums"><p className="font-semibold">{formatQuoteMoney(quote.netCents)}<span className="ml-1 text-[10px] font-normal text-neutral-400">s/ IVA</span></p><p className="mt-1 text-xs text-neutral-500">{formatQuoteMoney(quote.grossCents)} c/ IVA</p></td>
              <td className="px-6 py-5"><div className="flex justify-end gap-1"><a href={`/api/admin/orcamentos/${quote.id}/pdf?revision=${quote.revision}`} className="flex h-10 w-10 items-center justify-center rounded-lg text-neutral-400 hover:bg-neutral-100 hover:text-neutral-800" aria-label={`Descarregar PDF do orçamento ${quote.number}`} title="Descarregar PDF"><Download className="h-4 w-4" aria-hidden="true" /></a><Link href={`/admin/orcamentos/${quote.id}`} className="flex h-10 w-10 items-center justify-center rounded-lg text-orange-700 hover:bg-orange-50" aria-label={`Abrir orçamento ${quote.number}`} title="Abrir orçamento"><ArrowRight className="h-4 w-4" aria-hidden="true" /></Link></div></td>
            </tr>)}
          </tbody></table></div>
          <div className="divide-y divide-neutral-200 md:hidden">{result.quotes.map((quote) => <article key={quote.id} className="p-4">
            <div className="flex items-start justify-between gap-3"><div className="min-w-0"><Link href={`/admin/orcamentos/${quote.id}`} className="text-sm font-semibold text-neutral-950">{quote.number}</Link><p className="mt-1 break-words text-xs text-neutral-500">{quote.title}</p></div><QuoteStatusBadge status={quote.status} expired={isQuoteExpired(quote)} /></div>
            <p className="mt-4 break-words text-sm font-medium">{quote.customerName || "Sem nome"}</p>
            <div className="mt-3 flex items-end justify-between gap-3"><div className="text-xs text-neutral-500"><p>{formatQuoteDate(quote.issueDate)} · v.{quote.revision}</p><p className={`mt-1 ${isQuoteExpired(quote) ? "text-amber-700" : ""}`}>{quote.validUntil ? `Válido até ${formatQuoteDate(quote.validUntil)}` : "Validade por confirmar"}</p></div><div className="text-right tabular-nums"><p className="text-base font-semibold">{formatQuoteMoney(quote.netCents)} <span className="text-[10px] font-normal text-neutral-500">s/ IVA</span></p><p className="mt-1 text-xs text-neutral-500">{formatQuoteMoney(quote.grossCents)} c/ IVA</p></div></div>
            <div className="mt-4 flex gap-2"><Link href={`/admin/orcamentos/${quote.id}`} className="inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-lg bg-neutral-100 px-3 py-2 text-xs font-semibold text-neutral-800">Abrir orçamento<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" /></Link><a href={`/api/admin/orcamentos/${quote.id}/pdf?revision=${quote.revision}`} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-neutral-200 px-3 py-2 text-xs font-semibold text-neutral-600"><Download className="h-3.5 w-3.5" aria-hidden="true" />PDF</a></div>
          </article>)}</div>
        </> : <div className="px-6 py-16 text-center"><FileText className="mx-auto h-10 w-10 text-neutral-300" aria-hidden="true" /><h2 className="mt-4 text-xl font-semibold">{query || status ? "Nenhum orçamento encontrado" : archived ? "Nenhum orçamento arquivado" : "Crie o primeiro orçamento"}</h2><p className="mx-auto mt-3 max-w-md text-sm leading-6 text-neutral-500">{query || status ? "Ajuste a pesquisa ou o estado para consultar outros orçamentos." : archived ? "Os documentos arquivados ficam disponíveis nesta vista, com o respetivo histórico." : "Introduza os dados do cliente, adicione artigos e prepare uma proposta em PDF."}</p>{!archived && !query && !status ? <Link href="/admin/orcamentos/novo" className="mt-6 inline-flex min-h-11 items-center gap-2 rounded-xl bg-orange-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-orange-700"><Plus className="h-4 w-4" aria-hidden="true" />Novo orçamento</Link> : null}</div>}

        {result.total > 0 ? <div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 bg-neutral-50/60 px-4 py-4 sm:px-6"><p className="text-xs tabular-nums text-neutral-500">{start}–{end} de {result.total.toLocaleString("pt-PT")} · Página {result.page} de {totalPages}</p><nav aria-label="Páginas de orçamentos" className="flex gap-2">{result.page > 1 ? <Link href={pageHref(result.page - 1)} className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-neutral-200 bg-white px-3 text-xs font-semibold text-neutral-700 hover:border-neutral-400"><ChevronLeft className="h-4 w-4" aria-hidden="true" />Anterior</Link> : <span aria-disabled="true" className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-neutral-200 px-3 text-xs text-neutral-400"><ChevronLeft className="h-4 w-4" aria-hidden="true" />Anterior</span>}{result.page < totalPages ? <Link href={pageHref(result.page + 1)} className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-neutral-200 bg-white px-3 text-xs font-semibold text-neutral-700 hover:border-neutral-400">Seguinte<ChevronRight className="h-4 w-4" aria-hidden="true" /></Link> : <span aria-disabled="true" className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-neutral-200 px-3 text-xs text-neutral-400">Seguinte<ChevronRight className="h-4 w-4" aria-hidden="true" /></span>}</nav></div> : null}
      </section>
    </div>
  </main>;
}
