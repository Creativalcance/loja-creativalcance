/**
 * A price tier starting at one is evidence of a price, not proof that
 * the supplier accepts a one-unit order. Multiplier describes printing
 * within a set and must never be treated as an order minimum.
 */
export function resolveVerifiedSupplierMinimum(
  currentMinimum: number,
  verifiedOrderMinimum: number | null | undefined,
): number {
  if (
    typeof verifiedOrderMinimum === "number" &&
    Number.isSafeInteger(verifiedOrderMinimum) &&
    verifiedOrderMinimum >= 1
  ) {
    return verifiedOrderMinimum;
  }
  return Number.isSafeInteger(currentMinimum) && currentMinimum >= 1
    ? currentMinimum
    : 10;
}
