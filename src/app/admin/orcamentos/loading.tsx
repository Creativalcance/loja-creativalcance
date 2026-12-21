export default function QuotesLoading() {
  return <main className="min-h-screen bg-neutral-950 px-5 py-10 text-white" aria-busy="true"><div className="mx-auto max-w-7xl"><p role="status" className="text-sm text-white/60">A carregar orçamentos…</p><div className="mt-6 h-10 w-56 animate-pulse rounded-lg bg-white/10" /><div className="mt-8 grid grid-cols-2 gap-4 lg:grid-cols-4">{[1, 2, 3, 4].map((item) => <div key={item} className="h-28 animate-pulse rounded-2xl bg-white/5" />)}</div><div className="mt-7 h-80 animate-pulse rounded-2xl bg-white/5" /></div></main>;
}
