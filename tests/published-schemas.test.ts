import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Ajv2020 } from 'ajv/dist/2020.js'
import type { ValidateFunction } from 'ajv/dist/2020.js'
import addFormatsPlugin from 'ajv-formats'
import type { FormatsPlugin } from 'ajv-formats'
import { beforeAll, describe, expect, it } from 'vitest'
import { ensureFreshBuild } from './helpers/built-cli'
import { marketDataSetSchema } from '../src/schema/market-data'
import { parseMarketDataJson } from '../src/ingest/index'
import { checkMarketData } from '../src/checker'
import { compareDatasets } from '../src/compare/comparator'
import type { ComparisonReport } from '../src/compare/comparator'
import type { SanityReport } from '../src/report/types'

/**
 * The published JSON Schemas (schemas/*.v1.json) checked with an independent
 * validator: Ajv in strict draft 2020-12 mode with ajv-formats. The zod schemas
 * they are generated from are tested in tests/report-schema.test.ts; this file
 * catches a gap in the zod-to-JSON-Schema translation, which is what users get.
 *
 * It also checks that no report repeats a rule id in `findings`: the score and
 * the summary count one penalty per finding (src/scoring/score.ts), so a rule
 * reported twice would be penalized twice.
 */

const execFileAsync = promisify(execFile)
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const CLI = join(REPO_ROOT, 'dist', 'cli.js')
const fixturesDir = join(REPO_ROOT, 'tests', 'fixtures')
const goldenDir = join(REPO_ROOT, 'tests', 'golden')
const fixture = (name: string) => join(fixturesDir, name)
const CLI_TIMEOUT_MS = 30_000

// ajv-formats is CommonJS; under ESM its default export may arrive wrapped.
const addFormats = ((addFormatsPlugin as unknown as { default?: FormatsPlugin }).default ?? addFormatsPlugin) as FormatsPlugin

async function compilePublished(file: string): Promise<ValidateFunction> {
  // Strict mode, with union types allowed: `where` values are `type: ["string", "number"]`,
  // valid draft 2020-12 that strict Ajv only accepts with this opt-in.
  const ajv = new Ajv2020({ strict: true, allowUnionTypes: true, allErrors: true })
  addFormats(ajv)
  const schema = JSON.parse(await readFile(join(REPO_ROOT, 'schemas', file), 'utf8')) as Record<string, unknown>
  return ajv.compile(schema)
}

let validateCheck: ValidateFunction
let validateCompare: ValidateFunction

beforeAll(async () => {
  validateCheck = await compilePublished('check-report.v1.json')
  validateCompare = await compilePublished('compare-report.v1.json')
})

function expectValid(validate: ValidateFunction, report: unknown, label: string): void {
  const ok = validate(report)
  expect(ok, `${label}: ${JSON.stringify(validate.errors)}`).toBe(true)
}

/** Instance paths Ajv rejects `value` at (empty when it is accepted). */
function rejectedPaths(validate: ValidateFunction, value: unknown): string[] {
  return validate(value) ? [] : (validate.errors ?? []).map((error) => error.instancePath)
}

function expectUniqueRules(report: { findings: ReadonlyArray<{ rule: string }> }, label: string): void {
  const rules = report.findings.map((finding) => finding.rule)
  const repeated = rules.filter((rule, index) => rules.indexOf(rule) !== index)
  expect(repeated, `${label} repeats rule ids`).toEqual([])
}

async function loadFixture(name: string) {
  return marketDataSetSchema.parse(parseMarketDataJson(await readFile(fixture(name), 'utf8')))
}

const goldenFixtures = await Promise.all(
  (await readdir(goldenDir))
    .filter((name) => name.endsWith('.golden.json'))
    .sort()
    .map(async (name) => {
      const golden = JSON.parse(await readFile(join(goldenDir, name), 'utf8')) as { fixture: string }
      return golden.fixture
    }),
)

/** Each golden fixture against itself and against the next one (wrapping round). */
const comparePairs: Array<[string, string]> = goldenFixtures.flatMap((name, index) => [
  [name, name] as [string, string],
  [name, goldenFixtures[(index + 1) % goldenFixtures.length]!] as [string, string],
])

/** Bars whose timestamps at `badIndexes` are not dates: one structural issue each. */
function datasetWithBadTimestamps(count: number, badIndexes: readonly number[]) {
  return {
    symbol: 'BAD',
    source: 'test',
    bars: Array.from({ length: count }, (_, index) => ({
      timestamp: badIndexes.includes(index)
        ? `not-a-date-${index}`
        : new Date(Date.UTC(2024, 0, index + 1)).toISOString().slice(0, 10),
      open: 1, high: 1, low: 1, close: 1,
    })),
  }
}

describe('published JSON schemas: Ajv 2020 strict mode', () => {
  it('both schema files compile', () => {
    expect(typeof validateCheck).toBe('function')
    expect(typeof validateCompare).toBe('function')
  })

  it('accepts the check report of every golden fixture', async () => {
    expect(goldenFixtures.length).toBeGreaterThan(0)
    for (const name of goldenFixtures) {
      expectValid(validateCheck, checkMarketData(await loadFixture(name)), name)
    }
  })

  it('accepts compare reports between golden fixtures', async () => {
    expect(comparePairs.length).toBe(goldenFixtures.length * 2)
    for (const [a, b] of comparePairs) {
      expectValid(validateCompare, compareDatasets(await loadFixture(a), await loadFixture(b)), `${a} vs ${b}`)
    }
  })

  describe('rejects what the zod schemas reject (tests/report-schema.test.ts)', () => {
    const finding = { rule: 'SPLIT_NOT_ADJUSTED', severity: 'critical', action: 'block', dimension: 'validity', explanation: 'x', occurrences: 3 } as const
    const check: SanityReport = {
      symbol: 'X',
      source: 'test',
      sanity_score: 60,
      findings: [finding],
      summary: { critical: 1, warning: 0, info: 0 },
      generated_at: '2026-11-27T00:00:00.000Z',
    }
    const compare: ComparisonReport = {
      symbol: 'X',
      sources: ['a', 'b'],
      consistency_score: 100,
      compared_dates: 10,
      only_in: { a: 0, b: 2 },
      findings: [],
      summary: { critical: 0, warning: 0, info: 0 },
      generated_at: '2026-11-27T00:00:00.000Z',
    }

    it('accepts the valid baselines, including boundary values', () => {
      expectValid(validateCheck, check, 'check baseline')
      expectValid(validateCompare, compare, 'compare baseline')
      expectValid(validateCheck, { ...check, sanity_score: 0 }, 'score 0')
      expectValid(validateCheck, { ...check, sanity_score: 100 }, 'score 100')
      expectValid(validateCheck, { ...check, findings: [{ ...finding, occurrences: 1 }] }, 'occurrences 1')
      expectValid(validateCheck, { ...check, generated_at: '2026-11-27T01:00:00+01:00' }, 'offset timestamp')
    })

    it('rejects a fractional count', () => {
      expect(rejectedPaths(validateCheck, { ...check, summary: { ...check.summary, critical: 1.5 } })).toContain('/summary/critical')
      expect(rejectedPaths(validateCompare, { ...compare, compared_dates: 9.5 })).toContain('/compared_dates')
      expect(rejectedPaths(validateCompare, { ...compare, only_in: { a: 0.5, b: 2 } })).toContain('/only_in/a')
      expect(rejectedPaths(validateCheck, { ...check, findings: [{ ...finding, occurrences: 2.5 }] })).toContain('/findings/0/occurrences')
    })

    it('rejects a negative count and zero occurrences', () => {
      expect(rejectedPaths(validateCheck, { ...check, summary: { ...check.summary, info: -1 } })).toContain('/summary/info')
      expect(rejectedPaths(validateCheck, { ...check, findings: [{ ...finding, occurrences: 0 }] })).toContain('/findings/0/occurrences')
    })

    it('rejects a score outside 0-100 or fractional', () => {
      expect(rejectedPaths(validateCheck, { ...check, sanity_score: 101 })).toContain('/sanity_score')
      expect(rejectedPaths(validateCheck, { ...check, sanity_score: -5 })).toContain('/sanity_score')
      expect(rejectedPaths(validateCheck, { ...check, sanity_score: 59.5 })).toContain('/sanity_score')
      expect(rejectedPaths(validateCompare, { ...compare, consistency_score: 101 })).toContain('/consistency_score')
    })

    it('rejects a malformed timestamp', () => {
      for (const generated_at of ['27/11/2026', '2026-11-27', '2026-11-27T00:00:00', '2026-02-30T00:00:00Z', 'yesterday']) {
        expect(rejectedPaths(validateCheck, { ...check, generated_at }), generated_at).toContain('/generated_at')
        expect(rejectedPaths(validateCompare, { ...compare, generated_at }), generated_at).toContain('/generated_at')
      }
    })

    it('rejects a lower-case or malformed rule id', () => {
      for (const rule of ['split_not_adjusted', 'Split_Not_Adjusted', '_SPLIT', 'SPLIT_', 'SPLIT__ADJUSTED', '1SPLIT', '']) {
        expect(rejectedPaths(validateCheck, { ...check, findings: [{ ...finding, rule }] }), rule).toContain('/findings/0/rule')
      }
    })

    it('rejects a finding with an unknown severity', () => {
      expect(rejectedPaths(validateCheck, { ...check, findings: [{ ...finding, severity: 'fatal' }] })).toContain('/findings/0/severity')
    })
  })
})

describe('reports carry one finding per rule', () => {
  it('in the check report of every golden fixture', async () => {
    for (const name of goldenFixtures) expectUniqueRules(checkMarketData(await loadFixture(name)), name)
  })

  it('in compare reports between golden fixtures', async () => {
    for (const [a, b] of comparePairs) {
      expectUniqueRules(compareDatasets(await loadFixture(a), await loadFixture(b)), `${a} vs ${b}`)
    }
  })
})

interface CliResult {
  code: number
  stdout: string
  stderr: string
}

async function runCli(args: string[]): Promise<CliResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI, ...args], {
      cwd: REPO_ROOT,
      maxBuffer: 16 * 1024 * 1024,
    })
    return { code: 0, stdout, stderr }
  } catch (error) {
    const failed = error as { code?: unknown; stdout?: unknown; stderr?: unknown }
    if (typeof failed.code !== 'number') throw error
    return {
      code: failed.code,
      stdout: typeof failed.stdout === 'string' ? failed.stdout : '',
      stderr: typeof failed.stderr === 'string' ? failed.stderr : '',
    }
  }
}

describe('published JSON schemas: CLI output', () => {
  let dir: string
  let invalidOne: string
  let invalidThree: string

  beforeAll(async () => {
    await ensureFreshBuild()
    dir = await mkdtemp(join(tmpdir(), 'mdsc-published-schema-'))
    invalidOne = join(dir, 'invalid.json')
    await writeFile(invalidOne, JSON.stringify({ symbol: 'BAD', source: 'test', bars: [{ timestamp: 'x', open: 'a' }] }), 'utf8')
    invalidThree = join(dir, 'three-bad.json')
    await writeFile(invalidThree, JSON.stringify(datasetWithBadTimestamps(5, [1, 3, 4])), 'utf8')
    return async () => {
      await rm(dir, { recursive: true, force: true })
    }
  }, 180_000)

  it('mdsc check --format json validates, including the blocked SCHEMA_INVALID reports', async () => {
    const files = [
      fixture('mob-st-unadjusted-split.json'),
      fixture('ohlcv-valid.csv'),
      fixture('ohlcv-zero-volume-moved.csv'),
      fixture('bars-array.json'),
      invalidOne,
      invalidThree,
    ]
    for (const file of files) {
      const result = await runCli(['check', '--file', file, '--format', 'json'])
      expect(result.code, result.stderr).toBeLessThan(2)
      const report = JSON.parse(result.stdout) as SanityReport
      expectValid(validateCheck, report, file)
      expectUniqueRules(report, file)
      if (file === invalidOne || file === invalidThree) {
        expect(report.findings.map((finding) => finding.rule)).toEqual(['SCHEMA_INVALID'])
      }
      // Three structural issues still give one SCHEMA_INVALID finding (#311).
      if (file === invalidThree) expect(report.findings[0]?.occurrences).toBe(3)
    }
  }, CLI_TIMEOUT_MS * 6)

  it.each([
    ['a number symbol', { symbol: 123, source: 'test' }, 'UNKNOWN', 'test'],
    ['an object source', { symbol: 'BAD', source: {} }, 'BAD', 'unknown'],
    ['an empty symbol and an array source', { symbol: '', source: ['x'] }, 'UNKNOWN', 'unknown'],
  ] as const)(
    'mdsc check --format json validates a SCHEMA_INVALID report for a file with %s',
    async (_label, envelope, symbol, source) => {
      const path = join(dir, `envelope-${symbol}-${source}.json`)
      await writeFile(path, JSON.stringify({ ...envelope, bars: [{ timestamp: 'x', open: 'a' }] }), 'utf8')
      const result = await runCli(['check', '--file', path, '--format', 'json'])
      expect(result.code, result.stderr).toBe(1)
      const report = JSON.parse(result.stdout) as SanityReport
      expectValid(validateCheck, report, path)
      expect(report.findings.map((finding) => finding.rule)).toEqual(['SCHEMA_INVALID'])
      expect({ symbol: report.symbol, source: report.source }).toEqual({ symbol, source })
    },
    CLI_TIMEOUT_MS,
  )

  it('mdsc compare --format json validates', async () => {
    for (const [a, b] of [
      ['mob-st-unadjusted-split.json', 'bars-array.json'],
      ['ohlcv-valid.csv', 'ohlcv-zero-volume-moved.csv'],
    ] as const) {
      const result = await runCli(['compare', '--files', `${fixture(a)},${fixture(b)}`, '--format', 'json'])
      expect(result.code, result.stderr).toBeLessThan(2)
      const report = JSON.parse(result.stdout) as ComparisonReport
      expectValid(validateCompare, report, `${a} vs ${b}`)
      expectUniqueRules(report, `${a} vs ${b}`)
    }
  }, CLI_TIMEOUT_MS * 2)
})
