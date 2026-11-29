import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { beforeAll, describe, expect, it } from 'vitest'

/**
 * `--currency`, the ignored-column note and the `--symbol` help text, through the compiled CLI
 * (`node dist/cli.js`, built in beforeAll when missing, as in cli-gating.test.ts).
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
  try {
    await access(CLI)
  } catch {
    await execFileAsync('pnpm build', { cwd: REPO_ROOT, timeout: 120_000, shell: true })
  }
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

describe('--symbol help', () => {
  it('describes a fallback for files, not an override', async () => {
    const { stdout } = await runCli(['check', '--help'])
    const help = stdout.replace(/\s+/g, ' ')
    expect(help).toContain("a fallback used only when the file has no symbol (a JSON dataset's own symbol wins)")
    expect(help).not.toContain('override for files')
  }, CLI_TIMEOUT_MS)
})
