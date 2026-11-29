import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { beforeAll, describe, expect, it } from 'vitest'
import { ensureFreshBuild, REPO_ROOT } from './helpers/built-cli'

/**
 * The public API of the BUILT package: what `import … from 'market-data-sanity-checker'`
 * resolves to (dist/index.js and dist/index.d.ts, built in beforeAll when missing or stale, see
 * tests/helpers/built-cli.ts), and the entry points package.json exports.
 *
 * Changing these lists is a decision, not a test fix (RELEASING.md, rule 1): adding a name is a
 * minor version, with a changeset; removing or renaming one breaks users and only happens in a
 * major, after a deprecation (RELEASING.md, rule 11). Update the list in the pull request that
 * makes that decision, and say so in its description.
 */

/** Runtime exports of dist/index.js (values: functions, classes, schemas, constants). */
const VALUE_EXPORTS = [
  'ConfigError',
  'ConnectorError',
  'DEFAULT_HISTORY_DIR',
  'IngestError',
  'SEVERITY_ORDER',
  'SEVERITY_PENALTY',
  'alphaVantage',
  'appendHistory',
  'barSchema',
  'buildCompareContext',
  'buildDataProfile',
  'checkMarketData',
  'checkReportSchema',
  'compareDatasets',
  'compareRegistry',
  'compareReportSchema',
  'computeSanityScore',
  'connectorStatus',
  'connectors',
  'currencySchema',
  'dividendSchema',
  'formatHistory',
  'fundamentalsSchema',
  'getConnector',
  'historyEntryFromReport',
  'identifiersSchema',
  'ingestFile',
  'loadConfig',
  'marketDataSetSchema',
  'parseAlphaVantageDaily',
  'parseMarketDataJson',
  'parseOhlcvCsv',
  'parseYahooChart',
  'readHistory',
  'registry',
  'renderCheckHtml',
  'renderCompareHtml',
  'renderCompareMarkdown',
  'renderReportMarkdown',
  'runCompareRules',
  'runRules',
  'splitSchema',
  'summarize',
  'yahoo',
]

/** Names exported only as types by dist/index.d.ts. */
const TYPE_ONLY_EXPORTS = [
  'Bar',
  'CheckerConfig',
  'CompareConfig',
  'CompareRule',
  'CompareRuleMeta',
  'ComparisonReport',
  'Connector',
  'ConnectorStatus',
  'Dividend',
  'FetchOptions',
  'Finding',
  'Fundamentals',
  'HistoryEntry',
  'Identifiers',
  'IngestOptions',
  'MarketDataSet',
  'MdscConfig',
  'QualityDimension',
  'RecommendedAction',
  'ReportedFinding',
  'Rule',
  'RuleContext',
  'RuleMeta',
  'RuleOverride',
  'SanityReport',
  'Severity',
  'Split',
]

/** Every name dist/index.d.ts exports: the values (declared there too) and the type-only names. */
const ALL_DECLARED_EXPORTS = [...VALUE_EXPORTS, ...TYPE_ONLY_EXPORTS]

const PACKAGE_EXPORT_KEYS = ['.', './schemas/check-report.v1.json', './schemas/compare-report.v1.json']

const sorted = (names: Iterable<string>) => [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

/** Fails with the names added and removed against the expected list, not only a long diff. */
function expectSameNames(kind: string, actual: string[], expected: string[]): void {
  const added = sorted(actual.filter((name) => !expected.includes(name)))
  const removed = sorted(expected.filter((name) => !actual.includes(name)))
  const message =
    `${kind} changed. Added: ${added.length > 0 ? added.join(', ') : 'none'}. ` +
    `Removed: ${removed.length > 0 ? removed.join(', ') : 'none'}. ` +
    'Changing the public API is a decision (RELEASING.md rule 1; removals only in a major): ' +
    'update the list in tests/public-api.test.ts only in the pull request that makes it.'
  expect({ added, removed }, message).toEqual({ added: [], removed: [] })
  expect(sorted(actual), message).toEqual(sorted(expected))
}

/** All export names of a declaration file, types included, as the TypeScript compiler sees them. */
function declaredExports(file: string): string[] {
  const program = ts.createProgram([file], {
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  })
  const source = program.getSourceFile(file)
  if (source === undefined) throw new Error(`TypeScript could not load ${file}`)
  const checker = program.getTypeChecker()
  const moduleSymbol = checker.getSymbolAtLocation(source)
  if (moduleSymbol === undefined) throw new Error(`${file} is not a module`)
  return checker.getExportsOfModule(moduleSymbol).map((symbol) => symbol.getName())
}

beforeAll(async () => {
  await ensureFreshBuild()
}, 180_000)

describe('public API of the built package', () => {
  it('dist/index.js exports exactly the expected values', async () => {
    const entry = (await import(pathToFileURL(join(REPO_ROOT, 'dist', 'index.js')).href)) as Record<string, unknown>
    expectSameNames('The value exports of dist/index.js', Object.keys(entry), VALUE_EXPORTS)
  })

  it('dist/index.d.ts exports exactly the expected names, types included', () => {
    expectSameNames(
      'The exports of dist/index.d.ts',
      declaredExports(join(REPO_ROOT, 'dist', 'index.d.ts')),
      ALL_DECLARED_EXPORTS,
    )
  })

  it('package.json exports exactly the expected entry points', async () => {
    const manifest = JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8')) as {
      exports: Record<string, unknown>
    }
    expectSameNames('The "exports" keys of package.json', Object.keys(manifest.exports), PACKAGE_EXPORT_KEYS)
  })
})
