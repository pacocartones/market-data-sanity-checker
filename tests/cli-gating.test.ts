import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { beforeAll, describe, expect, it } from 'vitest'
import { ensureFreshBuild } from './helpers/built-cli'
import type { Finding, ReportedFinding } from '../src/report/types'

/**
 * Platform tests for the compiled CLI: exit codes (CI gating), early flag
 * validation and config overrides. These run `node dist/cli.js` as a real
 * subprocess; the beforeAll builds dist/ when it is missing or older than src/ (tests/helpers/built-cli.ts).
 * Each invocation takes ~1s; timeouts are generous.
 */

const execFileAsync = promisify(execFile)

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const CLI = join(REPO_ROOT, 'dist', 'cli.js')
const fixture = (name: string) => join(REPO_ROOT, 'tests', 'fixtures', name)

const CLI_TIMEOUT_MS = 30_000

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const prefix = await realpath(tmpdir())
  const dir = await mkdtemp(join(prefix, 'mdsc-cli-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

interface CliResult {
  code: number
  stdout: string
  stderr: string
}

const DANGEROUS_TERMINAL_CHARACTERS = ['\u001b', '\u0007', '\r', '\u202e', '\u2066'] as const

function expectTerminalSafeText(text: string): void {
  for (const character of DANGEROUS_TERMINAL_CHARACTERS) expect(text).not.toContain(character)
}

/** Runs the compiled CLI; non-zero exits resolve (not reject) with their code. */
async function runCli(args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<CliResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI, ...args], {
      cwd: options.cwd ?? REPO_ROOT,
      env: options.env ?? process.env,
      maxBuffer: 16 * 1024 * 1024,
    })
    return { code: 0, stdout, stderr }
  } catch (error) {
    const failed = error as { code?: unknown; stdout?: unknown; stderr?: unknown }
    if (typeof failed.code !== 'number') throw error // spawn failure, not an exit code
    return {
      code: failed.code,
      stdout: typeof failed.stdout === 'string' ? failed.stdout : '',
      stderr: typeof failed.stderr === 'string' ? failed.stderr : '',
    }
  }
}

beforeAll(async () => {
  // Self-sufficient: build when dist is missing (clean checkout / CI before the
  // build step runs). shell: true so pnpm resolves on both POSIX and Windows.
  await ensureFreshBuild()
}, 180_000)

describe('check — gating exit codes', () => {
  it('accepts 513 valid corporate actions through check and compare', async () => {
    await withTempDir(async (dir) => {
      const dates = Array.from({ length: 513 }, (_, index) =>
        new Date(Date.UTC(2023, 0, index * 8 + 1)).toISOString().slice(0, 10))
      const first = {
        symbol: 'TEST', source: 'first', currency: 'USD',
        bars: Array.from({ length: 20 }, (_, index) => ({
          timestamp: new Date(Date.UTC(2024, 0, index + 1)).toISOString().slice(0, 10),
          open: 100 + index, high: 100 + index, low: 100 + index, close: 100 + index,
        })),
        dividends: dates.map((exDate, index) => ({ exDate, amount: index + 1 })),
      }
      const second = {
        ...first, source: 'second',
        dividends: first.dividends.map((dividend, index) =>
          index === 512 ? { ...dividend, amount: 1026 } : dividend),
      }
      const a = join(dir, 'first.json')
      const b = join(dir, 'second.json')
      await writeFile(a, JSON.stringify(first), 'utf8')
      await writeFile(b, JSON.stringify(second), 'utf8')
      const checked = await runCli(['check', '--file', a, '--format', 'json', '--fail-on', 'critical'])
      expect(checked.code, `${checked.stderr}\n${checked.stdout}`).toBe(0)
      expect(JSON.parse(checked.stdout).findings.some((finding: { rule: string }) =>
        finding.rule === 'SCHEMA_INVALID')).toBe(false)
      const compared = await runCli(['compare', '--files', `${a},${b}`, '--format', 'json', '--fail-on', 'warning'])
      expect(compared.code).toBe(1)
      const comparison = JSON.parse(compared.stdout)
      expect(comparison.consistency_score).toBe(85)
      expect(comparison.summary.warning).toBe(1)
      expect(comparison.findings.find((finding: { rule: string }) =>
        finding.rule === 'DIVIDEND_MISMATCH')).toMatchObject({
        occurrences: 1, evidence: { exDate: dates[512], amount_a: 513, amount_b: 1026 },
      })
    })
  }, CLI_TIMEOUT_MS)

  it('gates on a later warning occurrence after an info-only stale run', async () => {
    await withTempDir(async (dir) => {
      const dates = [
        '2024-01-02', '2024-01-03', '2024-01-04', '2024-01-05',
        '2024-01-08', '2024-01-09', '2024-01-10', '2024-01-11', '2024-01-12',
        '2024-01-15', '2024-01-16', '2024-01-17', '2024-01-18', '2024-01-19',
      ]
      const bars = dates.map((timestamp, index) => {
        const close = index < 11 ? 42 : 43
        return { timestamp, open: close, high: close, low: close, close, volume: index < 11 ? 0 : 100 }
      })
      const input = join(dir, 'mixed.json')
      const infoOnly = join(dir, 'info-only.json')
      const config = join(dir, 'mdsc.config.json')
      const data = { symbol: 'TEST', source: 'synthetic', bars }
      await writeFile(input, JSON.stringify(data), 'utf8')
      await writeFile(infoOnly, JSON.stringify({ ...data, bars: bars.slice(0, 11) }), 'utf8')
      await writeFile(config, JSON.stringify({ rules: { STALE_PRICE: { severity: 'info' } } }), 'utf8')

      const mixed = await runCli(['check', '--file', input, '--format', 'json', '--fail-on', 'warning'])
      const report = JSON.parse(mixed.stdout) as {
        findings: Array<{ rule: string; severity: string; action: string; occurrences: number; where: { date: string }; evidence: { sessions: number } }>
        summary: { warning: number }
      }
      expect(mixed.code).toBe(1)
      expect(report.findings.find((finding) => finding.rule === 'STALE_PRICE')).toMatchObject({
        severity: 'warning', action: 'flag', occurrences: 2,
        where: { date: '2024-01-19' }, evidence: { sessions: 3 },
      })
      expect(report.summary.warning).toBeGreaterThanOrEqual(1)

      expect((await runCli(['check', '--file', infoOnly, '--fail-on', 'warning'])).code).toBe(0)
      expect((await runCli(['check', '--file', infoOnly, '--fail-on', 'info'])).code).toBe(1)
      const overridden = await runCli([
        'check', '--file', input, '--format', 'json', '--fail-on', 'warning', '--config', config,
      ])
      expect(overridden.code).toBe(0)
      expect(JSON.parse(overridden.stdout).findings.find((finding: { rule: string }) => finding.rule === 'STALE_PRICE'))
        .toMatchObject({ severity: 'info', action: 'review', occurrences: 2 })
    })
  }, CLI_TIMEOUT_MS)

  it.each([
    ['csv', 'date,open,high,low,close\n2024-01-02T09:30:00-0500,1,1,1,1\n'],
    ['json', JSON.stringify({ symbol: 'X', source: 'synthetic', bars: [{ timestamp: '2024-01-02T09:30:00+0530', open: 1, high: 1, low: 1, close: 1 }] })],
    ['csv', 'date,open,high,low,close\n2024-01-02 14:30:00,1,1,1,1\n'],
    ['csv', 'date,open,high,low,close\n2024-01-02T14:30:00,1,1,1,1\n'],
    ['json', JSON.stringify({ symbol: 'X', source: 'synthetic', bars: [{ timestamp: '2024-01-02T14:30:00', open: 1, high: 1, low: 1, close: 1 }] })],
    ['json', JSON.stringify({ symbol: 'X', source: 'synthetic', bars: [{ timestamp: '2024-01-02 14:30:00', open: 1, high: 1, low: 1, close: 1 }] })],
  ])('accepts a timezone offset without a colon, or a 1.x timezone-less datetime, in a %s file', async (extension, content) => {
    await withTempDir(async (dir) => {
      const path = join(dir, `input.${extension}`)
      await writeFile(path, content, 'utf8')
      const result = await runCli(['check', '--file', path, '--format', 'json'], { cwd: dir })
      expect(result.code).toBe(0)
      const report = JSON.parse(result.stdout) as { findings: Array<{ rule: string }> }
      expect(report.findings.some((finding) => finding.rule === 'SCHEMA_INVALID')).toBe(false)
    })
  }, CLI_TIMEOUT_MS)

  it(
    'exits 1 when a critical finding is present (default gate)',
    async () => {
      const result = await runCli(['check', '--file', fixture('mob-st-unadjusted-split.json')])
      expect(result.code).toBe(1)
      expect(result.stderr).toContain('gate failed')
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'exits 0 on a clean dataset',
    async () => {
      const result = await runCli(['check', '--file', fixture('ohlcv-valid.csv')])
      expect(result.code).toBe(0)
    },
    CLI_TIMEOUT_MS,
  )

  it('keeps non-string schema envelopes in the table gating flow and reports them as UNKNOWN/unknown', async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, 'non-string-envelope.json')
      await writeFile(
        path,
        JSON.stringify({
          symbol: 42,
          source: 7,
          bars: [{ timestamp: '2024-01-02', open: 1, high: 1, low: 1, close: 1 }],
        }),
      )

      const tableResult = await runCli(['check', '--file', path])
      expect(tableResult.code).toBe(1)
      expect(tableResult.stderr).toContain('gate failed')
      expect(tableResult.stdout).toContain('UNKNOWN (unknown) — sanity_score:')
      expect(tableResult.stdout).toContain('SCHEMA_INVALID')

      const jsonResult = await runCli(['check', '--file', path, '--format', 'json'])
      expect(jsonResult.code).toBe(1)
      const report = JSON.parse(jsonResult.stdout) as { symbol?: unknown; source?: unknown }
      // The published check-report schema requires strings; raw numbers are not stringified.
      expect(report.symbol).toBe('UNKNOWN')
      expect(report.source).toBe('unknown')
    })
  })

  it(
    'exits 1 with --fail-on warning when a warning is present',
    async () => {
      const result = await runCli(['check', '--file', fixture('aet-l-currency-scale.json'), '--fail-on', 'warning'])
      expect(result.code).toBe(1)
    },
    CLI_TIMEOUT_MS,
  )

  it.each(['Warning', 'WARNING'])(
    'accepts --fail-on %s (case-insensitive) and gates like --fail-on warning',
    async (value) => {
      const result = await runCli(['check', '--file', fixture('aet-l-currency-scale.json'), '--fail-on', value])
      expect(result.code, result.stderr).toBe(1)
      expect(result.stderr).toMatch(/gate failed — \d+ finding\(s\) at or above --fail-on warning/)
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'exits 1 with --fail-on info when any finding is present',
    async () => {
      const result = await runCli(['check', '--file', fixture('aet-l-currency-scale.json'), '--fail-on', 'info'])
      expect(result.code).toBe(1)
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'exits 1 when the score is below --min-score',
    async () => {
      const result = await runCli(['check', '--file', fixture('aet-l-currency-scale.json'), '--min-score', '90'])
      expect(result.code).toBe(1)
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'exits 0 when the score meets --min-score',
    async () => {
      const result = await runCli(['check', '--file', fixture('aet-l-currency-scale.json'), '--min-score', '80'])
      expect(result.code).toBe(0)
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'prints parseable JSON for the anomalous golden-path fixture before exiting 1',
    async () => {
      await withTempDir(async (dir) => {
        const jsonPath = join(dir, 'report.json')
        const result = await runCli(
          ['check', '--file', fixture('mob-st-unadjusted-split.json'), '--format', 'json'],
          { cwd: dir },
        )

        expect(result.code).toBe(1)
        await writeFile(jsonPath, result.stdout, 'utf8')
        const report = JSON.parse(await readFile(jsonPath, 'utf8')) as {
          symbol?: unknown
          findings?: unknown
        }
        expect(report.symbol).toBe('MOB.ST')
        expect(Array.isArray(report.findings)).toBe(true)
        expect(await readdir(dir)).toEqual(['report.json'])
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'writes a non-empty self-contained HTML report for the anomalous golden-path fixture',
    async () => {
      await withTempDir(async (dir) => {
        const htmlPath = join(dir, 'report.html')
        const result = await runCli(
          ['check', '--file', fixture('mob-st-unadjusted-split.json'), '--html', htmlPath],
          { cwd: dir },
        )

        expect(result.code).toBe(1)
        expect(result.stderr).toContain('HTML dashboard written')
        const html = await readFile(htmlPath, 'utf8')
        expect(html.length).toBeGreaterThan(0)
        expect(html).not.toContain('<script src')
        expect(html).not.toContain('<link')
        const withoutHrefs = html.replace(/href="[^"]*"/g, '')
        expect(withoutHrefs).not.toContain('http://')
        expect(withoutHrefs).not.toContain('https://')
        expect(await readdir(dir)).toEqual(['report.html'])
      })
    },
    CLI_TIMEOUT_MS,
  )
})

describe('check — SCHEMA_INVALID penalizes once per dataset', () => {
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

  const THREE_BAD_PATHS = ['bars.1.timestamp', 'bars.3.timestamp', 'bars.4.timestamp'] as const

  it(
    'reports 3 bad timestamps as one critical finding (score 60, summary.critical 1) with all 3 paths',
    async () => {
      await withTempDir(async (dir) => {
        const path = join(dir, 'three-bad.json')
        await writeFile(path, JSON.stringify(datasetWithBadTimestamps(5, [1, 3, 4])), 'utf8')

        const result = await runCli(['check', '--file', path, '--format', 'json'])
        expect(result.code).toBe(1)
        expect(result.stderr).toContain('gate failed — 1 critical finding(s)')
        const report = JSON.parse(result.stdout) as {
          sanity_score: number
          summary: Record<string, number>
          findings: { rule: string; severity: string; occurrences?: number; explanation: string; evidence?: { issues?: { path: string; message: string }[] } }[]
        }
        expect(report.sanity_score).toBe(60)
        expect(report.summary).toEqual({ critical: 1, warning: 0, info: 0 })
        expect(report.findings).toHaveLength(1)
        const [finding] = report.findings
        expect(finding).toMatchObject({ rule: 'SCHEMA_INVALID', severity: 'critical', occurrences: 3 })
        expect(finding!.evidence?.issues?.map((issue) => issue.path)).toEqual(THREE_BAD_PATHS)
        for (const issuePath of THREE_BAD_PATHS) expect(finding!.explanation).toContain(`"${issuePath}"`)
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'still fails the gate and keeps the score at 60 with --min-score and --fail-on',
    async () => {
      await withTempDir(async (dir) => {
        const path = join(dir, 'three-bad.json')
        await writeFile(path, JSON.stringify(datasetWithBadTimestamps(5, [1, 3, 4])), 'utf8')
        expect((await runCli(['check', '--file', path, '--fail-on', 'info'])).code).toBe(1)
        const minScore = await runCli(['check', '--file', path, '--min-score', '61'])
        expect(minScore.code).toBe(1)
        expect(minScore.stderr).toContain('score 60 below --min-score 61')
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'lists every issue path in the terminal, Markdown and HTML outputs',
    async () => {
      await withTempDir(async (dir) => {
        const path = join(dir, 'three-bad.json')
        await writeFile(path, JSON.stringify(datasetWithBadTimestamps(5, [1, 3, 4])), 'utf8')

        const table = await runCli(['check', '--file', path])
        expect(table.code).toBe(1)
        expect(table.stdout).toContain('sanity_score: 60/100')
        expect(table.stdout).toContain('findings: 1 critical · 0 warning · 0 info')
        expect(table.stdout).toContain('SCHEMA_INVALID ×3')

        const markdown = await runCli(['check', '--file', path, '--format', 'markdown'])
        expect(markdown.code).toBe(1)
        expect(markdown.stdout.split('\n').filter((line) => line.startsWith('| SCHEMA_INVALID'))).toHaveLength(1)

        const htmlPath = join(dir, 'report.html')
        expect((await runCli(['check', '--file', path, '--html', htmlPath])).code).toBe(1)
        const html = await readFile(htmlPath, 'utf8')

        for (const issuePath of THREE_BAD_PATHS) {
          expect(table.stdout).toContain(issuePath)
          expect(markdown.stdout).toContain(issuePath)
          expect(html).toContain(issuePath)
        }
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'reports the total when there are more than 20 issues, still as one penalty',
    async () => {
      await withTempDir(async (dir) => {
        const bad = Array.from({ length: 25 }, (_, index) => index)
        const path = join(dir, 'many-bad.json')
        await writeFile(path, JSON.stringify(datasetWithBadTimestamps(25, bad)), 'utf8')

        const result = await runCli(['check', '--file', path, '--format', 'json'])
        expect(result.code).toBe(1)
        const report = JSON.parse(result.stdout) as {
          sanity_score: number
          summary: Record<string, number>
          findings: { rule: string; occurrences?: number; explanation: string; evidence?: { issues?: unknown[] } }[]
        }
        expect(report.sanity_score).toBe(60)
        expect(report.summary.critical).toBe(1)
        expect(report.findings).toHaveLength(1)
        expect(report.findings[0]).toMatchObject({ rule: 'SCHEMA_INVALID', occurrences: 25 })
        expect(report.findings[0]!.evidence?.issues).toHaveLength(20)
        expect(report.findings[0]!.explanation).toContain('Invalid structure in 25 places')
        expect(report.findings[0]!.explanation).toContain('and 5 more')
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'keeps the single-issue explanation unchanged and reports occurrences 1',
    async () => {
      await withTempDir(async (dir) => {
        const path = join(dir, 'one-bad.json')
        await writeFile(path, JSON.stringify(datasetWithBadTimestamps(3, [2])), 'utf8')

        const result = await runCli(['check', '--file', path, '--format', 'json'])
        expect(result.code).toBe(1)
        const report = JSON.parse(result.stdout) as {
          sanity_score: number
          summary: Record<string, number>
          findings: { occurrences?: number; references?: string[]; where?: { path?: string }; explanation: string }[]
        }
        expect(report.sanity_score).toBe(60)
        expect(report.summary).toEqual({ critical: 1, warning: 0, info: 0 })
        expect(report.findings).toHaveLength(1)
        expect(report.findings[0]!.occurrences).toBe(1)
        expect(report.findings[0]!.references).toEqual(SCHEMA_INVALID_REFERENCES)
        expect(report.findings[0]!.where).toEqual({ path: 'bars.2.timestamp' })
        expect(report.findings[0]!.explanation).toMatch(/^Invalid structure at "bars\.2\.timestamp": /)
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'carries the same references for 3 issues as for 1',
    async () => {
      await withTempDir(async (dir) => {
        const path = join(dir, 'three-bad.json')
        await writeFile(path, JSON.stringify(datasetWithBadTimestamps(5, [1, 3, 4])), 'utf8')
        const result = await runCli(['check', '--file', path, '--format', 'json'])
        const report = JSON.parse(result.stdout) as { findings: { occurrences?: number; references?: string[] }[] }
        expect(report.findings[0]).toMatchObject({ occurrences: 3, references: SCHEMA_INVALID_REFERENCES })
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'shows no ×1 for a single issue in the terminal, Markdown and HTML outputs',
    async () => {
      await withTempDir(async (dir) => {
        const path = join(dir, 'one-bad.json')
        await writeFile(path, JSON.stringify(datasetWithBadTimestamps(3, [2])), 'utf8')

        const table = await runCli(['check', '--file', path])
        expect(table.code).toBe(1)
        expect(table.stdout).toMatch(/SCHEMA_INVALID \[bars\.2\.timestamp\] → block/)
        expect(table.stdout).not.toContain('×')

        const markdown = await runCli(['check', '--file', path, '--format', 'markdown'])
        expect(markdown.code).toBe(1)
        expect(markdown.stdout).not.toContain('×1')

        const htmlPath = join(dir, 'report.html')
        expect((await runCli(['check', '--file', path, '--html', htmlPath])).code).toBe(1)
        const html = await readFile(htmlPath, 'utf8')
        expect(html).not.toContain('class="chip occ"')
        expect(html).not.toContain('×1')
      })
    },
    CLI_TIMEOUT_MS,
  )
})

/** Public URLs SCHEMA_INVALID cites for the input contract (src/cli.ts). */
const SCHEMA_INVALID_REFERENCES = [
  'https://github.com/pacocartones/market-data-sanity-checker/blob/main/README.md#cli',
  'https://github.com/pacocartones/market-data-sanity-checker/blob/main/src/schema/market-data.ts',
]

/**
 * Narrows a reported finding to `ReportedFinding`, failing the test if `references` or
 * `occurrences` is missing (docs/proposals/v2.0.md, C4).
 */
function expectReported(finding: Finding): ReportedFinding {
  expect(Array.isArray(finding.references), `${finding.rule}: references`).toBe(true)
  expect(Number.isInteger(finding.occurrences) && finding.occurrences! >= 1, `${finding.rule}: occurrences`).toBe(true)
  return finding as ReportedFinding
}

/** Only accepts `ReportedFinding`: the compiler rejects a plain `Finding` here. */
function reportedSummary(finding: ReportedFinding): { rule: string; occurrences: number; references: number } {
  return { rule: finding.rule, occurrences: finding.occurrences, references: finding.references.length }
}

describe('every finding the CLI reports is a ReportedFinding', () => {
  it(
    'holds for SCHEMA_INVALID reports (1 and 3 issues), a normal check report and a compare report',
    async () => {
      await withTempDir(async (dir) => {
        const findingsOf = async (args: string[]): Promise<Finding[]> =>
          (JSON.parse((await runCli([...args, '--format', 'json'])).stdout) as { findings: Finding[] }).findings

        const one = join(dir, 'one-bad.json')
        const three = join(dir, 'three-bad.json')
        const bars = (bad: readonly number[], count: number) => ({
          symbol: 'BAD', source: 'test',
          bars: Array.from({ length: count }, (_, index) => ({
            timestamp: bad.includes(index) ? `not-a-date-${index}` : `2024-01-0${index + 1}`,
            open: 1, high: 1, low: 1, close: 1,
          })),
        })
        await writeFile(one, JSON.stringify(bars([2], 3)), 'utf8')
        await writeFile(three, JSON.stringify(bars([1, 3, 4], 5)), 'utf8')

        expect((await findingsOf(['check', '--file', one])).map(expectReported).map(reportedSummary)).toEqual([
          { rule: 'SCHEMA_INVALID', occurrences: 1, references: 2 },
        ])
        expect((await findingsOf(['check', '--file', three])).map(expectReported).map(reportedSummary)).toEqual([
          { rule: 'SCHEMA_INVALID', occurrences: 3, references: 2 },
        ])

        const normal = await findingsOf(['check', '--file', fixture('mob-st-unadjusted-split.json')])
        expect(normal.length).toBeGreaterThan(0)
        for (const finding of normal) reportedSummary(expectReported(finding))

        const compare = await findingsOf([
          'compare', '--files', `${fixture('ohlcv-valid.csv')},${fixture('ohlcv-zero-volume-moved.csv')}`,
        ])
        expect(compare.length).toBeGreaterThan(0)
        for (const finding of compare) reportedSummary(expectReported(finding))
      })
    },
    CLI_TIMEOUT_MS,
  )
})

describe('check — SCHEMA_INVALID with a non-string symbol or source', () => {
  /** One bad bar, so the report is SCHEMA_INVALID; `envelope` sets symbol and source as raw JSON. */
  async function writeInvalid(dir: string, name: string, envelope: Record<string, unknown>): Promise<string> {
    const path = join(dir, name)
    await writeFile(path, JSON.stringify({ ...envelope, bars: [{ timestamp: 'x', open: 'a' }] }), 'utf8')
    return path
  }

  it(
    '--save writes the history under UNKNOWN (number symbol) and keeps source a string (object source)',
    async () => {
      await withTempDir(async (dir) => {
        const historyDir = join(dir, 'history')
        const numberSymbol = await writeInvalid(dir, 'number-symbol.json', { symbol: 123, source: 'test' })
        const objectSource = await writeInvalid(dir, 'object-source.json', { symbol: 'BAD', source: {} })

        for (const path of [numberSymbol, objectSource]) {
          const result = await runCli(['check', '--file', path, '--save', '--history-dir', historyDir])
          expect(result.code, result.stderr).toBe(1)
          expect(result.stderr).toContain('mdsc: saved to audit history')
        }

        expect((await readdir(historyDir)).sort()).toEqual(['BAD.jsonl', 'UNKNOWN.jsonl'])
        const entryOf = async (file: string) =>
          JSON.parse((await readFile(join(historyDir, file), 'utf8')).trim()) as { symbol: unknown; source: unknown }
        expect(await entryOf('UNKNOWN.jsonl')).toMatchObject({ symbol: 'UNKNOWN', source: 'test' })
        expect(await entryOf('BAD.jsonl')).toMatchObject({ symbol: 'BAD', source: 'unknown' })
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'the table, --format markdown and --html show the placeholders and exit 1',
    async () => {
      await withTempDir(async (dir) => {
        const path = await writeInvalid(dir, 'both.json', { symbol: { a: 1 }, source: 42 })

        const table = await runCli(['check', '--file', path])
        expect(table.code, table.stderr).toBe(1)
        expect(table.stdout).toContain('UNKNOWN (unknown) — sanity_score: 60/100')
        expect(table.stdout).not.toContain('[object Object]')

        const markdown = await runCli(['check', '--file', path, '--format', 'markdown'])
        expect(markdown.code, markdown.stderr).toBe(1)
        expect(markdown.stdout).toContain('SCHEMA_INVALID')
        expect(markdown.stdout).toContain('UNKNOWN')

        const html = join(dir, 'report.html')
        const htmlResult = await runCli(['check', '--file', path, '--html', html])
        expect(htmlResult.code, htmlResult.stderr).toBe(1)
        const page = await readFile(html, 'utf8')
        expect(page).toContain('<title>UNKNOWN — sanity report')
        expect(page).not.toContain('[object Object]')
      })
    },
    CLI_TIMEOUT_MS,
  )
})

describe('check — early flag validation (exit 2, no report)', () => {
  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])(
    'rejects --fail-on %s (an inherited Object.prototype name) instead of passing the gate',
    async (name) => {
      const result = await runCli(['check', '--file', fixture('aet-l-currency-scale.json'), '--fail-on', name])
      expect(result.code).toBe(2)
      expect(result.stdout).toBe('')
      expect(result.stderr).toContain('--fail-on must be one of')
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'rejects --fail-on bogus with exit 2 and empty stdout (nothing ran yet)',
    async () => {
      const result = await runCli(['check', '--file', fixture('aet-l-currency-scale.json'), '--fail-on', 'bogus'])
      expect(result.code).toBe(2)
      expect(result.stdout).toBe('')
      expect(result.stderr).toContain('--fail-on must be one of')
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'rejects --min-score out of range with exit 2, the same message and empty stdout',
    async () => {
      for (const value of ['500', '-1', 'abc']) {
        const result = await runCli(['check', '--file', fixture('aet-l-currency-scale.json'), '--min-score', value])
        expect(result.code).toBe(2)
        expect(result.stdout).toBe('')
        expect(result.stderr.trim()).toBe('mdsc: --min-score must be a number between 0 and 100')
      }
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'rejects --fail-on bogus with the exact message',
    async () => {
      const result = await runCli(['check', '--file', fixture('aet-l-currency-scale.json'), '--fail-on', 'bogus'])
      expect(result.code).toBe(2)
      expect(result.stderr.trim()).toBe('mdsc: --fail-on must be one of: critical, warning, info')
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'rejects --format bogus with exit 2',
    async () => {
      const result = await runCli(['check', '--file', fixture('aet-l-currency-scale.json'), '--format', 'bogus'])
      expect(result.code).toBe(2)
      expect(result.stderr).toContain('--format must be one of')
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'accepts --format JSON (case-insensitive) and prints parseable JSON on stdout',
    async () => {
      const result = await runCli(['check', '--file', fixture('aet-l-currency-scale.json'), '--format', 'JSON'])
      expect(result.code).toBe(0)
      const report = JSON.parse(result.stdout) as { symbol?: unknown; sanity_score?: unknown }
      expect(report.symbol).toBe('AET.L')
      expect(typeof report.sanity_score).toBe('number')
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'exits 2 with "cannot read file" when the input file does not exist',
    async () => {
      const result = await runCli(['check', '--file', fixture('no-existe.json')])
      expect(result.code).toBe(2)
      expect(result.stderr).toContain('cannot read file')
    },
    CLI_TIMEOUT_MS,
  )
})

describe('history — --limit validation (exit 2, history not read)', () => {
  const historyLine = (at: string, score: number) =>
    JSON.stringify({
      at,
      symbol: 'AAPL',
      source: 'test',
      sanity_score: score,
      summary: { critical: 0, warning: 0, info: 0 },
      rules: [],
    }) + '\n'

  it.each(['abc', '0', '-3', '2.5'])(
    'rejects --limit %s with exit 2 and empty stdout',
    async (limit) => {
      await withTempDir(async (dir) => {
        await writeFile(join(dir, 'AAPL.jsonl'), historyLine('2026-01-01T00:00:00.000Z', 90))
        const result = await runCli(['history', '--symbol', 'AAPL', '--history-dir', dir, `--limit=${limit}`])
        expect(result.code).toBe(2)
        expect(result.stdout).toBe('')
        expect(result.stderr).toContain('mdsc: --limit must be a whole number of at least 1')
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'accepts a valid --limit and shows at most that many entries',
    async () => {
      await withTempDir(async (dir) => {
        await writeFile(
          join(dir, 'AAPL.jsonl'),
          historyLine('2026-01-01T00:00:00.000Z', 80) +
            historyLine('2026-01-02T00:00:00.000Z', 85) +
            historyLine('2026-01-03T00:00:00.000Z', 90),
        )
        const result = await runCli(['history', '--symbol', 'AAPL', '--history-dir', dir, '--limit', '2'])
        expect(result.code).toBe(0)
        expect(result.stderr).toBe('')
        expect(result.stdout).toContain('trend: 85 → 90')
        expect(result.stdout).not.toContain('2026-01-01')
      })
    },
    CLI_TIMEOUT_MS,
  )
})

describe('history — --format', () => {
  const entry = (at: string, score: number) => ({
    at,
    symbol: 'AAPL',
    source: 'test',
    sanity_score: score,
    summary: { critical: 0, warning: 1, info: 0 },
    rules: ['STALE_PRICE'],
  })

  it(
    'prints { symbol, entries } with the entries readHistory returns (most recent first)',
    async () => {
      await withTempDir(async (dir) => {
        const entries = [
          entry('2026-01-01T00:00:00.000Z', 80),
          entry('2026-01-02T00:00:00.000Z', 85),
          entry('2026-01-03T00:00:00.000Z', 90),
        ]
        await writeFile(join(dir, 'AAPL.jsonl'), entries.map((e) => JSON.stringify(e) + '\n').join(''))
        const result = await runCli(['history', '--symbol', 'AAPL', '--history-dir', dir, '--format', 'json'])
        expect(result.code).toBe(0)
        expect(result.stderr).toBe('')
        expect(JSON.parse(result.stdout)).toEqual({ symbol: 'AAPL', entries: [...entries].reverse() })
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'applies --limit to the JSON entries (most recent kept)',
    async () => {
      await withTempDir(async (dir) => {
        const entries = [
          entry('2026-01-01T00:00:00.000Z', 80),
          entry('2026-01-02T00:00:00.000Z', 85),
          entry('2026-01-03T00:00:00.000Z', 90),
        ]
        await writeFile(join(dir, 'AAPL.jsonl'), entries.map((e) => JSON.stringify(e) + '\n').join(''))
        const result = await runCli([
          'history', '--symbol', 'AAPL', '--history-dir', dir, '--format', 'json', '--limit', '2',
        ])
        expect(result.code).toBe(0)
        expect(JSON.parse(result.stdout)).toEqual({ symbol: 'AAPL', entries: [entries[2], entries[1]] })
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'prints an empty entries array (not the hint) and exits 0 when there is no history',
    async () => {
      await withTempDir(async (dir) => {
        const result = await runCli(['history', '--symbol', 'MSFT', '--history-dir', dir, '--format', 'json'])
        expect(result.code).toBe(0)
        expect(result.stderr).toBe('')
        expect(JSON.parse(result.stdout)).toEqual({ symbol: 'MSFT', entries: [] })
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'rejects an unknown --format with exit 2 before reading the history',
    async () => {
      await withTempDir(async (dir) => {
        await writeFile(join(dir, 'AAPL.jsonl'), JSON.stringify(entry('2026-01-01T00:00:00.000Z', 90)) + '\n')
        const result = await runCli(['history', '--symbol', 'AAPL', '--history-dir', dir, '--format', 'xml'])
        expect(result.code).toBe(2)
        expect(result.stdout).toBe('')
        expect(result.stderr).toContain('mdsc: --format must be one of: table, json')
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'keeps the table as the default output',
    async () => {
      await withTempDir(async (dir) => {
        await writeFile(join(dir, 'AAPL.jsonl'), JSON.stringify(entry('2026-01-01T00:00:00.000Z', 90)) + '\n')
        const result = await runCli(['history', '--symbol', 'AAPL', '--history-dir', dir])
        expect(result.code).toBe(0)
        expect(result.stdout).toContain('Audit history — AAPL')
      })
    },
    CLI_TIMEOUT_MS,
  )

  it('keeps hand-edited history terminal-safe while preserving JSON values', async () => {
    await withTempDir(async (dir) => {
      const hostile = {
        ...entry('2026-\u001b[2J\nspoof', 90),
        summary: {
          critical: '1\nforged\u202e',
          warning: '0\u001b[2J',
          info: 0,
        },
        rules: ['RULE\u001b]8;;https://evil.example\u0007\nforged\u202e'],
      }
      await writeFile(join(dir, 'AAPL.jsonl'), JSON.stringify(hostile) + '\n')

      const tableResult = await runCli(['history', '--symbol', 'AAPL', '--history-dir', dir])
      expect(tableResult.code).toBe(0)
      expectTerminalSafeText(tableResult.stdout)
      expect(tableResult.stdout).toContain('\\n')
      expect(tableResult.stdout).toContain('\\u202E')
      expect(tableResult.stdout).not.toContain('evil.example')

      const jsonResult = await runCli([
        'history',
        '--symbol',
        'AAPL',
        '--history-dir',
        dir,
        '--format',
        'json',
      ])
      expect(jsonResult.code).toBe(0)
      expect(JSON.parse(jsonResult.stdout)).toEqual({ symbol: 'AAPL', entries: [hostile] })
    })
  })

  it('keeps an empty-history symbol inside one terminal-safe guidance block', async () => {
    await withTempDir(async (dir) => {
      const symbol = 'AA\u001b]8;;https://evil.example\u0007PL\u001b]8;;\u0007\nspoof\u202e'
      const result = await runCli(['history', '--symbol', symbol, '--history-dir', dir])

      expect(result.code).toBe(0)
      expect(result.stderr).toBe('')
      expectTerminalSafeText(result.stdout)
      expect(result.stdout).toContain('\\n')
      expect(result.stdout).toContain('\\u202E')
      expect(result.stdout).not.toContain('evil.example')
    })
  })
})

describe('bare mdsc', () => {
  it(
    'prints help to stdout and exits 0',
    async () => {
      const result = await runCli([])
      expect(result.code).toBe(0)
      expect(result.stdout).toContain('Usage: mdsc')
    },
    CLI_TIMEOUT_MS,
  )
})

describe('check — config override downgrades a critical to warning', () => {
  const config = JSON.stringify({ rules: { SPLIT_NOT_ADJUSTED: { severity: 'warning' } } })

  async function withTempConfig(run: (dir: string) => Promise<void>): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'mdsc-config-'))
    try {
      await writeFile(join(dir, 'mdsc.config.json'), config, 'utf8')
      await run(dir)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  it(
    'exits 0 with mdsc.config.json discovered from the process cwd',
    async () => {
      await withTempConfig(async (dir) => {
        const result = await runCli(['check', '--file', fixture('mob-st-unadjusted-split.json')], { cwd: dir })
        expect(result.code).toBe(0)
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'exits 0 with an explicit --config path',
    async () => {
      await withTempConfig(async (dir) => {
        const result = await runCli([
          'check',
          '--file',
          fixture('mob-st-unadjusted-split.json'),
          '--config',
          join(dir, 'mdsc.config.json'),
        ])
        expect(result.code).toBe(0)
      })
    },
    CLI_TIMEOUT_MS,
  )
})

describe('rules — catalog listing', () => {
  it('prints the references of compare rules too', async () => {
    const { code, stdout } = await runCli(['rules'])
    expect(code).toBe(0)
    const compareSection = stdout.slice(stdout.indexOf('compare rules'))
    expect(compareSection).toMatch(/SPLIT_MISMATCH[\s\S]*?ref: https?:\/\//)
    expect((stdout.match(/^ {4}ref: /gm) ?? []).length).toBeGreaterThanOrEqual(36)
  })

  // Regression for #108: the rules command used to do strict-equality on
  // options.format === 'json', so `--format JSON` silently printed a table
  // and `--format yaml` fell through to the table branch instead of erroring.
  // The check/compare commands already did both correctly via validateCommonFlags;
  // rules now mirrors them.
  it('accepts --format JSON (case-insensitive) and prints parseable JSON on stdout', async () => {
    const result = await runCli(['rules', '--format', 'JSON'])
    expect(result.code).toBe(0)
    const report = JSON.parse(result.stdout) as {
      single_source?: unknown[]
      compare?: unknown[]
    }
    expect(Array.isArray(report.single_source)).toBe(true)
    expect(Array.isArray(report.compare)).toBe(true)
    expect((report.single_source ?? []).length).toBeGreaterThan(0)
  })

  it('exits 2 on unknown --format with the same message as check/compare', async () => {
    const result = await runCli(['rules', '--format', 'yaml'])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('--format must be one of: table, json')
  })

  // Feature for #74: `mdsc rules <ID>` prints only that rule.
  it('prints a single rule when given an id (case-insensitive, table format)', async () => {
    // SERIES_TAIL_TRUNCATED is a known compare rule; SPLIT_NOT_ADJUSTED is a single-source rule.
    const result = await runCli(['rules', 'series_tail_truncated'])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('SERIES_TAIL_TRUNCATED')
    // Should NOT contain other rules' IDs.
    expect(result.stdout).not.toMatch(/SPLIT_NOT_ADJUSTED/)
    // Should not contain the catalog header (single-rule output is per-rule only).
    expect(result.stdout).not.toMatch(/single-source rules/)
  })

  it('finds a rule in the single-source registry too (uppercase id, table format)', async () => {
    const result = await runCli(['rules', 'SPLIT_NOT_ADJUSTED'])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('SPLIT_NOT_ADJUSTED')
    expect(result.stdout).not.toMatch(/SERIES_TAIL_TRUNCATED/)
  })

  it('prints only the rule\'s meta object when given an id and --format json', async () => {
    const result = await runCli(['rules', 'SERIES_TAIL_TRUNCATED', '--format', 'json'])
    expect(result.code).toBe(0)
    const meta = JSON.parse(result.stdout) as { id?: string; severity?: string }
    expect(meta.id).toBe('SERIES_TAIL_TRUNCATED')
    expect(typeof meta.severity).toBe('string')
  })

  it('exits 1 on unknown id and suggests up to 3 prefix matches', async () => {
    // "SPLIT" is a common prefix that matches at least SPLIT_NOT_ADJUSTED and SPLIT_MISMATCH.
    const result = await runCli(['rules', 'SPLIT_NOTHING_LIKE_THIS'])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('unknown rule "SPLIT_NOTHING_LIKE_THIS"')
    // Should suggest rules that start with "SPLIT" (case-insensitive prefix).
    expect(result.stderr).toContain('did you mean')
    // At least one of the suggested ids should start with SPLIT.
    expect(result.stderr).toMatch(/SPLIT_/)
  })

  it('exits 1 on unknown id with no prefix matches (no "did you mean" hint)', async () => {
    const result = await runCli(['rules', 'ZZZ_NONEXISTENT_ZZZ'])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('unknown rule "ZZZ_NONEXISTENT_ZZZ"')
    expect(result.stderr).not.toMatch(/did you mean/)
  })

  it('keeps an unknown rule id on one terminal-safe diagnostic line', async () => {
    const id = 'ZZZ\u001b]8;;https://evil.example\u0007BAD\u001b]8;;\u0007\nspoof\u202e'
    const result = await runCli(['rules', id])

    expect(result.code).toBe(1)
    expect(result.stdout).toBe('')
    expectTerminalSafeText(result.stderr)
    // The diagnostic line, then the 2.0 notice (tests/deprecation-notices.test.ts).
    expect(result.stderr.trimEnd().split('\n')).toHaveLength(2)
    expect(result.stderr).toContain('\\n')
    expect(result.stderr).toContain('\\u202E')
    expect(result.stderr).not.toContain('evil.example')
  })
})

describe('compare — error paths and exit codes', () => {
  it('rejects a third file instead of silently comparing only the first two', async () => {
    const validFile = fixture('ohlcv-valid.csv')
    const result = await runCli(['compare', '--files', `${validFile},${validFile},${validFile}`, '--format', 'json'])
    expect(result.code).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('--files needs exactly two paths separated by a comma')
  })

  it('rejects a trailing empty file entry before opening files', async () => {
    const result = await runCli(['compare', '--files', 'missing-a.csv,missing-b.csv,'])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('--files needs exactly two paths separated by a comma')
    expect(result.stderr).not.toContain('ENOENT')
  })

  it('rejects a third provider before resolving providers or fetching data', async () => {
    const result = await runCli(['compare', '--symbol', 'X', '--providers', 'unknown,alpha-vantage,extra'])
    expect(result.code).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('--providers needs two providers')
    expect(result.stderr).not.toContain('Unknown provider')
  })

  it('rejects simultaneous files and providers before reading a config', async () => {
    const result = await runCli([
      'compare', '--files', 'missing-a.csv,missing-b.csv', '--providers', 'yahoo,alpha-vantage',
      '--config', 'missing-config.json',
    ])
    expect(result.code).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('--files and --providers cannot be used together')
    expect(result.stderr).not.toContain('missing-config.json')
  })

  it('exits 2 when --files has fewer than two paths', async () => {
    const result = await runCli(['compare', '--files', 'one.csv'])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('--files needs exactly two paths separated by a comma')
  })

  it('exits 2 when neither --files nor --symbol is provided', async () => {
    const result = await runCli(['compare'])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('--symbol is required when comparing providers')
  })

  it('exits 2 when --symbol is given without --providers', async () => {
    const result = await runCli(['compare', '--symbol', 'AAPL'])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('--providers needs two providers')
  })

  it('exits 2 on invalid --format and keeps stdout empty', async () => {
    const result = await runCli(['compare', '--files', 'a.csv,b.csv', '--format', 'bogus'])
    expect(result.code).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('--format must be one of: table, json, markdown')
  })

  it('exits 2 on invalid --fail-on and keeps stdout empty', async () => {
    const result = await runCli(['compare', '--files', 'a.csv,b.csv', '--fail-on', 'bogus'])
    expect(result.code).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('--fail-on must be one of:')
  })

  it('exits 2 on invalid --min-score and keeps stdout empty', async () => {
    const result = await runCli(['compare', '--files', 'a.csv,b.csv', '--min-score', '500'])
    expect(result.code).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('--min-score must be a number between 0 and 100')
  })

  it('exits 0 on happy path compare --files and prints consistency_score with --format json', async () => {
    const validFile = fixture('ohlcv-valid.csv')
    const result = await runCli(['compare', '--files', `${validFile},${validFile}`, '--format', 'json'])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('consistency_score')
    const report = JSON.parse(result.stdout) as { consistency_score?: number }
    expect(report.consistency_score).toBe(100)
  })

  it('renders markdown table on compare --files with --format markdown', async () => {
    const validFile = fixture('ohlcv-valid.csv')
    const result = await runCli(['compare', '--files', `${validFile},${validFile}`, '--format', 'markdown'])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('consistency_score: 100/100')
    expect(result.stdout).toContain('No findings.')
  })

  it('renders markdown table on check --file with --format markdown (with findings and when clean)', async () => {
    const cleanResult = await runCli(['check', '--file', fixture('ge-reverse-split.json'), '--format', 'markdown'])
    expect(cleanResult.code).toBe(0)
    expect(cleanResult.stdout).toContain('sanity_score: 100/100')
    expect(cleanResult.stdout).toContain('No findings.')

    const findingsResult = await runCli(['check', '--file', fixture('berkshire-bad-tick.json'), '--format', 'markdown'])
    expect(findingsResult.code).toBe(1)
    expect(findingsResult.stdout).toContain('| Rule | Severity | Date | Explanation |')
    expect(findingsResult.stdout).toContain('PRICE_SPIKE_INTRADAY')
  })

  it('keeps a hostile --symbol inside the markdown heading line', async () => {
    // The reproduction from the review of #200: --symbol reaches the heading verbatim
    // and the output is read as markdown in a PR comment or GITHUB_STEP_SUMMARY. The
    // csv fixture carries no symbol, so the override is the one that is rendered.
    const hostile = 'AAPL\n\n[free prize](https://evil.example) <img src=x onerror=alert(1)>'
    const result = await runCli(['check', '--file', fixture('ohlcv-valid.csv'), '--symbol', hostile, '--format', 'markdown'])
    expect(result.code).toBe(0)
    // one heading line, break collapsed to a space, markdown and html punctuation escaped
    expect(result.stdout.split('\n')[0]).toBe(
      '## AAPL \\[free prize\\](https\u200b://evil.example) \\<img src=x onerror=alert(1)\\> (csv) — sanity_score: 80/100',
    )
  })

  it('neutralizes terminal controls in table output while preserving JSON data', async () => {
    const symbol = 'AAPL\u001b[2J\u001b]8;;https://evil.example\u0007link\u001b]8;;\u0007\r\u202e'
    const source = 'feed\u001b]52;c;Y2xpcGJvYXJk\u0007\u2066'
    const args = ['check', '--file', fixture('ohlcv-valid.csv'), '--symbol', symbol, '--source', source]

    const tableResult = await runCli(args)
    expectTerminalSafeText(tableResult.stdout)
    expect(tableResult.stdout).toContain('AAPLlink\\r\\u202E')
    expect(tableResult.stdout).not.toContain('evil.example')
    expect(tableResult.stdout).not.toContain('Y2xpcGJvYXJk')

    const jsonResult = await runCli([...args, '--format', 'json'])
    const report = JSON.parse(jsonResult.stdout) as { symbol?: unknown; source?: unknown }
    expect(report.symbol).toBe(symbol)
    expect(report.source).toBe(source)
  })

  it('keeps a crafted CSV header error on one terminal-safe stderr line', async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, 'crafted.csv')
      const hostileColumn = 'cl\u001b]8;;https://evil.example\u0007o\nspoof\u001b]8;;\u0007se\u202e'
      await writeFile(
        path,
        `date,open,high,low,"${hostileColumn}"\n2024-01-02,1,1,1,1\n`,
        'utf8',
      )

      const result = await runCli(['check', '--file', path])
      expect(result.code).toBe(2)
      expect(result.stdout).toBe('')
      expectTerminalSafeText(result.stderr)
      expect(result.stderr.trimEnd().split('\n')).toHaveLength(1)
      expect(result.stderr).toContain('\\n')
      expect(result.stderr).toContain('\\u202E')
      expect(result.stderr).not.toContain('evil.example')
    })
  })

  it('neutralizes terminal controls reflected by a compare error path', async () => {
    await withTempDir(async (dir) => {
      const missing = join(dir, 'missing\u001b[2J\u202e.csv')
      const result = await runCli([
        'compare',
        '--files',
        `${missing},${fixture('ohlcv-valid.csv')}`,
      ])

      expect(result.code).toBe(2)
      expect(result.stdout).toBe('')
      expectTerminalSafeText(result.stderr)
      expect(result.stderr).toContain('\\u202E')
    })
  })

  it('neutralizes terminal controls in written-path confirmations', async () => {
    await withTempDir(async (dir) => {
      const html = join(dir, 'dashboard\u202e.html')
      const historyDir = join(dir, 'history\u2066')

      const htmlResult = await runCli(['check', '--file', fixture('ohlcv-valid.csv'), '--html', html])
      expect(htmlResult.code).toBe(0)
      expectTerminalSafeText(htmlResult.stderr)
      expect(htmlResult.stderr).toContain('\\u202E')
      await access(html)

      const historyResult = await runCli([
        'check',
        '--file',
        fixture('ohlcv-valid.csv'),
        '--save',
        '--history-dir',
        historyDir,
      ])
      expect(historyResult.code).toBe(0)
      expectTerminalSafeText(historyResult.stderr)
      expect(historyResult.stderr).toContain('\\u2066')
    })
  })
})

describe('compare — structurally invalid input (1.x: readable message, exit 2)', () => {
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

  const validFile = fixture('ohlcv-valid.csv')
  /** The 2.0 notice printed after the issue list (tests/deprecation-notices.test.ts). */
  const COMPARE_INVALID_NOTE =
    'mdsc: note: from 2.0 invalid input to compare is reported as SCHEMA_INVALID and exits 1, like check.'

  it(
    'names side a and its path, lists each issue on its own line, exits 2 with empty stdout',
    async () => {
      await withTempDir(async (dir) => {
        const path = join(dir, 'bad-a.json')
        await writeFile(path, JSON.stringify(datasetWithBadTimestamps(5, [1, 3])), 'utf8')

        const result = await runCli(['compare', '--files', `${path},${validFile}`, '--format', 'json'])
        expect(result.code).toBe(2)
        expect(result.stdout).toBe('')
        const lines = result.stderr.trimEnd().split('\n')
        expect(lines[0]).toBe(`mdsc: compare input a (${path}) has invalid structure in 2 places:`)
        expect(lines[1]).toMatch(/^ {2}"bars\.1\.timestamp": \S/)
        expect(lines[2]).toMatch(/^ {2}"bars\.3\.timestamp": \S/)
        expect(lines[3]).toBe(COMPARE_INVALID_NOTE)
        expect(lines).toHaveLength(4)
        expect(result.stderr).not.toContain('"code"')
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'names side b and its path when only the second file is invalid',
    async () => {
      await withTempDir(async (dir) => {
        const path = join(dir, 'bad-b.json')
        await writeFile(path, JSON.stringify(datasetWithBadTimestamps(3, [2])), 'utf8')

        const result = await runCli(['compare', '--files', `${validFile},${path}`])
        expect(result.code).toBe(2)
        expect(result.stdout).toBe('')
        expect(result.stderr.trimEnd().split('\n')).toEqual([
          `mdsc: compare input b (${path}) has invalid structure in 1 place:`,
          expect.stringMatching(/^ {2}"bars\.2\.timestamp": \S/),
          COMPARE_INVALID_NOTE,
        ])
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'caps the list like check does and ends with "and N more"',
    async () => {
      await withTempDir(async (dir) => {
        const bad = Array.from({ length: 25 }, (_, index) => index)
        const path = join(dir, 'many-bad.json')
        await writeFile(path, JSON.stringify(datasetWithBadTimestamps(25, bad)), 'utf8')

        const result = await runCli(['compare', '--files', `${path},${validFile}`])
        expect(result.code).toBe(2)
        expect(result.stdout).toBe('')
        const lines = result.stderr.trimEnd().split('\n')
        expect(lines[0]).toContain('has invalid structure in 25 places:')
        expect(lines.filter((line) => /^ {2}"bars\.\d+\.timestamp": /.test(line))).toHaveLength(20)
        expect(lines.at(-2)).toBe('  and 5 more')
        expect(lines.at(-1)).toBe(COMPARE_INVALID_NOTE)
        expect(lines).toHaveLength(23)
      })
    },
    CLI_TIMEOUT_MS,
  )

  // Windows does not allow control characters such as ESC in file names, so the hostile
  // name cannot be created there; the escaping itself is platform-independent.
  it.skipIf(process.platform === 'win32')(
    'keeps hostile file names and issue text terminal-safe',
    async () => {
      await withTempDir(async (dir) => {
        const path = join(dir, 'bad\u001b[2J‮.json')
        await writeFile(path, JSON.stringify(datasetWithBadTimestamps(2, [0])), 'utf8')

        const result = await runCli(['compare', '--files', `${path},${validFile}`])
        expect(result.code).toBe(2)
        expect(result.stdout).toBe('')
        expectTerminalSafeText(result.stderr)
        expect(result.stderr).toContain('\\u202E')
      })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'leaves a valid pair unaffected (exit 0, report on stdout, nothing on stderr)',
    async () => {
      const result = await runCli(['compare', '--files', `${validFile},${validFile}`, '--format', 'json'])
      expect(result.code).toBe(0)
      expect(result.stderr).toBe('')
      const report = JSON.parse(result.stdout) as { consistency_score?: number; findings?: { rule: string }[] }
      expect(report.consistency_score).toBe(100)
      expect(report.findings?.some((finding) => finding.rule === 'SCHEMA_INVALID')).toBe(false)
    },
    CLI_TIMEOUT_MS,
  )
})

describe('providers — --format', () => {
  // A dummy key makes alpha-vantage "ready" without any network call; yahoo needs nothing and has no cap.
  const envWith = (extra: Record<string, string>): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...extra }
    if (!('ALPHA_VANTAGE_PREMIUM' in extra)) delete env.ALPHA_VANTAGE_PREMIUM
    return env
  }

  it(
    'prints each provider with daily_request_limit (a number for a capped one, null otherwise)',
    async () => {
      const result = await runCli(['providers', '--format', 'json'], {
        env: envWith({ ALPHA_VANTAGE_API_KEY: 'dummy' }),
      })
      expect(result.code).toBe(0)
      expect(result.stderr).toBe('')
      const providers = JSON.parse(result.stdout) as Array<Record<string, unknown>>
      const byName = Object.fromEntries(providers.map((p) => [p.name, p]))
      expect(Object.keys(byName).sort()).toEqual(['alpha-vantage', 'yahoo'])
      for (const provider of providers) {
        expect(Object.keys(provider).sort()).toEqual(['available', 'daily_request_limit', 'name', 'requires'])
        expect(typeof provider.requires).toBe('string')
      }
      expect(byName['alpha-vantage']).toMatchObject({ available: true, daily_request_limit: 25 })
      expect(byName.yahoo).toMatchObject({ available: true, daily_request_limit: null })
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'reports null for alpha-vantage with a premium key (no daily cap)',
    async () => {
      const result = await runCli(['providers', '--format', 'JSON'], {
        env: envWith({ ALPHA_VANTAGE_API_KEY: 'dummy', ALPHA_VANTAGE_PREMIUM: 'true' }),
      })
      expect(result.code).toBe(0)
      const providers = JSON.parse(result.stdout) as Array<{ name: string; daily_request_limit: number | null }>
      expect(providers.find((p) => p.name === 'alpha-vantage')?.daily_request_limit).toBeNull()
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'shows the cap after "ready" in the table, and nothing extra for a provider without one',
    async () => {
      const result = await runCli(['providers'], { env: envWith({ ALPHA_VANTAGE_API_KEY: 'dummy' }) })
      expect(result.code).toBe(0)
      const lines = result.stdout.split('\n')
      expect(lines.find((line) => line.trim().startsWith('alpha-vantage'))).toMatch(/ready · 25 requests\/day$/)
      expect(lines.find((line) => line.trim().startsWith('yahoo'))?.trimEnd()).toMatch(/ready$/)
    },
    CLI_TIMEOUT_MS,
  )

  it(
    'rejects an unknown --format with exit 2 and empty stdout',
    async () => {
      const result = await runCli(['providers', '--format', 'xml'])
      expect(result.code).toBe(2)
      expect(result.stdout).toBe('')
      expect(result.stderr).toContain('--format must be one of: table, json')
    },
    CLI_TIMEOUT_MS,
  )
})

describe('check — provider error redaction', () => {
  it(
    'prints only the categorized Alpha Vantage parser failure to stderr',
    async () => {
      const apiKey = 'response-secret-key'
      const preload = fixture('stub-alpha-invalid-json.mjs')
      const nodeOptions = [process.env.NODE_OPTIONS, `--import=${pathToFileURL(preload).href}`]
        .filter(Boolean)
        .join(' ')

      const result = await runCli(['check', '--provider', 'alpha-vantage', '--symbol', 'IBM'], {
        env: {
          ...process.env,
          ALPHA_VANTAGE_API_KEY: apiKey,
          MDSC_TEST_ALPHA_RESPONSE_BODY: `${apiKey}\n{`,
          NODE_OPTIONS: nodeOptions,
        },
      })

      expect(result.code).toBe(2)
      expect(result.stdout).toBe('')
      expect(result.stderr.replace(/\r\n/g, '\n')).toBe('mdsc: Alpha Vantage request failed for IBM\n')
      expect(result.stderr).not.toContain(apiKey)
    },
    CLI_TIMEOUT_MS,
  )
})

describe('compare --providers --currency (stubbed fetch, no network)', () => {
  // tests/fixtures/stub-providers.mjs replaces fetch: Yahoo and Alpha Vantage send the same 20 closes
  // (Alpha Vantage's times MDSC_TEST_ALPHA_SCALE), Yahoo with MDSC_TEST_YAHOO_CURRENCY as its currency.
  interface CompareJson {
    findings: Array<{ rule: string; severity: string; evidence?: Record<string, unknown> }>
    consistency_score: number
  }
  const stubEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => {
    const preload = fixture('stub-providers.mjs')
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ALPHA_VANTAGE_API_KEY: 'dummy',
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(preload).href}`].filter(Boolean).join(' '),
      ...extra,
    }
    delete env.ALPHA_VANTAGE_PREMIUM
    if (!('MDSC_TEST_YAHOO_CURRENCY' in extra)) delete env.MDSC_TEST_YAHOO_CURRENCY
    if (!('MDSC_TEST_ALPHA_SCALE' in extra)) delete env.MDSC_TEST_ALPHA_SCALE
    if (!('MDSC_TEST_ALPHA_MISSING_OPENS' in extra)) delete env.MDSC_TEST_ALPHA_MISSING_OPENS
    return env
  }
  const compare = (providers: string, extraArgs: string[], extra: Record<string, string>) =>
    runCli(['compare', '--symbol', 'DEMO', '--providers', providers, '--format', 'json', ...extraArgs], { env: stubEnv(extra) })
  const currencyFindings = (stdout: string) =>
    (JSON.parse(stdout) as CompareJson).findings.filter((finding) => finding.rule === 'CURRENCY_MISMATCH')

  it('no --currency, Yahoo in USD and Alpha Vantage unlabelled with the same closes: no finding, score 100', async () => {
    const result = await compare('yahoo,alpha-vantage', [], { MDSC_TEST_YAHOO_CURRENCY: 'USD' })
    expect(result.code, result.stderr).toBe(0)
    expect(result.stderr).toBe('')
    const report = JSON.parse(result.stdout) as CompareJson
    expect(report.findings).toEqual([])
    expect(report.consistency_score).toBe(100)
  }, CLI_TIMEOUT_MS)

  it('no --currency, closes 100x apart: the currency_missing_b info is still reported', async () => {
    const result = await compare('yahoo,alpha-vantage', [], { MDSC_TEST_YAHOO_CURRENCY: 'USD', MDSC_TEST_ALPHA_SCALE: '100' })
    expect(currencyFindings(result.stdout)).toEqual([
      expect.objectContaining({ severity: 'info', evidence: expect.objectContaining({ reason: 'currency_missing_b', currency_b: null }) }),
    ])
  }, CLI_TIMEOUT_MS)

  it('one code fills the side that has none: no CURRENCY_MISMATCH, no note', async () => {
    const result = await compare('yahoo,alpha-vantage', ['--currency', 'USD'], { MDSC_TEST_YAHOO_CURRENCY: 'USD', MDSC_TEST_ALPHA_SCALE: '100' })
    expect(result.stderr).toBe('')
    expect(currencyFindings(result.stdout)).toEqual([])
    // Both labelled USD, so the price rules see the 100x gap as it is.
    expect((JSON.parse(result.stdout) as CompareJson).findings.map((finding) => finding.rule)).toContain('CLOSE_DIVERGENCE')
  }, CLI_TIMEOUT_MS)

  it('two codes label the first and the second provider, in --providers order', async () => {
    const pence = { MDSC_TEST_ALPHA_SCALE: '0.01' } // Yahoo sends no currency; Alpha Vantage's closes are /100.
    const forward = await compare('yahoo,alpha-vantage', ['--currency', 'GBX,GBP'], pence)
    expect(forward.stderr).toBe('')
    expect(currencyFindings(forward.stdout)).toEqual([
      expect.objectContaining({
        severity: 'info',
        evidence: expect.objectContaining({ reason: 'sub_unit_pair', currency_a: 'GBX', currency_b: 'GBP', expected_factor: 100 }),
      }),
    ])
    const backward = await compare('alpha-vantage,yahoo', ['--currency', 'GBP,GBX'], pence)
    expect(currencyFindings(backward.stdout)).toEqual([
      expect.objectContaining({ evidence: expect.objectContaining({ reason: 'sub_unit_pair', currency_a: 'GBP', currency_b: 'GBX' }) }),
    ])
  }, CLI_TIMEOUT_MS * 2)

  it('a currency the provider sent wins on its side, with a note; the code still fills the other side', async () => {
    const result = await compare('yahoo,alpha-vantage', ['--currency', 'GBP'], { MDSC_TEST_YAHOO_CURRENCY: 'GBp', MDSC_TEST_ALPHA_SCALE: '0.01' })
    expect(result.stderr.replace(/\r\n/g, '\n')).toBe('mdsc: note — provider yahoo sent its own currency "GBX": used it, not --currency "GBP"\n')
    expect(currencyFindings(result.stdout)).toEqual([
      expect.objectContaining({ evidence: expect.objectContaining({ reason: 'sub_unit_pair', currency_a: 'GBX', currency_b: 'GBP' }) }),
    ])
  }, CLI_TIMEOUT_MS)

  it.each([
    ['eur', 'mdsc: --currency "eur": currency must be a 3-letter uppercase code (e.g. USD, EUR, GBX)'],
    ['USD,eur', 'mdsc: --currency "USD,eur": second code "eur": currency must be a 3-letter uppercase code (e.g. USD, EUR, GBX)'],
  ])('rejects --currency %s with exit 2 before any fetch, as with --files', async (codes, message) => {
    await withTempDir(async (dir) => {
      const log = join(dir, 'fetches.log')
      const result = await compare('yahoo,alpha-vantage', ['--currency', codes], { MDSC_TEST_FETCH_LOG: log })
      expect(result.code).toBe(2)
      expect(result.stdout).toBe('')
      expect(result.stderr.trim()).toBe(message)
      await expect(access(log)).rejects.toThrow()
    })
  }, CLI_TIMEOUT_MS)

  it.each([
    [['--fail-on', 'info']],
    [['--min-score', '96']],
  ])('gates %j pass on Yahoo in USD against unlabelled Alpha Vantage with the same closes', async (gate) => {
    const result = await compare('yahoo,alpha-vantage', gate, { MDSC_TEST_YAHOO_CURRENCY: 'USD' })
    expect(result.code, result.stdout).toBe(0)
  }, CLI_TIMEOUT_MS)

  it.each([
    ['the first side', 'alpha-vantage,yahoo', 'USD'],
    ['the second side', 'yahoo,alpha-vantage', 'USD'],
    ['both sides', 'yahoo,alpha-vantage', 'Euro'],
  ])('data the dataset schema rejects on %s: one 2.0 notice, same report and exit code', async (_, providers, currency) => {
    const env = { MDSC_TEST_YAHOO_CURRENCY: currency }
    const invalid = await compare(providers, [], { ...env, MDSC_TEST_ALPHA_MISSING_OPENS: '2' })
    expect(invalid.stderr.replace(/\r\n/g, '\n')).toBe(
      'mdsc: note: from 2.0 invalid input to compare is reported as SCHEMA_INVALID and exits 1, like check.\n',
    )
    // No compare rule reads the open, so the report must equal the one for complete data.
    const complete = await compare(providers, [], env)
    const untimed = (stdout: string) => stdout.replace(/"generated_at": "[^"]+"/, '')
    expect(untimed(invalid.stdout)).toBe(untimed(complete.stdout))
    expect(invalid.code).toBe(0)
    expect(complete.code).toBe(0)
  }, CLI_TIMEOUT_MS * 2)
})
