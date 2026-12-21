import { notFound } from "next/navigation";
import QuoteEditor from "@/components/admin/quotes/QuoteEditor";
import { getQuote, getQuoteHistory } from "@/lib/admin-quotes/data";

export const dynamic = "force-dynamic";
export const metadata = { title: "Editar orçamento | Administração 360 Merchandising" };

export default async function AdminQuotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [record, history] = await Promise.all([getQuote(id), getQuoteHistory(id)]);
  if (!record) notFound();
  return <QuoteEditor key={record.id} initialDocument={record.document} initialRecord={record} history={history} />;
}
