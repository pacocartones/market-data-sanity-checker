import type { MarketDataSet } from '../schema/market-data'

/**
 * Currency labels as the compare rules read them.
 *
 * `mdsc compare --providers` does not pass the datasets through the schema, so
 * vendor spellings arrive verbatim: the Yahoo connector stores `GBp` for a
 * London symbol. These spellings are normalised here, for the comparison only;
 * the datasets, the schema and the connectors are not changed.
 */

/** Vendor spellings of sub-units → the schema form (Twelve Data documents `GBp` and `ZAc`). */
const VENDOR_SPELLINGS: ReadonlyMap<string, string> = new Map([
  ['GBp', 'GBX'],
  ['ZAc', 'ZAC'],
])

/**
 * Known sub-unit pairs, factor 100 in every case (1 GBP = 100 GBp, 1 ZAR = 100 ZAc,
 * 1 ILS = 100 ILA, Twelve Data Support, "Why are some securities quoted in smaller
 * currency units?"). Only GBX/GBP has a public two-feed incident (the NWG.L case);
 * ZAC/ZAR and ILA/ILS rest on those documented factors and on the same mechanism.
 */
export const SUB_UNIT_PAIRS: ReadonlyArray<{ readonly subUnit: string; readonly major: string; readonly factor: number }> = [
  { subUnit: 'GBX', major: 'GBP', factor: 100 },
  { subUnit: 'ZAC', major: 'ZAR', factor: 100 },
  { subUnit: 'ILA', major: 'ILS', factor: 100 },
]

/** The label used for comparison, or undefined when the dataset carries none. */
export function normaliseCurrency(currency: unknown): string | undefined {
  if (typeof currency !== 'string' || currency === '') return undefined
  return VENDOR_SPELLINGS.get(currency) ?? currency
}

/**
 * True when BOTH datasets carry a currency and the two labels differ (after
 * normalisation). CURRENCY_MISMATCH owns such a pair: the price rules
 * (CLOSE_DIVERGENCE, PRICE_DATE_MISMATCH and the amount branch of
 * DIVIDEND_MISMATCH) stand down on it, so one unit difference is reported once.
 * With one label or none, nothing proves the units differ and they run as before.
 */
export function currenciesDiffer(a: MarketDataSet, b: MarketDataSet): boolean {
  const currencyA = normaliseCurrency(a.currency)
  const currencyB = normaliseCurrency(b.currency)
  return currencyA !== undefined && currencyB !== undefined && currencyA !== currencyB
}
