"use client";

import Link from "next/link";
import { AlertCircle, RefreshCw } from "lucide-react";

export default function QuoteError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <main className="min-h-screen bg-neutral-950 px-5 py-16 text-white"><div className="mx-auto max-w-lg rounded-2xl border border-white/10 bg-white/[0.04] p-8"><AlertCircle className="h-8 w-8 text-orange-400" aria-hidden="true" /><h1 className="mt-5 text-2xl font-semibold">Não foi possível carregar os orçamentos</h1><p className="mt-4 text-sm leading-7 text-white/60">A ligação à área de orçamentos falhou. Tente novamente. Se a sessão tiver terminado, volte a entrar na administração.</p><div className="mt-6 flex flex-wrap gap-3"><button type="button" onClick={reset} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-orange-600 px-4 py-2 text-sm font-semibold hover:bg-orange-700"><RefreshCw className="h-4 w-4" aria-hidden="true" />Tentar novamente</button><Link href="/admin" className="inline-flex min-h-11 items-center rounded-xl border border-white/20 px-4 py-2 text-sm">Administração</Link></div></div></main>;
}
