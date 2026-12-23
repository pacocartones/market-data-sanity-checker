import { currencySchema, type MarketDataSet } from '../schema/market-data'
import { schemaCurrencyLabel } from '../schema/vendor-currency'

/**
 * Currency labels as the compare rules read them.
 *
 * `mdsc compare --providers` does not pass the datasets through the schema. The
 * Yahoo connector already stores the schema form (GBX for Yahoo's `GBp`), but a
 * dataset an SDK user builds by hand may still carry a vendor spelling, so the
 * compare rules normalise it here, for the comparison only. The table of
 * spellings lives in ../schema/vendor-currency.ts; the datasets and the schema
 * are not changed.
 */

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

/**
 * The label used for comparison, or undefined when the dataset carries none or
 * carries a label that `currencySchema` does not accept once the vendor
 * spellings are mapped (`usd`, `USDX`, free text): such a label is validated
 * here and counts as no usable currency.
 */
export function normaliseCurrency(currency: unknown): string | undefined {
  if (typeof currency !== 'string' || currency === '') return undefined
  const label = schemaCurrencyLabel(currency)
  return currencySchema.safeParse(label).success ? label : undefined
}

/**
 * True when BOTH datasets carry a currency and the two labels differ (after
 * normalisation). CURRENCY_MISMATCH owns such a pair: the price rules
 * (CLOSE_DIVERGENCE, PRICE_DATE_MISMATCH) stand down on it, as does the amount
 * branch of DIVIDEND_MISMATCH unless both dividends have the same valid explicit
 * currency. A unit difference is reported once.
 * With one label or none, nothing proves the series units differ;
 * a label the schema does not accept counts as none.
 */
export function currenciesDiffer(a: MarketDataSet, b: MarketDataSet): boolean {
  const currencyA = normaliseCurrency(a.currency)
  const currencyB = normaliseCurrency(b.currency)
  return currencyA !== undefined && currencyB !== undefined && currencyA !== currencyB
}
