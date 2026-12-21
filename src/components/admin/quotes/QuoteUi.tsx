import type { InputHTMLAttributes, ReactNode } from "react";
import { QUOTE_STATUS_LABELS, type QuoteStatus } from "@/lib/admin-quotes/types";

export const quoteFieldClass = "w-full min-w-0 rounded-xl border border-neutral-300 bg-white px-3 py-2.5 text-sm text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-orange-500 focus:ring-2 focus:ring-orange-500/15 disabled:cursor-not-allowed disabled:bg-neutral-50 disabled:text-neutral-500";
export const quoteButtonClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-neutral-300 bg-white px-4 py-2.5 text-sm font-semibold text-neutral-800 transition hover:border-neutral-500 hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500 disabled:pointer-events-none disabled:opacity-50";
export const quotePrimaryButtonClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-orange-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500 disabled:pointer-events-none disabled:opacity-50";

export function quoteFieldId(path: string) {
  return `quote-${path.replaceAll(".", "-")}`;
}

export function quoteFieldProps(path: string, error?: string): Pick<InputHTMLAttributes<HTMLInputElement>, "id" | "aria-invalid" | "aria-describedby"> {
  return {
    id: quoteFieldId(path),
    "aria-invalid": Boolean(error),
    "aria-describedby": error ? `${quoteFieldId(path)}-error` : undefined,
  };
}

export function QuoteField({ label, path, error, hint, children, className = "", required = false }: {
  label: string; path: string; error?: string; hint?: string; children: ReactNode; className?: string; required?: boolean;
}) {
  return (
    <div className={`min-w-0 ${className}`}>
      <label htmlFor={quoteFieldId(path)} className="mb-1.5 block text-sm font-medium text-neutral-700">
        {label}{required ? <span className="ml-1 text-orange-700" aria-label="obrigatório">*</span> : null}
      </label>
      {children}
      {error ? <p id={`${quoteFieldId(path)}-error`} className="mt-1.5 text-xs leading-5 text-red-700">{error}</p> : hint ? <p className="mt-1.5 text-xs leading-5 text-neutral-500">{hint}</p> : null}
    </div>
  );
}

export function QuoteSection({ number, title, description, children, actions, className = "" }: {
  number?: string; title: string; description?: string; children: ReactNode; actions?: ReactNode; className?: string;
}) {
  return (
    <section className={`rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm sm:p-6 ${className}`}>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          {number ? <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-orange-50 text-xs font-semibold text-orange-700">{number}</span> : null}
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-neutral-950">{title}</h2>
            {description ? <p className="mt-1 max-w-2xl text-sm leading-6 text-neutral-500">{description}</p> : null}
          </div>
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

const statusClassNames: Record<QuoteStatus, string> = {
  draft: "border-neutral-200 bg-neutral-100 text-neutral-700",
  sent: "border-blue-200 bg-blue-50 text-blue-800",
  accepted: "border-emerald-200 bg-emerald-50 text-emerald-800",
  rejected: "border-rose-200 bg-rose-50 text-rose-800",
  cancelled: "border-neutral-200 bg-neutral-100 text-neutral-600",
};

export function QuoteStatusBadge({ status, expired = false }: { status: QuoteStatus; expired?: boolean }) {
  return <span className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-1 text-xs font-semibold ${expired ? "border-amber-200 bg-amber-50 text-amber-900" : statusClassNames[status]}`}>
    {expired ? "Expirado" : QUOTE_STATUS_LABELS[status]}
  </span>;
}

export function formatQuoteDate(value: string) {
  const parsed = new Date(value.length === 10 ? `${value}T12:00:00Z` : value);
  if (!Number.isFinite(parsed.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeZone: "Europe/Lisbon" }).format(parsed);
}

export function formatQuoteDateTime(value: string) {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Lisbon" }).format(parsed);
}

export function formatQuoteUnitPrice(value: number) {
  return new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(value);
}

export function formatQuoteQuantity(value: number) {
  return new Intl.NumberFormat("pt-PT", { maximumFractionDigits: 3 }).format(value);
}
