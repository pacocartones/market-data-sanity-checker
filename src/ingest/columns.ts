/**
 * Bar field aliases → canonical bar fields, shared by the CSV and JSON readers so both accept
 * the same names. Keys are looked up trimmed and lowercased, so `Date`, `DATE` and ` date ` all
 * map to `timestamp`. The numbered names are those of Alpha Vantage's JSON, which its Python client
 * keeps as column names; the volume is `6. volume` in the adjusted series.
 */
export const BAR_FIELD_ALIASES: Readonly<Record<string, string>> = {
  date: 'timestamp',
  timestamp: 'timestamp',
  time: 'timestamp',
  datetime: 'timestamp',
  open: 'open',
  o: 'open',
  high: 'high',
  h: 'high',
  low: 'low',
  l: 'low',
  close: 'close',
  c: 'close',
  volume: 'volume',
  vol: 'volume',
  v: 'volume',
  '1. open': 'open',
  '2. high': 'high',
  '3. low': 'low',
  '4. close': 'close',
  '5. volume': 'volume',
  '6. volume': 'volume',
}

/** The canonical bar field for a header or key, or undefined when it is not a known alias. */
export function canonicalBarField(name: string): string | undefined {
  const key = name.trim().toLowerCase()
  return Object.hasOwn(BAR_FIELD_ALIASES, key) ? BAR_FIELD_ALIASES[key] : undefined
}

/** True for the numbered form of a bar field name, such as `4. close`. */
export function isNumberedBarField(name: string): boolean {
  return /^\d\. /.test(name) && canonicalBarField(name) !== undefined
}

/**
 * The bar fields of the schema (`barSchema` in src/schema/market-data.ts), as JSON keys. A JSON
 * bar key that is neither one of these nor an alias above is ignored and reported.
 */
export const CANONICAL_BAR_FIELDS: readonly string[] = [
  'timestamp',
  'open',
  'high',
  'low',
  'close',
  'volume',
  'adjustmentFactor',
]

/** True when a JSON bar key is read: a canonical bar field (exact) or an alias of one. */
export function isKnownBarKey(key: string): boolean {
  return CANONICAL_BAR_FIELDS.includes(key) || canonicalBarField(key) !== undefined
}
