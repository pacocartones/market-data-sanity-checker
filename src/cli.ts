#!/usr/bin/env node
import { createRequire } from 'node:module'
import { basename, extname } from 'node:path'
import { Command } from 'commander'
import type { ZodIssue } from 'zod'
import { ingestFile } from './ingest/index'
import { currencySchema, marketDataSetSchema, type MarketDataSet } from './schema/market-data'
import { checkMarketData } from './checker'
import { compareDatasets, type ComparisonReport } from './compare/comparator'
import { computeSanityScore, summarize } from './scoring/score'
import { registry } from './rules/registry'
import { compareRegistry } from './compare/registry'
import { connectorStatus, getConnector } from './connectors/index'
import { loadConfig, type MdscConfig } from './config'
import { renderCheckHtml, renderCompareHtml } from './report/html'
import { renderReportMarkdown, renderCompareMarkdown } from './report/markdown'
import { escapeTerminalText, formatTerminalError } from './report/terminal'
import { invalidInputEnvelope } from './report/envelope'
import {
  appendHistory,
  readHistory,
  formatHistory,
  historyEntryFromReport,
  DEFAULT_HISTORY_DIR,
} from './history/store'
import type { Finding, ReportedFinding, SanityReport, Severity } from './report/types'
import { SEVERITY_ORDER } from './report/types'
import { REPORT_SCHEMA_NAMES, reportJsonSchema, type ReportSchemaName } from './report/schema'
import { writeFileSecurely } from './filesystem/secure-output'

const { version } = createRequire(import.meta.url)('../package.json') as { version: string }

const MAX_SCHEMA_FINDINGS = 20

/**
 * Where the input contract SCHEMA_INVALID enforces is documented: the README section that
 * describes the input (valid dates and datetimes, what makes `check` report SCHEMA_INVALID) and
 * the Zod schema that defines it. Both on `main`, so the links stay valid across releases.
 */
const SCHEMA_INVALID_REFERENCES: readonly string[] = [
  'https://github.com/pacocartones/market-data-sanity-checker/blob/main/README.md#cli',
  'https://github.com/pacocartones/market-data-sanity-checker/blob/main/src/schema/market-data.ts',
]

/**
 * One-line stderr notes announcing the 2.0 changes (docs/proposals/v2.0.md, C1-C3), worded as the
 * proposal gives them. In 1.x they change nothing else: exit codes, stdout and reports stay as
 * they were, and each note is printed only in the case it describes.
 */
const NOTE_RULES_UNKNOWN_ID = 'mdsc: note: from 2.0 an unknown rule id exits 2 (usage error), not 1.'
const NOTE_USAGE_ERROR = 'mdsc: note: from 2.0 usage errors exit 2, not 1.'
const NOTE_COMPARE_INVALID_INPUT =
  'mdsc: note: from 2.0 invalid input to compare is reported as SCHEMA_INVALID and exits 1, like check.'

/**
 * The shared wording of structural (Zod) issues, used by check's SCHEMA_INVALID explanation and
 * by compare's error message: the first MAX_SCHEMA_FINDINGS issues as `"path": message`, and how
 * many more were left out.
 */
function describeSchemaIssues(issues: readonly ZodIssue[]): {
  listed: { path: string; message: string }[]
  details: string[]
  more: number
} {
  const listed = issues.slice(0, MAX_SCHEMA_FINDINGS).map((issue) => ({
    path: issue.path.join('.') || '(root)',
    message: issue.message,
  }))
  const details = listed.map(({ path, message }) => `"${path}": ${message}`)
  return { listed, details, more: issues.length - listed.length }
}

/**
 * Prints compare's error for an input that fails schema validation: which side and file, then
 * one issue per line. In 1.x this stays an operational error (exit 2, nothing on stdout); 2.0
 * reports it as SCHEMA_INVALID instead (docs/proposals/v2.0.md, C3 and Q3).
 */
function printCompareSchemaError(side: 'a' | 'b', name: string, issues: readonly ZodIssue[]): void {
  const { details, more } = describeSchemaIssues(issues)
  const places = issues.length === 1 ? '1 place' : `${issues.length} places`
  console.error(`mdsc: compare input ${side} (${escapeTerminalText(name)}) has invalid structure in ${places}:`)
  for (const line of details) console.error(`  ${escapeTerminalText(line)}`)
  if (more > 0) console.error(`  and ${more} more`)
  console.error(NOTE_COMPARE_INVALID_INPUT)
}

/**
 * Maps structural (Zod) issues to findings. Plausibility is the rules engine's job.
 *
 * Like every engine rule (see `collapse` in rules/engine.ts), SCHEMA_INVALID reports ONE
 * finding per dataset, so the score penalizes it once and `summary` counts it once.
 * `occurrences` is the total number of issues (1 for a single issue); the first
 * MAX_SCHEMA_FINDINGS issues keep their path and message in the explanation and in
 * `evidence.issues`, so none is hidden. Like engine findings, it always carries `references`
 * and `occurrences`, so it satisfies `ReportedFinding`.
 */
function zodIssuesToFindings(issues: readonly ZodIssue[]): ReportedFinding[] {
  if (issues.length === 0) return []
  const { listed, details: lines, more: hidden } = describeSchemaIssues(issues)
  const details = lines.join('; ')
  const more = hidden > 0 ? `; and ${hidden} more` : ''
  const explanation =
    issues.length === 1
      ? `Invalid structure at ${details}`
      : `Invalid structure in ${issues.length} places: ${details}${more}`
  const finding: ReportedFinding = {
    rule: 'SCHEMA_INVALID',
    severity: 'critical',
    action: 'block',
    dimension: 'validity',
    where: { path: listed[0]!.path },
    explanation,
    evidence: { issues: listed },
    references: [...SCHEMA_INVALID_REFERENCES],
    occurrences: issues.length,
  }
  return [finding]
}

function printFindings(findings: readonly Finding[]): void {
  for (const finding of findings) {
    const where = finding.where
      ? ` [${Object.values(finding.where).map((value) => escapeTerminalText(String(value))).join(', ')}]`
      : ''
    const occurrences = finding.occurrences && finding.occurrences > 1 ? ` ×${finding.occurrences}` : ''
    console.log(
      `  ${finding.severity.toUpperCase().padEnd(8)} ${escapeTerminalText(finding.rule)}${occurrences}${where} → ${finding.action}`,
    )
    console.log(`           ${escapeTerminalText(finding.explanation)}`)
  }
}

/** Row counts of the parsed dataset, shown when a clean run reports no findings. */
interface DatasetCoverage {
  bars: number
  dividends: number
  splits: number
}

function printTable(report: SanityReport, coverage?: DatasetCoverage): void {
  const { critical, warning, info } = report.summary
  console.log()
  console.log(
    `${escapeTerminalText(String(report.symbol))} (${escapeTerminalText(String(report.source))}) — sanity_score: ${report.sanity_score}/100`,
  )
  console.log(`findings: ${critical} critical · ${warning} warning · ${info} info`)
  printFindings(report.findings)
  if (report.findings.length === 0) {
    console.log(
      coverage
        ? `  No findings. ${coverage.bars} bars · ${coverage.dividends} dividends · ${coverage.splits} splits checked.`
        : '  No findings. This dataset passes all plausibility rules.',
    )
  }
  console.log()
}

function printComparison(report: ComparisonReport): void {
  const { critical, warning, info } = report.summary
  const [sourceA, sourceB] = report.sources
  console.log()
  console.log(
    `${escapeTerminalText(report.symbol)} — ${escapeTerminalText(sourceA)} vs ${escapeTerminalText(sourceB)} — consistency_score: ${report.consistency_score}/100`,
  )
  console.log(
    `compared dates: ${report.compared_dates} · only in ${escapeTerminalText(sourceA)}: ${report.only_in[sourceA] ?? 0} · only in ${escapeTerminalText(sourceB)}: ${report.only_in[sourceB] ?? 0}`,
  )
  console.log(`findings: ${critical} critical · ${warning} warning · ${info} info`)
  printFindings(report.findings)
  if (report.findings.length === 0) {
    console.log(
      `  No findings. Both sources agree within tolerance across ${report.compared_dates} shared dates.`,
    )
  }
  console.log()
}

/** Validates raw input and runs the corpus; structural errors short-circuit to a blocked report. */
function buildReport(raw: unknown, config: MdscConfig['checker'] = {}): SanityReport {
  const parsed = marketDataSetSchema.safeParse(raw)
  if (parsed.success) return checkMarketData(parsed.data, config)
  const findings = zodIssuesToFindings(parsed.error.issues)
  return {
    ...invalidInputEnvelope(raw),
    sanity_score: computeSanityScore(findings),
    findings,
    summary: summarize(findings),
    generated_at: new Date().toISOString(),
  }
}

interface GatingOptions {
  failOn?: Severity
  minScore?: string
}

/**
 * True only for the three severity names. `value in SEVERITY_ORDER` also accepts inherited
 * Object.prototype keys ("constructor", "toString", "__proto__"), which made `--fail-on constructor`
 * pass validation, count 0 findings and exit 0 on data with critical findings.
 */
function isSeverity(value: string): value is Severity {
  return Object.hasOwn(SEVERITY_ORDER, value)
}

/**
 * CI gating ("alerts"). Exit 1 when: any critical finding (default), or any
 * finding at or above --fail-on severity, or score below --min-score.
 * Returns the exit code and prints the reason to stderr.
 *
 * Precondition: `validateCommonFlags` has accepted these options. Every
 * command that gates (`check`, `compare`) calls it first and exits 2 on a bad
 * --fail-on or --min-score, so the values here are already valid.
 */
function evaluateGating(
  summary: Record<Severity, number>,
  score: number,
  options: GatingOptions,
): number {
  const reasons: string[] = []

  if (options.failOn !== undefined) {
    const threshold = options.failOn
    const count = (Object.keys(summary) as Severity[])
      .filter((severity) => SEVERITY_ORDER[severity] <= SEVERITY_ORDER[threshold])
      .reduce((total, severity) => total + summary[severity], 0)
    if (count > 0) reasons.push(`${count} finding(s) at or above --fail-on ${threshold}`)
  } else if (summary.critical > 0) {
    reasons.push(`${summary.critical} critical finding(s)`)
  }

  if (options.minScore !== undefined) {
    const minScore = Number(options.minScore)
    if (score < minScore) reasons.push(`score ${score} below --min-score ${minScore}`)
  }

  for (const reason of reasons) console.error(`mdsc: gate failed — ${reason}`)
  return reasons.length > 0 ? 1 : 0
}

/**
 * Lower-cases a --format value and checks it against `allowed`. Every command
 * validates --format here, so the case handling, the message and exit code 2
 * cannot drift apart again (#108: `rules --format JSON` printed a table).
 * Prints the reason to stderr and returns null when the value is not allowed.
 */
function parseFormat(raw: string, allowed: readonly string[]): string | null {
  const format = raw.toLowerCase()
  if (allowed.includes(format)) return format
  console.error(`mdsc: --format must be one of: ${allowed.join(', ')}`)
  return null
}

/**
 * Validates --fail-on / --min-score / --format BEFORE anything runs — flag
 * typos must not surface after fetches, ingests or writes already happened.
 * Prints the reason to stderr and returns exit code 2 on the first invalid
 * flag; when every flag is OK, returns the lower-cased format and --fail-on.
 */
function validateCommonFlags(
  options: { failOn?: string; minScore?: string; format: string },
): number | { format: string; failOn: Severity | undefined } {
  const failOn = options.failOn?.toLowerCase()
  if (failOn !== undefined && !isSeverity(failOn)) {
    console.error(`mdsc: --fail-on must be one of: ${Object.keys(SEVERITY_ORDER).join(', ')}`)
    return 2
  }
  if (options.minScore !== undefined) {
    const minScore = Number(options.minScore)
    if (!Number.isFinite(minScore) || minScore < 0 || minScore > 100) {
      console.error('mdsc: --min-score must be a number between 0 and 100')
      return 2
    }
  }
  const format = parseFormat(options.format, ['table', 'json', 'markdown'])
  if (format === null) return 2
  return { format, failOn }
}

/**
 * Parses --limit: a whole number of at least 1 written as plain digits.
 * Returns null for anything else ("abc", "0", "-3", "2.5", "1e3").
 */
function parseLimit(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null
  const limit = Number(raw)
  return Number.isSafeInteger(limit) && limit >= 1 ? limit : null
}

/**
 * Validates --currency with the schema's own `currencySchema`, so the CLI accepts exactly the
 * codes a dataset's `currency` accepts. Prints the reason to stderr and returns exit code 2 when
 * it is invalid; null when it is absent or valid. `commaHint`, when given, is appended to the
 * message only if the value contains a comma (check passes one; compare does not).
 */
function validateCurrencyFlag(currency: string | undefined, commaHint?: string): number | null {
  if (currency === undefined) return null
  const parsed = currencySchema.safeParse(currency)
  if (parsed.success) return null
  const hint = commaHint !== undefined && currency.includes(',') ? `; ${commaHint}` : ''
  console.error(
    `mdsc: --currency ${escapeTerminalText(JSON.stringify(currency))}: ${parsed.error.issues[0]?.message ?? 'invalid currency'}${hint}`,
  )
  return 2
}

/**
 * Added by `check` to the message when its --currency holds a comma: since 1.10 compare takes one
 * code per file, and someone may try the same with check, which reads a single file.
 */
const CHECK_TWO_CURRENCIES_HINT =
  'check reads one file and takes one code; one code per file is for `mdsc compare --files`'

/**
 * Parses and validates compare's --currency, which mirrors --files or --providers: one code labels both
 * sides, two codes separated by a comma label the first and the second, in that option's order. Each code goes through
 * `currencySchema`, as `validateCurrencyFlag` does. On error prints which code is wrong to stderr
 * and returns exit code 2, so nothing is read; otherwise returns the per-file codes (undefined
 * when the option is absent).
 */
function parseCompareCurrencyFlag(
  currency: string | undefined,
): { ok: true; currencies: [string | undefined, string | undefined] } | { ok: false; exitCode: number } {
  if (currency === undefined) return { ok: true, currencies: [undefined, undefined] }
  if (!currency.includes(',')) {
    const invalid = validateCurrencyFlag(currency)
    return invalid === null ? { ok: true, currencies: [currency, currency] } : { ok: false, exitCode: invalid }
  }
  const shown = escapeTerminalText(JSON.stringify(currency))
  const codes = currency.split(',').map((code) => code.trim())
  if (codes.length !== 2) {
    console.error(
      `mdsc: --currency ${shown}: give one code for both files, or two separated by a comma ` +
        `(the first for the first file in --files, the second for the second), not ${codes.length}`,
    )
    return { ok: false, exitCode: 2 }
  }
  const ordinals = ['first', 'second'] as const
  for (const [index, code] of codes.entries()) {
    const parsed = currencySchema.safeParse(code)
    if (parsed.success) continue
    console.error(
      `mdsc: --currency ${shown}: ${ordinals[index]} code ${escapeTerminalText(JSON.stringify(code))}: ` +
        `${parsed.error.issues[0]?.message ?? 'invalid currency'}`,
    )
    return { ok: false, exitCode: 2 }
  }
  return { ok: true, currencies: [codes[0], codes[1]] }
}

/** The ignored-columns note names at most this many columns or keys, then says how many more. */
const MAX_IGNORED_NAMES = 10
/** A column or key name longer than this many characters is cut in the note. */
const MAX_IGNORED_NAME_LENGTH = 80

/**
 * One name for the ignored-columns note, quoted and escaped. A name longer than
 * MAX_IGNORED_NAME_LENGTH characters (code points, so a cut never splits one) keeps its start,
 * followed by `…` and its full length outside the quotes, so the cut is visible.
 */
function formatIgnoredName(name: string): string {
  const characters = [...name]
  if (characters.length <= MAX_IGNORED_NAME_LENGTH) return escapeTerminalText(JSON.stringify(name))
  const start = characters.slice(0, MAX_IGNORED_NAME_LENGTH).join('')
  return `${escapeTerminalText(JSON.stringify(start))}… (${characters.length} characters)`
}

/**
 * Non-fatal input note: CSV columns or JSON bar keys the reader does not use are named once per
 * file on stderr, so they are not dropped silently. The note names the first MAX_IGNORED_NAMES in
 * the order the reader gives them and counts the rest; the library callback still gets them all.
 * stdout (and so the JSON and Markdown reports) is unchanged.
 */
function reportIgnoredColumns(path: string): (columns: string[]) => void {
  const what = extname(path).toLowerCase() === '.json' ? 'JSON bar key(s)' : 'CSV column(s)'
  return (columns) => {
    const named = columns.slice(0, MAX_IGNORED_NAMES).map(formatIgnoredName).join(', ')
    const more = columns.length - MAX_IGNORED_NAMES
    console.error(
      `mdsc: note — ignored ${what} in ${escapeTerminalText(path)}: ${named}${more > 0 ? `, and ${more} more` : ''}`,
    )
  }
}

/**
 * Non-fatal input note: when --currency gives a code and the file (a JSON dataset) carries its own
 * valid currency that differs from it, the file's currency is the one used. Says so once per file
 * on stderr; nothing when the flag is absent, the codes are equal or the file has no valid currency.
 */
function reportFileCurrency(path: string, flag: string | undefined, raw: unknown): void {
  if (typeof raw !== 'object' || raw === null) return
  reportOwnCurrency(`${escapeTerminalText(path)} has`, flag, (raw as { currency?: unknown }).currency)
}

/**
 * The same note for `compare --providers`: when --currency gives a code and the provider sent a valid
 * currency of its own that differs from it, the provider's currency is the one used. Once per provider.
 */
function reportProviderCurrency(name: string, flag: string | undefined, own: unknown): void {
  reportOwnCurrency(`provider ${escapeTerminalText(name)} sent`, flag, own)
}

/** Prints `mdsc: note — <subject> its own currency …` when `own` is a valid currency that differs from the flag. */
function reportOwnCurrency(subject: string, flag: string | undefined, own: unknown): void {
  if (flag === undefined || own === flag || !currencySchema.safeParse(own).success) return
  console.error(
    `mdsc: note — ${subject} its own currency ${escapeTerminalText(JSON.stringify(own))}: ` +
      `used it, not --currency ${escapeTerminalText(JSON.stringify(flag))}`,
  )
}

/** True for Node's ENOENT ("no such file or directory") errors. */
function isFileNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
}

const program = new Command()

program
  .name('mdsc')
  .description('Trust layer for market data — validate, score and explain anomalies')
  .version(version)
  // Set before the subcommands are added so they inherit it. commander calls outputError only
  // for the errors its parser detects (unknown option or command, missing option value or
  // required option, extra arguments), never for --help or --version, and then exits 1.
  .configureOutput({
    outputError: (message, write) => {
      write(message)
      write(`${NOTE_USAGE_ERROR}\n`)
    },
  })
  // `mdsc help <unknown>` prints the help on stderr as an error (exit 1) without calling
  // outputError, so the usage-error notice follows that help here. Help asked for on purpose
  // (`mdsc help`, `--help`, bare `mdsc`) goes to stdout with error false and gets no notice.
  .on('afterHelp', (context: { error: boolean; write: (text: string) => void }) => {
    if (context.error) context.write(`${NOTE_USAGE_ERROR}\n`)
  })

program
  .command('check')
  .description('Check market data against the rule corpus (from a file, or fetched from a provider)')
  .option('--file <path>', 'path to a .csv or .json file')
  .option('--provider <name>', 'fetch from a provider instead (e.g. yahoo, alpha-vantage)')
  .option(
    '--symbol <symbol>',
    'symbol to fetch (required with --provider); for files, a fallback used only when the file has no symbol (a JSON dataset\'s own symbol wins)',
  )
  .option('--range <range>', 'history range for providers, e.g. 1mo, 1y, 5y', '1y')
  .option('--source <source>', 'data source name for provenance (files only; a JSON dataset\'s own source wins)')
  .option(
    '--currency <code>',
    'trading currency of a file, ISO 4217 three uppercase letters (e.g. USD, GBX for pence); files only; a currency already in a JSON file wins',
  )
  .option('--format <format>', 'output format: table | json | markdown', 'table')
  .option('--config <path>', 'path to a config file (default: ./mdsc.config.json if present)')
  .option('--fail-on <severity>', 'exit 1 on findings at or above: critical | warning | info')
  .option('--min-score <n>', 'exit 1 when the sanity_score is below n (0-100)')
  .option('--save', 'append the result to the audit history (.mdsc/history/)')
  .option('--history-dir <dir>', 'history directory', DEFAULT_HISTORY_DIR)
  .option('--html <path>', 'also write a self-contained HTML dashboard to this path')
  .action(async (options: {
    file?: string
    provider?: string
    symbol?: string
    range: string
    source?: string
    currency?: string
    format: string
    config?: string
    failOn?: string
    minScore?: string
    save?: boolean
    historyDir: string
    html?: string
  }) => {
    const flags = validateCommonFlags(options)
    if (typeof flags === 'number') {
      process.exitCode = flags
      return
    }
    const invalidCurrency = validateCurrencyFlag(options.currency, CHECK_TWO_CURRENCIES_HINT)
    if (invalidCurrency !== null) {
      process.exitCode = invalidCurrency
      return
    }
    const { format, failOn } = flags
    try {
      const config = await loadConfig(options.config)

      let raw: unknown
      if (options.provider) {
        if (!options.symbol) {
          console.error('mdsc: --symbol is required when using --provider')
          process.exitCode = 2
          return
        }
        raw = await getConnector(options.provider).fetchDaily(options.symbol, { range: options.range })
      } else if (options.file) {
        try {
          raw = await ingestFile(options.file, {
            symbol: options.symbol,
            source: options.source,
            currency: options.currency,
            onIgnoredColumns: reportIgnoredColumns(options.file),
          })
          reportFileCurrency(options.file, options.currency, raw)
        } catch (error) {
          if (isFileNotFound(error)) throw new Error(`cannot read file '${options.file}': file not found`, { cause: error })
          throw error
        }
      } else {
        console.error('mdsc: provide --file <path> or --provider <name> --symbol <symbol>')
        process.exitCode = 2
        return
      }

      const report = buildReport(raw, config.checker)
      const dataset = marketDataSetSchema.safeParse(raw)
      const coverage: DatasetCoverage | undefined = dataset.success
        ? {
            bars: dataset.data.bars.length,
            dividends: dataset.data.dividends?.length ?? 0,
            splits: dataset.data.splits?.length ?? 0,
          }
        : undefined
      if (format === 'json') {
        console.log(JSON.stringify(report, null, 2))
      } else if (format === 'markdown') {
        console.log(renderReportMarkdown(report))
      } else {
        printTable(report, coverage)
      }

      if (options.html) {
        await writeFileSecurely(
          options.html,
          renderCheckHtml(report, dataset.success ? { dataset: dataset.data } : {}),
        )
        console.error(`mdsc: HTML dashboard written to ${escapeTerminalText(options.html)}`)
      }

      if (options.save) {
        const path = await appendHistory(options.historyDir, historyEntryFromReport(report))
        console.error(`mdsc: saved to audit history (${escapeTerminalText(path)})`)
      }

      process.exitCode = evaluateGating(report.summary, report.sanity_score, { failOn, minScore: options.minScore })
    } catch (error) {
      console.error(`mdsc: ${formatTerminalError(error)}`)
      process.exitCode = 2
    }
  })

program
  .command('compare')
  .description('Compare two sources for the same symbol (providers or local files)')
  .option('--symbol <symbol>', 'symbol to fetch from both providers')
  .option('--providers <a,b>', 'two providers, e.g. yahoo,alpha-vantage')
  .option('--files <a,b>', 'two local files (.csv/.json) to compare')
  .option(
    '--currency <code[,code]>',
    'trading currency of the two sources, ISO 4217 three uppercase letters (e.g. USD, GBX for pence): one code for both, ' +
      'or two separated by a comma in the order of --files or --providers (e.g. GBX,GBP); only a fallback: ' +
      'a currency already in a JSON file, or sent by the provider, wins',
  )
  .option('--range <range>', 'history range for providers, e.g. 1mo, 1y, 5y', '1y')
  .option('--format <format>', 'output format: table | json | markdown', 'table')
  .option('--config <path>', 'path to a config file (default: ./mdsc.config.json if present)')
  .option('--fail-on <severity>', 'exit 1 on findings at or above: critical | warning | info')
  .option('--min-score <n>', 'exit 1 when the consistency_score is below n (0-100)')
  .option('--html <path>', 'also write a self-contained HTML dashboard to this path')
  .action(async (options: {
    symbol?: string
    providers?: string
    files?: string
    currency?: string
    range: string
    format: string
    config?: string
    failOn?: string
    minScore?: string
    html?: string
  }) => {
    const flags = validateCommonFlags(options)
    if (typeof flags === 'number') {
      process.exitCode = flags
      return
    }
    const currencyFlag = parseCompareCurrencyFlag(options.currency)
    if (!currencyFlag.ok) {
      process.exitCode = currencyFlag.exitCode
      return
    }
    const { format, failOn } = flags
    try {
      if (options.files !== undefined && options.providers !== undefined) {
        throw new Error('--files and --providers cannot be used together')
      }

      let input:
        | { mode: 'files'; values: [string, string] }
        | { mode: 'providers'; values: [string, string]; symbol: string }
      if (options.files !== undefined) {
        const entries = options.files.split(',').map((entry) => entry.trim())
        if (entries.length !== 2 || !entries[0] || !entries[1]) {
          throw new Error(
            '--files needs exactly two paths separated by a comma, e.g. --files "a.csv,b.csv". ' +
              'On PowerShell the quotes are required — an unquoted comma is swallowed by the shell.',
          )
        }
        input = { mode: 'files', values: [entries[0], entries[1]] }
      } else {
        if (!options.symbol) throw new Error('--symbol is required when comparing providers')
        const entries = (options.providers ?? '').split(',').map((entry) => entry.trim())
        if (entries.length !== 2 || !entries[0] || !entries[1]) {
          throw new Error(
            '--providers needs two providers, e.g. --providers "yahoo,alpha-vantage". ' +
              'On PowerShell the quotes are required — an unquoted comma is swallowed by the shell. ' +
              `Status: ${connectorStatus()
                .map((status) => `${status.name} (${status.available ? 'ready' : `requires ${status.requires}`})`)
                .join(', ')}`,
          )
        }
        input = { mode: 'providers', values: [entries[0], entries[1]], symbol: options.symbol }
      }

      const config = await loadConfig(options.config)
      let a: MarketDataSet
      let b: MarketDataSet

      if (input.mode === 'files') {
        const [fileA, fileB] = input.values
        const [currencyA, currencyB] = currencyFlag.currencies
        const read = async (path: string, currency: string | undefined) => {
          const raw = await ingestFile(path, { source: basename(path), currency, onIgnoredColumns: reportIgnoredColumns(path) })
          reportFileCurrency(path, currency, raw)
          return raw
        }
        const parsedA = marketDataSetSchema.safeParse(await read(fileA, currencyA))
        if (!parsedA.success) {
          printCompareSchemaError('a', fileA, parsedA.error.issues)
          process.exitCode = 2
          return
        }
        const parsedB = marketDataSetSchema.safeParse(await read(fileB, currencyB))
        if (!parsedB.success) {
          printCompareSchemaError('b', fileB, parsedB.error.issues)
          process.exitCode = 2
          return
        }
        a = parsedA.data
        b = parsedB.data
      } else {
        const [nameA, nameB] = input.values
        const [currencyA, currencyB] = currencyFlag.currencies
        // --currency is a fallback here too: it fills only a dataset with no currency, and a currency the
        // provider sent wins on its own side (with a note when it differs from the code given).
        const fetchSide = async (name: string, currency: string | undefined): Promise<MarketDataSet> => {
          const dataset = await getConnector(name).fetchDaily(input.symbol, { range: options.range })
          reportProviderCurrency(name, currency, dataset.currency)
          return dataset.currency === undefined && currency !== undefined ? { ...dataset, currency } : dataset
        }
        a = await fetchSide(nameA, currencyA)
        b = await fetchSide(nameB, currencyB)
        // 1.x compares provider data without validating it; 2.0 validates both sides, as with --files.
        if (![a, b].every((dataset) => marketDataSetSchema.safeParse(dataset).success)) {
          console.error(NOTE_COMPARE_INVALID_INPUT)
        }
      }

      const report = compareDatasets(a, b, config.compare)
      if (format === 'json') {
        console.log(JSON.stringify(report, null, 2))
      } else if (format === 'markdown') {
        console.log(renderCompareMarkdown(report))
      } else {
        printComparison(report)
      }

      if (options.html) {
        await writeFileSecurely(options.html, renderCompareHtml(report, { a, b }))
        console.error(`mdsc: HTML dashboard written to ${escapeTerminalText(options.html)}`)
      }

      process.exitCode = evaluateGating(report.summary, report.consistency_score, { failOn, minScore: options.minScore })
    } catch (error) {
      console.error(`mdsc: ${formatTerminalError(error)}`)
      process.exitCode = 2
    }
  })

program
  .command('history')
  .description('Show the audit history of a symbol (score evolution over time)')
  .requiredOption('--symbol <symbol>', 'symbol to look up')
  .option('--limit <n>', 'max entries to show', '20')
  .option('--format <format>', 'output format: table | json', 'table')
  .option('--history-dir <dir>', 'history directory', DEFAULT_HISTORY_DIR)
  .action(async (options: { symbol: string; limit: string; format: string; historyDir: string }) => {
    // Validate before touching the history directory, like check/compare do.
    const limit = parseLimit(options.limit)
    if (limit === null) {
      console.error('mdsc: --limit must be a whole number of at least 1')
      process.exitCode = 2
      return
    }
    const format = parseFormat(options.format, ['table', 'json'])
    if (format === null) {
      process.exitCode = 2
      return
    }
    try {
      const entries = await readHistory(options.historyDir, options.symbol, limit)
      if (format === 'json') {
        // Always a JSON document, even with no history, so scripts can parse it.
        console.log(JSON.stringify({ symbol: options.symbol, entries }, null, 2))
        return
      }
      const symbol = escapeTerminalText(options.symbol)
      if (entries.length === 0) {
        console.log(`\nNo audit history for ${symbol}. Run: mdsc check --provider yahoo --symbol ${symbol} --save\n`)
        return
      }
      console.log(`\nAudit history — ${symbol}\n`)
      console.log(formatHistory(entries))
      console.log()
    } catch (error) {
      console.error(`mdsc: ${formatTerminalError(error)}`)
      process.exitCode = 2
    }
  })

program
  .command('rules [id]')
  .description('List the rule catalog with severities, dimensions and references. With [id], print only that rule (case-insensitive).')
  .option('--format <format>', 'output format: table | json', 'table')
  .action((id: string | undefined, options: { format: string }) => {
    const format = parseFormat(options.format, ['table', 'json'])
    if (format === null) {
      process.exitCode = 2
      return
    }
    // Single-rule lookup: case-insensitive match in both registries.
    // See #74 — `mdsc rules SERIES_TAIL_TRUNCATED` should print only that rule.
    if (id !== undefined) {
      const needle = id.toLowerCase()
      const match = registry.find((r) => r.meta.id.toLowerCase() === needle)
        ?? compareRegistry.find((r) => r.meta.id.toLowerCase() === needle)
      if (!match) {
        // Suggest up to 3 ids that share the longest common prefix with the
        // user's input (case-insensitive). The intent is "did you mean one of
        // these similar ids?" — e.g. `mdsc rules SPLIT_NOTHING_LIKE_THIS`
        // should suggest SPLIT_NOT_ADJUSTED, SPLIT_MISMATCH, etc., all of
        // which share the "SPLIT" prefix.
        const allIds = [...registry, ...compareRegistry].map((r) => r.meta.id)
        const suggestions = allIds
          .map((rid) => {
            const r = rid.toLowerCase()
            // Length of the common prefix between rid and the user's input.
            let i = 0
            while (i < r.length && i < needle.length && r[i] === needle[i]) i++
            return { id: rid, prefixLen: i }
          })
          .filter((s) => s.prefixLen >= 3) // at least 3 chars in common
          .sort((a, b) => b.prefixLen - a.prefixLen)
          .slice(0, 3)
          .map((s) => s.id)
        const suggestionText = suggestions.length > 0
          ? `\nmdsc: did you mean one of: ${suggestions.join(', ')}?`
          : ''
        console.error(`mdsc: unknown rule "${escapeTerminalText(id)}"${suggestionText}`)
        console.error(NOTE_RULES_UNKNOWN_ID)
        process.exitCode = 1
        return
      }
      if (format === 'json') {
        // Single rule's meta as a top-level object (not an array).
        console.log(JSON.stringify(match.meta, null, 2))
        return
      }
      // Table format for a single rule: reuse the per-rule block used by the
      // catalog listing, but skip the "N single-source rules" header (it would
      // be misleading for a single-rule lookup).
      const { id: rid, severity, dimension, description, defaultParams, references } = match.meta
      console.log(`\n  ${rid}  [${severity} · ${dimension}]`)
      console.log(`    ${description}`)
      const params = Object.entries(defaultParams)
        .map(([key, value]) => `${key}=${value}`)
        .join(', ')
      if (params) console.log(`    defaults: ${params}`)
      for (const reference of references) console.log(`    ref: ${reference}`)
      console.log()
      return
    }
    if (format === 'json') {
      console.log(
        JSON.stringify(
          {
            single_source: registry.map((rule) => rule.meta),
            compare: compareRegistry.map((rule) => rule.meta),
          },
          null,
          2,
        ),
      )
      return
    }
    console.log(`\n${registry.length} single-source rules\n`)
    for (const rule of registry) {
      const { id, severity, dimension, description, defaultParams, references } = rule.meta
      console.log(`  ${id}  [${severity} · ${dimension}]`)
      console.log(`    ${description}`)
      const params = Object.entries(defaultParams)
        .map(([key, value]) => `${key}=${value}`)
        .join(', ')
      if (params) console.log(`    defaults: ${params}`)
      for (const reference of references) console.log(`    ref: ${reference}`)
    }
    console.log(`\n${compareRegistry.length} compare rules\n`)
    for (const rule of compareRegistry) {
      const { id, severity, dimension, description, defaultParams, references } = rule.meta
      console.log(`  ${id}  [${severity} · ${dimension}]`)
      console.log(`    ${description}`)
      const params = Object.entries(defaultParams)
        .map(([key, value]) => `${key}=${value}`)
        .join(', ')
      if (params) console.log(`    defaults: ${params}`)
      for (const reference of references) console.log(`    ref: ${reference}`)
    }
    console.log()
  })

program
  .command('providers')
  .description('List available data providers, their status and daily request cap')
  .option('--format <format>', 'output format: table | json', 'table')
  .action((options: { format: string }) => {
    const format = parseFormat(options.format, ['table', 'json'])
    if (format === null) {
      process.exitCode = 2
      return
    }
    const statuses = connectorStatus()
    if (format === 'json') {
      console.log(
        JSON.stringify(
          statuses.map((status) => ({
            name: status.name,
            available: status.available,
            requires: status.requires,
            daily_request_limit: status.dailyRequestLimit,
          })),
          null,
          2,
        ),
      )
      return
    }
    console.log()
    for (const status of statuses) {
      const cap = status.dailyRequestLimit === null ? '' : ` · ${status.dailyRequestLimit} requests/day`
      const state = status.available ? `ready${cap}` : `unavailable — requires ${status.requires}`
      console.log(`  ${status.name.padEnd(16)} ${state}`)
    }
    console.log()
  })

program
  .command('schema [name]')
  .description(`Print the JSON Schema of a --format json report: ${REPORT_SCHEMA_NAMES.join(' | ')}`)
  .action((name: string | undefined) => {
    const known = REPORT_SCHEMA_NAMES as readonly string[]
    if (name === undefined || !known.includes(name.toLowerCase())) {
      const given = name === undefined ? 'no schema name given' : `unknown schema "${escapeTerminalText(name)}"`
      console.error(`mdsc: ${given}; must be one of: ${REPORT_SCHEMA_NAMES.join(', ')}`)
      process.exitCode = 2
      return
    }
    console.log(JSON.stringify(reportJsonSchema(name.toLowerCase() as ReportSchemaName), null, 2))
  })

// Bare `mdsc` with no subcommand prints help to stdout and exits 0 — asking
// what the tool does is not an error.
if (process.argv.length > 2) {
  program.parse()
} else {
  program.outputHelp()
}
