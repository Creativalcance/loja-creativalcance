import Link from "next/link";
import { ArrowLeft, FileSearch } from "lucide-react";

export default function QuoteNotFound() {
  return <main className="min-h-screen bg-neutral-950 px-5 py-16 text-white"><div className="mx-auto max-w-lg rounded-2xl border border-white/10 bg-white/[0.04] p-8"><FileSearch className="h-8 w-8 text-orange-400" aria-hidden="true" /><h1 className="mt-5 text-2xl font-semibold">Orçamento não encontrado</h1><p className="mt-4 text-sm leading-7 text-white/60">O documento ou pedido de origem não está disponível. Consulte a lista para abrir outro orçamento.</p><Link href="/admin/orcamentos" className="mt-6 inline-flex min-h-11 items-center gap-2 rounded-xl bg-orange-600 px-4 py-2 text-sm font-semibold hover:bg-orange-700"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Voltar aos orçamentos</Link></div></main>;
}
