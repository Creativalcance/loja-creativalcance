export const GLOBAL_MINIMUM_ORDER_QUANTITY = 10;

function normalizeMinimum(value: number | null | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.ceil(value)
    : fallback;
}

export function getEffectiveMinimumOrderQuantity(
  supplierMinimum: number | null | undefined,
  shippingProfile?: string | null,
  commercialMinimum?: number | null,
): number {
  const defaultMinimum = shippingProfile === "christmas_hamper_2026"
    ? 1
    : GLOBAL_MINIMUM_ORDER_QUANTITY;

  // Explicit commercial overrides cannot bypass supplier restrictions.
  // Existing callers retain the legacy policy until individually migrated.
  return Math.max(
    normalizeMinimum(commercialMinimum, defaultMinimum),
    normalizeMinimum(supplierMinimum, 1),
  );
}
