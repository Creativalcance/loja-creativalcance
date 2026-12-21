import { notFound } from "next/navigation";
import QuoteEditor from "@/components/admin/quotes/QuoteEditor";
import { assertAdminAccess } from "@/lib/auth/assert-admin";
import { getQuoteRequestDraft } from "@/lib/admin-quotes/data";
import { createEmptyQuote } from "@/lib/admin-quotes/model";

export const dynamic = "force-dynamic";
export const metadata = { title: "Novo orçamento | Administração 360 Merchandising" };

export default async function NewAdminQuotePage({ searchParams }: { searchParams: Promise<{ pedido?: string | string[] }> }) {
  await assertAdminAccess("/admin/orcamentos/novo");
  const search = await searchParams;
  const requestId = Array.isArray(search.pedido) ? search.pedido[0] : search.pedido;
  if (requestId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) notFound();
  const initialDocument = requestId ? await getQuoteRequestDraft(requestId) : createEmptyQuote();
  if (!initialDocument) notFound();
  return <QuoteEditor key={requestId || "new"} initialDocument={initialDocument} />;
}
