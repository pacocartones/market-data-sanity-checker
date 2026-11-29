/**
 * Vendor spellings of sub-unit currencies, and their schema form.
 *
 * Some providers write a sub-unit in mixed case: Yahoo labels London symbols
 * `GBp` (pence) and Johannesburg symbols `ZAc` (cents), the spellings Twelve
 * Data also documents. The dataset schema accepts only three uppercase letters
 * (`currencySchema`), where the same units are GBX and ZAC.
 *
 * This is the one table of those spellings. Two places read it:
 * - the Yahoo connector, so a fetched dataset carries the schema form;
 * - the compare rules (`normaliseCurrency` in ../compare/currency.ts), so a
 *   dataset an SDK user builds with `GBp` still compares as GBX.
 *
 * It lives here, next to the schema, so connectors do not import from compare.
 * The schema itself is not changed: a file that carries `GBp` still fails
 * validation.
 */

/** Vendor spellings of sub-units → the schema form. Nothing else is mapped. */
const VENDOR_SPELLINGS: ReadonlyMap<string, string> = new Map([
  ['GBp', 'GBX'],
  ['ZAc', 'ZAC'],
])

/**
 * The schema form of a documented vendor spelling (`GBp` → GBX, `ZAc` → ZAC).
 * Any other label is returned unchanged: it is never uppercased or guessed, so
 * `GBp` never becomes GBP and an unknown spelling still fails the schema.
 * Only the label changes; prices stay in the unit the provider sent.
 */
export function schemaCurrencyLabel(label: string): string {
  return VENDOR_SPELLINGS.get(label) ?? label
}
