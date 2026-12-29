export const QUOTE_STATUSES = ["draft", "sent", "accepted", "rejected", "cancelled"] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];
export const QUOTE_STATUS_LABELS: Record<QuoteStatus, string> = {
  draft: "Rascunho", sent: "Enviado", accepted: "Aceite", rejected: "Recusado", cancelled: "Cancelado",
};
export const QUOTE_OWNERSHIP_NOTE = "A 360 Merchandising é uma loja propriedade da CriativAlcance, Unip. Lda. As faturas são emitidas pela CriativAlcance, Unip. Lda.";

export type QuoteCustomer = {
  name: string; company: string; email: string; phone: string; taxId: string;
  address: string; postalCode: string; city: string; country: string;
};

/** An immutable, private thumbnail. Historical quotes never read the live catalogue. */
export type QuoteImage = {
  id: string;
  alt: string;
  kind: "product" | "mockup";
};

/** A private PDF snapshot retained with the quote revision. */
export type QuoteAttachment = {
  id: string;
  name: string;
  size: number;
  pageCount: number;
};

export type QuoteCatalogImageOption = {
  id: string;
  url: string;
  alt: string;
  matchesVariant: boolean;
};
export type QuoteCatalogImages = {
  images: QuoteCatalogImageOption[];
  recommendedId: string | null;
};

export type QuoteItem = {
  id: string;
  productId: string | null;
  variantId: string | null;
  reference: string;
  name: string;
  description: string;
  personalization: string;
  image?: QuoteImage | null;
  quantity: number;
  unit: string;
  unitPrice: number;
  priceIncludesVat: boolean;
  vatRate: number;
  vatExemptionReason: string;
  discountPercent: number;
};

export type QuoteInput = {
  title: string;
  reference: string;
  customerId: string | null;
  sourceRequestId: string | null;
  customer: QuoteCustomer;
  issueDate: string;
  validUntil: string;
  currency: "EUR";
  status: QuoteStatus;
  items: QuoteItem[];
  attachments?: QuoteAttachment[];
  discountPercent: number;
  shippingNet: number;
  shippingVatRate: number;
  shippingVatExemptionReason: string;
  paymentTerms: string;
  deliveryTerms: string;
  personalizationTerms: string;
  publicNotes: string;
  internalNotes: string;
};

export type QuoteLineTotals = {
  id: string;
  unitNet: number;
  unitGross: number;
  subtotalNetCents: number;
  lineDiscountCents: number;
  documentDiscountCents: number;
  netCents: number;
  vatCents: number;
  grossCents: number;
};

export type QuoteTaxBreakdown = { rate: number; netCents: number; vatCents: number; grossCents: number };
export type QuoteTotals = {
  lines: QuoteLineTotals[];
  subtotalNetCents: number;
  lineDiscountCents: number;
  documentDiscountCents: number;
  discountCents: number;
  itemsNetCents: number;
  shippingNetCents: number;
  shippingVatCents: number;
  netCents: number;
  vatCents: number;
  grossCents: number;
  taxes: QuoteTaxBreakdown[];
};

export type QuoteRecord = {
  id: string; number: string; revision: number; document: QuoteInput; totals: QuoteTotals;
  archived: boolean; createdAt: string; updatedAt: string;
};
export type QuoteSummary = {
  id: string; number: string; revision: number; title: string; customerName: string;
  customerEmail: string; status: QuoteStatus; issueDate: string; validUntil: string;
  netCents: number; grossCents: number; archived: boolean; updatedAt: string;
};
export type QuoteHistoryEntry = {
  revision: number; event: string; createdAt: string; actorName: string; status: QuoteStatus; grossCents: number;
};
export type QuoteListResult = {
  quotes: QuoteSummary[]; total: number; page: number; pageSize: number;
  stats: { draft: number; sent: number; accepted: number; acceptedGrossCents: number };
};
export type QuoteListFilters = { q?: string; status?: string; archived?: boolean; page?: number };
export type QuoteCatalogProduct = {
  productId: string; reference: string; name: string; description: string;
  unitPriceNet: number | null; minQuantity: number;
  variants: { id: string; reference: string; label: string }[];
  priceTiers: { quantityMin: number; quantityMax: number | null; unitPriceNet: number; variantId: string | null }[];
};
export type QuoteCustomerOption = { id: string; customer: QuoteCustomer };
export type QuoteActionResult<T> = { ok: true; data: T } | { ok: false; error: string };
