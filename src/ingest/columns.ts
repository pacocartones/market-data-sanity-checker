/**
 * Bar field aliases → canonical bar fields, shared by the CSV and JSON readers so both accept
 * the same names. Keys are looked up trimmed and lowercased, so `Date`, `DATE` and ` date ` all
 * map to `timestamp`.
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
}

/** The canonical bar field for a header or key, or undefined when it is not a known alias. */
export function canonicalBarField(name: string): string | undefined {
  const key = name.trim().toLowerCase()
  return Object.hasOwn(BAR_FIELD_ALIASES, key) ? BAR_FIELD_ALIASES[key] : undefined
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
