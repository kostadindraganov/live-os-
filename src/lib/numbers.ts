/** Bulgarian ICU normally leaves four-digit counts ungrouped. Use the same spacing from 1 000 up. */
export const bgNumber = new Intl.NumberFormat("bg-BG", { useGrouping: "always", maximumFractionDigits: 8 });

/** Only collector measurements, never IDs, model names, dates or arbitrary prose. Preserve exact digits and reported cents. */
export function formatMetric(raw: string) {
  const match = /^(\$)?([+-]?)(0|[1-9]\d*)(?:[.,](\d+))?(?: ?(%|USD))?$/.exec(raw);
  if (!match) return raw;
  const [, dollars, sign, whole, fraction, unit] = match;
  const suffix = unit === "USD" ? " USD" : unit ?? "";
  return `${dollars ?? ""}${sign}${bgNumber.format(BigInt(whole!))}${fraction ? `,${fraction}` : ""}${suffix}`;
}
