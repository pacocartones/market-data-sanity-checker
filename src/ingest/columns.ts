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
