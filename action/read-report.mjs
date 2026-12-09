// Reads the JSON report of `mdsc check` for action/run.sh, with the Node.js that
// runs mdsc. Usage: node read-report.mjs <report> <file input>
//
// Prints five lines: the score, the critical, warning and info counts, and the
// job summary's table row. Exits 1, printing nothing, when the file holds no
// report (no sanity_score), as `jq -e .sanity_score` did. JSON.parse reads any
// valid JSON text mdsc writes, including a lone surrogate escape such as \ud800
// in a symbol or a source, which jq refuses. The report file is only read.
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { stripVTControlCharacters } from 'node:util'

const [reportPath, fileInput] = process.argv.slice(2)

let report
try {
  report = JSON.parse(readFileSync(reportPath, 'utf8'))
} catch {
  process.exit(1)
}
if (
  report === null ||
  typeof report !== 'object' ||
  Array.isArray(report) ||
  report.sanity_score === undefined ||
  report.sanity_score === null ||
  report.sanity_score === false
) {
  process.exit(1)
}

/** A value as `jq -r` prints it on one line: strings as they are, anything else as JSON. */
const text = (value) => (typeof value === 'string' ? value : JSON.stringify(value ?? null))

// Cc, Cs, Zl, Zp and Bidi_Control do not print as visible text: drop them.
const dropped = (c) =>
  c <= 31 ||
  (c >= 127 && c <= 159) ||
  (c >= 0xd800 && c <= 0xdfff) ||
  c === 0x061c ||
  c === 0x200e ||
  c === 0x200f ||
  (c >= 0x2028 && c <= 0x202e) ||
  (c >= 0x2066 && c <= 0x2069)

// GFM renders backslash-escaped ASCII punctuation literally. Escape it all so
// untrusted values cannot create Markdown constructs after line breaks collapse.
const punctuation = (c) =>
  (c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126)

/**
 * One table cell: line breaks collapse to a space, then terminal escape
 * sequences go whole, as in the terminal output and the Markdown report
 * (stripVTControlCharacters), then the characters that do not print go one by
 * one and ASCII punctuation is escaped.
 */
function markdownCell(value) {
  let cell = ''
  for (const character of stripVTControlCharacters(text(value).replaceAll(/[\r\n]+/g, ' '))) {
    const c = character.codePointAt(0)
    if (dropped(c)) continue
    cell += punctuation(c) ? `\\${character}` : character
  }
  return cell
}

const score = text(report.sanity_score)
const summary = report.summary ?? {}
const counts = [summary.critical, summary.warning, summary.info].map(text)
const symbol = report.symbol === undefined || report.symbol === null || report.symbol === false ? '' : report.symbol
const row = `| ${markdownCell(fileInput)} | ${markdownCell(symbol)} | ${score} | ${counts.join(' | ')} |`

process.stdout.write(`${[score, ...counts, row].join('\n')}\n`)
