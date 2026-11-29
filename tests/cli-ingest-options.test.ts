import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { beforeAll, describe, expect, it } from 'vitest'
import { ensureFreshBuild } from './helpers/built-cli'

/**
 * `--currency`, the ignored-column note and the `--symbol` help text, through the compiled CLI
 * (`node dist/cli.js`, built in beforeAll when missing or stale, see tests/helpers/built-cli.ts).
 */

const execFileAsync = promisify(execFile)
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const CLI = join(REPO_ROOT, 'dist', 'cli.js')
const YF_CSV = 'examples/recipes/yfinance-history.csv'
const AV_CSV = 'examples/recipes/alphavantage-daily-sorted.csv'
const CLI_TIMEOUT_MS = 30_000

interface CliResult {
  code: number
  stdout: string
  stderr: string
}

async function runCli(args: string[]): Promise<CliResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI, ...args], { cwd: REPO_ROOT })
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

beforeAll(async () => {
  await ensureFreshBuild()
}, 180_000)

describe('check --currency', () => {
  it('records the currency of a CSV, so CURRENCY_SUSPECT no longer fires', async () => {
    const result = await runCli(['check', '--file', AV_CSV, '--symbol', 'DEMO', '--currency', 'USD', '--format', 'json'])
    expect(result.code).toBe(0)
    const report = JSON.parse(result.stdout) as { findings: Array<{ rule: string }> }
    expect(report.findings.map((finding) => finding.rule)).not.toContain('CURRENCY_SUSPECT')
  }, CLI_TIMEOUT_MS)

  it.each(['usd', 'US', 'USDT', 'U$D'])('rejects %s before reading the file, with exit 2', async (code) => {
    const result = await runCli(['check', '--file', 'does-not-exist.csv', '--currency', code])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('currency must be a 3-letter uppercase code')
    expect(result.stdout).toBe('')
  }, CLI_TIMEOUT_MS)

  it('says in the help that it is for files and that a JSON currency wins', async () => {
    const { stdout } = await runCli(['check', '--help'])
    expect(stdout.replace(/\s+/g, ' ')).toContain('a currency already in a JSON file wins')
  }, CLI_TIMEOUT_MS)
})

describe('compare --currency', () => {
  // The compare rules do not read the currency today; this pins that the option is accepted
  // with --files and leaves the JSON report on stdout intact.
  it('is accepted with --files', async () => {
    const result = await runCli(['compare', '--files', `${AV_CSV},${AV_CSV}`, '--currency', 'USD', '--format', 'json'])
    expect(result.code).toBe(0)
    const report = JSON.parse(result.stdout) as { consistency_score: number }
    expect(report.consistency_score).toBe(100)
  }, CLI_TIMEOUT_MS)

  it('names ignored columns once per file on stderr', async () => {
    const result = await runCli(['compare', '--files', `${YF_CSV},${AV_CSV}`, '--currency', 'USD', '--format', 'json'])
    const notes = result.stderr.split('\n').filter((line) => line.includes('ignored CSV column'))
    expect(notes).toEqual([`mdsc: note — ignored CSV column(s) in ${YF_CSV}: "Adj Close"`])
    expect(() => JSON.parse(result.stdout)).not.toThrow()
  }, CLI_TIMEOUT_MS)

  it('rejects an invalid code with exit 2', async () => {
    const result = await runCli(['compare', '--files', `${AV_CSV},${AV_CSV}`, '--currency', 'eur'])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('currency must be a 3-letter uppercase code')
  }, CLI_TIMEOUT_MS)
})

describe('ignored CSV columns', () => {
  it('are named once on stderr; stdout stays the JSON report alone', async () => {
    const result = await runCli(['check', '--file', YF_CSV, '--symbol', 'DEMO', '--currency', 'USD', '--format', 'json'])
    expect(result.code).toBe(0)
    const notes = result.stderr.split('\n').filter((line) => line.includes('ignored CSV column'))
    expect(notes).toEqual([`mdsc: note — ignored CSV column(s) in ${YF_CSV}: "Adj Close"`])
    const report = JSON.parse(result.stdout) as { findings: unknown[] }
    expect(report.findings).toEqual([])
  }, CLI_TIMEOUT_MS)

  it('print nothing when every column is read', async () => {
    const result = await runCli(['check', '--file', AV_CSV, '--symbol', 'DEMO', '--currency', 'USD'])
    expect(result.stderr).toBe('')
  }, CLI_TIMEOUT_MS)
})

describe('ignored JSON bar keys', () => {
  const bars = (extra: Record<string, unknown>) =>
    Array.from({ length: 30 }, (_, index) => ({
      date: new Date(Date.UTC(2024, 0, 1 + index)).toISOString().slice(0, 10),
      open: 100,
      high: 101,
      low: 99,
      close: 100 + (index % 3) * 0.1,
      volume: 1000 + index,
      ...extra,
    }))

  it('are named once per file on stderr, for a bare array and a dataset object; stdout is unchanged', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mdsc-json-keys-'))
    try {
      const file = join(dir, 'bars.json')
      for (const wrap of [(b: unknown[]) => b, (b: unknown[]) => ({ symbol: 'DEMO', source: 'test', currency: 'USD', bars: b })]) {
        await writeFile(file, JSON.stringify(wrap(bars({}))), 'utf8')
        const plain = await runCli(['check', '--file', file, '--symbol', 'DEMO', '--currency', 'USD', '--format', 'json'])
        expect(plain.stderr).toBe('')

        await writeFile(file, JSON.stringify(wrap(bars({ vwap: 100.2, 'Adj Close': 99.8 }))), 'utf8')
        const extra = await runCli(['check', '--file', file, '--symbol', 'DEMO', '--currency', 'USD', '--format', 'json'])
        expect(extra.code).toBe(plain.code)
        expect(extra.stderr.split('\n').filter(Boolean)).toEqual([
          `mdsc: note — ignored JSON bar key(s) in ${file}: "vwap", "Adj Close"`,
        ])
        // Same report, apart from the time it was generated.
        const withoutTime = (stdout: string) => ({ ...(JSON.parse(stdout) as object), generated_at: undefined })
        expect(withoutTime(extra.stdout)).toEqual(withoutTime(plain.stdout))
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, CLI_TIMEOUT_MS * 2)
})

describe('--symbol help', () => {
  it('describes a fallback for files, not an override', async () => {
    const { stdout } = await runCli(['check', '--help'])
    const help = stdout.replace(/\s+/g, ' ')
    expect(help).toContain("a fallback used only when the file has no symbol (a JSON dataset's own symbol wins)")
    expect(help).not.toContain('override for files')
  }, CLI_TIMEOUT_MS)
})
