const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const usdWhole = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usdCompact = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 });

/** "$1,234.56". Amounts are integer cents everywhere; only display converts them. */
export function money(cents: number, opts: { whole?: boolean; signed?: boolean } = {}): string {
  const f = opts.whole ? usdWhole : usd;
  const s = f.format(Math.abs(cents) / 100);
  if (cents < 0) return `−${s}`;
  return opts.signed && cents > 0 ? `+${s}` : s;
}

export function moneyCompact(cents: number): string {
  return (cents < 0 ? "−" : "") + usdCompact.format(Math.abs(cents) / 100);
}

export function percent(share: number): string {
  return `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`;
}
