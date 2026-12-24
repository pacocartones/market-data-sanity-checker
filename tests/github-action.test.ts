import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ensureFreshBuild } from './helpers/built-cli'

/**
 * Tests for the GitHub Action wrapper (action.yml → action/run.sh). The script
 * runs under bash with jq, as on GitHub-hosted runners; MDSC_CLI points it at the
 * compiled CLI instead of npx, so nothing is downloaded. Skipped on Windows; the
 * self-test workflow runs the action itself on a runner.
 */

const execFileAsync = promisify(execFile)

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const CLI = join(REPO_ROOT, 'dist', 'cli.js')
const RUN = join(REPO_ROOT, 'action', 'run.sh')
const fixture = (name: string) => join(REPO_ROOT, 'tests', 'fixtures', name)

const TIMEOUT_MS = 30_000

interface ActionResult {
  code: number
  stdout: string
  stderr: string
  outputs: Record<string, string>
  summary: string
}

let dir = ''

/**
 * Fixed-name files run.sh writes in RUNNER_TEMP on each call (with MDSC_CLI set,
 * it installs nothing). Its report goes to a new unique file on every call.
 */
const PER_CALL_FILES = ['mdsc-diagnostics.log']

/**
 * Where run.sh writes its report in RUNNER_TEMP: a private directory
 * mdsc-report-<8 random characters>, holding report.json.
 */
const REPORT_PATH = /^mdsc-report-[A-Za-z0-9]{8}\/report\.json$/

/**
 * Every report directory and file currently in the test's RUNNER_TEMP, relative
 * to it, so a directory left behind empty shows up too.
 */
async function reportFiles(): Promise<string[]> {
  return (await readdir(dir, { recursive: true })).filter((name) => name.startsWith('mdsc-report-')).sort()
}

/** What one run's report leaves in RUNNER_TEMP: its directory and the report in it. */
function reportEntries(report: string): string[] {
  const path = relative(dir, report)
  return [dirname(path), path]
}

/**
 * Runs action/run.sh with MDSC_* inputs; non-zero exits resolve with their code.
 * Each call starts with empty output and summary files and without the
 * diagnostics file run.sh writes, so the outputs and the summary are that
 * call's own; its report is the unique file its `report` output names.
 */
async function runAction(env: Record<string, string>): Promise<ActionResult> {
  const outputPath = join(dir, 'output.txt')
  const summaryPath = join(dir, 'summary.md')
  await writeFile(outputPath, '', 'utf8')
  await writeFile(summaryPath, '', 'utf8')
  await Promise.all(PER_CALL_FILES.map((name) => rm(join(dir, name), { force: true })))
  const fullEnv = {
    PATH: process.env.PATH ?? '',
    RUNNER_TEMP: dir,
    GITHUB_OUTPUT: outputPath,
    GITHUB_STEP_SUMMARY: summaryPath,
    MDSC_CLI: `${process.execPath} ${CLI}`,
    ...env,
  }
  let code = 0
  let stdout: string
  let stderr: string
  try {
    ;({ stdout, stderr } = await execFileAsync('bash', [RUN], { cwd: REPO_ROOT, env: fullEnv }))
  } catch (error) {
    const failed = error as { code?: unknown; stdout?: unknown; stderr?: unknown }
    if (typeof failed.code !== 'number') throw error // spawn failure, not an exit code
    code = failed.code
    stdout = typeof failed.stdout === 'string' ? failed.stdout : ''
    stderr = typeof failed.stderr === 'string' ? failed.stderr : ''
  }
  const read = (path: string) => readFile(path, 'utf8').catch(() => '')
  const outputs = Object.fromEntries(
    (await read(outputPath))
      .split('\n')
      .filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  )
  return { code, stdout, stderr, outputs, summary: await read(summaryPath) }
}

beforeAll(async () => {
  await ensureFreshBuild()
}, 180_000)

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mdsc-action-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** A copy of ge-reverse-split.json with the given top-level fields replaced. */
async function writeDataset(name: string, fields: Record<string, unknown>): Promise<string> {
  const data = JSON.parse(await readFile(fixture('ge-reverse-split.json'), 'utf8')) as Record<string, unknown>
  const path = join(dir, name)
  // JSON.stringify writes a lone surrogate as a \udXXX escape: valid JSON that jq refuses.
  await writeFile(path, JSON.stringify({ ...data, ...fields }), 'utf8')
  return path
}

/**
 * A stand-in for the CLI: runs the real one and keeps a copy of exactly what it
 * wrote to stdout, so a test can check the report file the caller gets byte for byte.
 */
async function copyingCli(): Promise<{ cli: string; copy: string }> {
  const script = join(dir, 'copying-cli.sh')
  const copy = join(dir, 'cli-stdout.copy')
  await writeFile(
    script,
    `'${process.execPath}' '${CLI}' "$@" >'${copy}'\ncode=$?\ncat '${copy}'\nexit "$code"\n`,
    'utf8',
  )
  return { cli: `bash ${script}`, copy }
}

/** A stand-in for the CLI that prints `stdout` and exits with `code`. */
async function fakeCli(stdout: string, code: number): Promise<string> {
  const body = join(dir, 'fake-stdout.txt')
  const script = join(dir, 'fake-cli.sh')
  await writeFile(body, stdout, 'utf8')
  await writeFile(script, `cat '${body}'\nexit ${code}\n`, 'utf8')
  return `bash ${script}`
}

/** The summary's table row, found by text it contains. */
const summaryRow = (result: ActionResult, text: string) => result.summary.split('\n').find((line) => line.includes(text))

/** How the summary shows an ASCII path: every punctuation character backslash-escaped. */
const escapedAscii = (value: string) => value.replaceAll(/[!-/:-@[-`{-~]/g, '\\$&')

describe.skipIf(process.platform === 'win32')('GitHub Action wrapper', () => {
  it(
    'passes on clean data and writes the outputs and the summary',
    async () => {
      const result = await runAction({ MDSC_FILE: fixture('ohlcv-valid.csv'), MDSC_FAIL_ON: 'critical' })
      expect(result.code).toBe(0)
      expect(result.outputs.score).toBe('80')
      expect(result.outputs.critical).toBe('0')
      expect(result.outputs.report!.startsWith(join(dir, 'mdsc-report-'))).toBe(true)
      expect(REPORT_PATH.test(relative(dir, result.outputs.report!))).toBe(true)
      expect(result.summary).toContain(`Full report: \`${result.outputs.report}\` (JSON).`)
      expect(result.summary).toContain('market-data-sanity-checker: passed')
      expect(result.summary).toContain('| 80 | 0 |')
    },
    TIMEOUT_MS,
  )

  it(
    'fails the step on a critical finding and still reports',
    async () => {
      const result = await runAction({ MDSC_FILE: fixture('berkshire-bad-tick.json'), MDSC_FAIL_ON: 'critical' })
      expect(result.code).toBe(1)
      expect(result.outputs.critical).toBe('1')
      expect(result.summary).toContain('market-data-sanity-checker: failed')
      expect(result.summary).toContain('BRK\\.A')
      const report = JSON.parse(await readFile(result.outputs.report!, 'utf8'))
      expect(report.symbol).toBe('BRK.A')
    },
    TIMEOUT_MS,
  )

  it(
    'keeps dataset markdown inert inside the job summary table',
    async () => {
      const data = JSON.parse(
        await readFile(fixture('ge-reverse-split.json'), 'utf8'),
      ) as Record<string, unknown>
      data.symbol =
        'AAPL\r\n# forged\n[review](https://evil.example) ![pixel](https://evil.example/pixel) <img src=x> | fake'
      const crafted = join(dir, 'crafted.json')
      await writeFile(crafted, JSON.stringify(data), 'utf8')

      const result = await runAction({ MDSC_FILE: crafted })
      const row = result.summary.split('\n').find((line) => line.includes('forged'))

      expect(row).toContain(
        'AAPL \\# forged \\[review\\]\\(https\\:\\/\\/evil\\.example\\) \\!\\[pixel\\]\\(https\\:\\/\\/evil\\.example\\/pixel\\) \\<img src\\=x\\> \\| fake',
      )
      expect(row?.match(/(?<!\\)\|/g)).toHaveLength(7)
      expect(result.summary).not.toContain('\n# forged')
      expect(result.summary).not.toContain('[review](https://evil.example)')
      expect(result.summary).not.toContain('![pixel]')
      expect(/(^|[^\\])</.test(row ?? '')).toBe(false)
    },
    TIMEOUT_MS,
  )

  it(
    'leaves characters that do not print as visible text out of the job summary table',
    async () => {
      const data = JSON.parse(
        await readFile(fixture('ge-reverse-split.json'), 'utf8'),
      ) as Record<string, unknown>
      const crafted = join(dir, 'crafted.json')
      const rowFor = async (symbol: string) => {
        await writeFile(crafted, JSON.stringify({ ...data, symbol }), 'utf8')
        const result = await runAction({ MDSC_FILE: crafted })
        return { summary: result.summary, row: result.summary.split('\n').find((line) => line.includes('AAPL')) }
      }

      const plain = await rowFor('AAPLabcde')
      // A C0 control, a C1 control, a complete escape sequence, a line separator
      // and a direction override between the letters.
      const controls = await rowFor('AAPL\u0007a\u0085b\u001b[31mc\u2028d\u202Ee')

      expect(plain.row).toContain('| AAPLabcde |')
      expect(controls.row).toBe(plain.row)
      expect(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(controls.summary.replaceAll('\n', ''))).toBe(false)
    },
    TIMEOUT_MS,
  )

  it(
    'encodes CLI diagnostics before replaying them to the runner log',
    async () => {
      const csv = join(dir, 'workflow-command.csv')
      await writeFile(
        csv,
        '"date\n::add-mask::forged",open,high,low,close\n2024-01-02,100,101,99,100.5\n',
        'utf8',
      )

      const result = await runAction({ MDSC_FILE: csv })
      const combinedLog = `${result.stdout}\n${result.stderr}`

      expect(result.code).toBe(2)
      expect(result.stderr).toContain(String.raw`\n::add-mask::forged`)
      expect(result.stderr.trim().split('\n')).toHaveLength(1)
      expect(combinedLog).not.toMatch(/(?:^|\r?\n)::add-mask::forged/)
      expect(result.stdout).toContain('::error title=market-data-sanity-checker::mdsc produced no report')
    },
    TIMEOUT_MS,
  )

  it(
    'keeps diagnostics and summary cells inert in the same gated run',
    async () => {
      const symbol =
        'AAPL\r\n# forged\n[review](https://evil.example) <img src=x> | fake'
      const result = await runAction({
        MDSC_FILE: fixture('ohlcv-valid.csv'),
        MDSC_SYMBOL: symbol,
        MDSC_MIN_SCORE: '100',
      })
      const prefix = 'mdsc: CLI diagnostics: '
      const row = result.summary.split('\n').find((line) => line.includes('forged'))

      expect(result.code).toBe(1)
      expect(result.stderr.startsWith(prefix)).toBe(true)
      expect(result.stderr.trimEnd().split('\n')).toHaveLength(1)
      expect(JSON.parse(result.stderr.slice(prefix.length).trimEnd())).toBe(
        'mdsc: gate failed — score 80 below --min-score 100\n',
      )
      expect(row).toContain(
        'AAPL \\# forged \\[review\\]\\(https\\:\\/\\/evil\\.example\\) \\<img src\\=x\\> \\| fake',
      )
      expect(row?.match(/(?<!\\)\|/g)).toHaveLength(7)
      expect(result.summary).not.toContain('\n# forged')
      expect(result.summary).not.toContain('[review](https://evil.example)')
      expect(/(^|[^\\])</.test(row ?? '')).toBe(false)
    },
    TIMEOUT_MS,
  )

  // Runner v2.338.2 ActionCommand.TryParse searches for ##[ anywhere in a line,
  // including inside JSON strings. A line prefix only protects the V2 :: syntax.
  it.each([
    ['inline warning', 'date##[warning]forged'],
    ['legacy properties', 'date##[error title=forged]message'],
    ['mask command', 'date##[add-mask]forged'],
    ['multiline stop command', 'date\n##[stop-commands]forged'],
    ['ordinary punctuation', 'date#price\\u0023 café%0a'],
  ])(
    'preserves the %s diagnostic as data rather than a runner command',
    async (_name, header) => {
      const csv = join(dir, 'legacy-command.csv')
      await writeFile(csv, `"${header}",open,high,low,close\n2024-01-02,100,101,99,100.5\n`, 'utf8')

      const result = await runAction({ MDSC_FILE: csv })
      const prefix = 'mdsc: CLI diagnostics: '

      expect(result.code).toBe(2)
      expect(result.outputs).toEqual({})
      expect(result.stderr.startsWith(prefix)).toBe(true)
      expect(result.stderr.trimEnd().split('\n')).toHaveLength(1)
      // Unlike a start-of-line check, this excludes the legacy protocol even
      // after a benign prefix, and regardless of the command name or properties.
      expect(result.stderr).not.toMatch(/##\[|(?:^|\r?\n)\s*::/)
      const terminalSafeHeader = header.replaceAll('\n', String.raw`\n`)
      expect(JSON.parse(result.stderr.slice(prefix.length).trimEnd())).toBe(
        `mdsc: CSV is missing required column(s): timestamp. Found columns: ${terminalSafeHeader}, open, high, low, close\n`,
      )
      expect(result.stdout).toContain('::error title=market-data-sanity-checker::mdsc produced no report')
    },
    TIMEOUT_MS,
  )

  it(
    'returns only its own outputs and summary when called again in the same test',
    async () => {
      const first = await runAction({ MDSC_FILE: fixture('ohlcv-valid.csv') })
      expect(first.code).toBe(0)
      expect(first.outputs.score).toBe('80')
      expect(first.summary).toContain('market-data-sanity-checker: passed')

      const csv = join(dir, 'no-report.csv')
      await writeFile(csv, 'when,open,high,low,close\n2024-01-02,100,101,99,100.5\n', 'utf8')
      const second = await runAction({ MDSC_FILE: csv })
      expect(second.code).toBe(2)
      expect(second.stdout).toContain('mdsc produced no report')
      expect(second.outputs).toEqual({})
      expect(second.summary).toBe('')
      // The failed call removes its own unusable report file and its directory; the first call's report stays.
      expect(await reportFiles()).toEqual(reportEntries(first.outputs.report!))
    },
    TIMEOUT_MS,
  )

  it(
    'keeps each run\'s report when the Action runs twice in the same job',
    async () => {
      const first = await runAction({ MDSC_FILE: fixture('ohlcv-valid.csv') })
      const second = await runAction({ MDSC_FILE: fixture('berkshire-bad-tick.json') })
      expect(first.code).toBe(0)
      expect(second.code).toBe(1)

      const firstPath = first.outputs.report!
      const secondPath = second.outputs.report!
      expect(firstPath).not.toBe(secondPath)
      expect(dirname(firstPath)).not.toBe(dirname(secondPath))
      expect(await reportFiles()).toEqual([...reportEntries(firstPath), ...reportEntries(secondPath)].sort())
      expect(first.summary).toContain(`Full report: \`${firstPath}\` (JSON).`)
      expect(second.summary).toContain(`Full report: \`${secondPath}\` (JSON).`)

      const firstReport = JSON.parse(await readFile(firstPath, 'utf8')) as { sanity_score: number; symbol: string }
      const secondReport = JSON.parse(await readFile(secondPath, 'utf8')) as { sanity_score: number; symbol: string }
      expect(String(firstReport.sanity_score)).toBe(first.outputs.score)
      expect(String(secondReport.sanity_score)).toBe(second.outputs.score)
      expect(secondReport.symbol).toBe('BRK.A')
      expect(firstReport.symbol).not.toBe('BRK.A')
    },
    TIMEOUT_MS,
  )

  it(
    'writes no report and no report output when a later call is rejected before mdsc runs',
    async () => {
      const first = await runAction({ MDSC_FILE: fixture('ohlcv-valid.csv') })
      expect(first.code).toBe(0)
      expect(existsSync(first.outputs.report!)).toBe(true)

      const second = await runAction({ MDSC_FILE: fixture('ohlcv-valid.csv'), MDSC_FAIL_ON: 'error' })
      expect(second.code).toBe(2)
      expect(second.stdout).toContain("'fail-on' must be")
      expect(second.outputs).toEqual({})
      expect(await reportFiles()).toEqual(reportEntries(first.outputs.report!))
    },
    TIMEOUT_MS,
  )

  it(
    'gates on warnings with fail-on warning, and on min-score',
    async () => {
      const clean = fixture('ohlcv-valid.csv')
      expect((await runAction({ MDSC_FILE: clean, MDSC_FAIL_ON: 'warning' })).code).toBe(1)
      // Any case, as the CLI takes it.
      expect((await runAction({ MDSC_FILE: clean, MDSC_FAIL_ON: 'Warning' })).code).toBe(1)
      expect((await runAction({ MDSC_FILE: clean, MDSC_MIN_SCORE: '80' })).code).toBe(0)
      expect((await runAction({ MDSC_FILE: clean, MDSC_MIN_SCORE: '81' })).code).toBe(1)
    },
    TIMEOUT_MS,
  )

  it(
    'passes the currency input to mdsc as --currency only when it is set',
    async () => {
      const clean = fixture('ohlcv-valid.csv')
      const readReport = async (result: ActionResult) =>
        JSON.parse(await readFile(result.outputs.report!, 'utf8')) as { findings: Array<{ rule: string }> }

      const plain = await runAction({ MDSC_FILE: clean })
      expect(plain.code).toBe(0)
      const without = await readReport(plain)
      expect(without.findings.map((finding) => finding.rule)).toContain('CURRENCY_SUSPECT')

      const labelled = await runAction({ MDSC_FILE: clean, MDSC_CURRENCY: 'USD' })
      expect(labelled.code).toBe(0)
      const withCurrency = await readReport(labelled)
      expect(withCurrency.findings.map((finding) => finding.rule)).not.toContain('CURRENCY_SUSPECT')

      // One quoted argument: a value with spaces reaches mdsc whole, which rejects it.
      const injected = await runAction({ MDSC_FILE: clean, MDSC_CURRENCY: 'USD --fail-on info' })
      expect(injected.code).toBe(2)
      expect(injected.stderr).toContain('--currency')
      expect(injected.stdout).toContain('mdsc produced no report (exit 2)')
    },
    TIMEOUT_MS,
  )

  it(
    'leaves nothing behind when mdsc produces no report',
    async () => {
      const csv = join(dir, 'no-report.csv')
      await writeFile(csv, 'when,open,high,low,close\n2024-01-02,100,101,99,100.5\n', 'utf8')
      const result = await runAction({ MDSC_FILE: csv })
      expect(result.code).toBe(2)
      expect(result.outputs).toEqual({})
      expect(await reportFiles()).toEqual([])
    },
    TIMEOUT_MS,
  )

  it(
    'shows in the log when a JSON file\'s own currency was used instead of the currency input',
    async () => {
      const prefix = 'mdsc: CLI diagnostics: '
      const diagnostics = (result: ActionResult) =>
        result.stderr.startsWith(prefix) ? (JSON.parse(result.stderr.slice(prefix.length).trimEnd()) as string) : ''
      const file = fixture('ge-reverse-split.json') // carries "currency": "USD"

      const differs = await runAction({ MDSC_FILE: file, MDSC_CURRENCY: 'EUR' })
      expect(diagnostics(differs)).toBe(
        `mdsc: note — ${file} has its own currency "USD": used it, not --currency "EUR"\n`,
      )
      const same = await runAction({ MDSC_FILE: file, MDSC_CURRENCY: 'USD' })
      expect(diagnostics(same)).not.toContain('own currency')
      // The report and the step's result do not change.
      expect(differs.code).toBe(same.code)
      expect(differs.outputs.score).toBe(same.outputs.score)
    },
    TIMEOUT_MS,
  )

  it(
    'defaults to the exact package version of this ref, and accepts an explicit one',
    async () => {
      const pkg = JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }
      const clean = fixture('ohlcv-valid.csv')
      expect((await runAction({ MDSC_FILE: clean })).stdout).toContain(`market-data-sanity-checker@${pkg.version}\n`)
      expect((await runAction({ MDSC_FILE: clean, MDSC_VERSION: '1' })).stdout).toContain('market-data-sanity-checker@1\n')
      expect((await runAction({ MDSC_FILE: clean, MDSC_VERSION: '2.0.0-rc.0' })).stdout).toContain('market-data-sanity-checker@2.0.0-rc.0\n')
    },
    TIMEOUT_MS,
  )

  it.each([
    [{ MDSC_FILE: '' }, "'file' input is required"],
    [{ MDSC_FILE: 'missing.csv' }, 'file not found'],
    [{ MDSC_VERSION: '1 --registry=http://evil' }, "'version' must be"],
    [{ MDSC_VERSION: 'latest' }, "'version' must be"],
    [{ MDSC_VERSION: '2.0-rc.0' }, "'version' must be"],
    [{ MDSC_VERSION: '2.0.0-rc.0 --registry=http://evil' }, "'version' must be"],
    [{ MDSC_FAIL_ON: 'error' }, "'fail-on' must be"],
    [{ MDSC_MIN_SCORE: '101' }, "'min-score' must be"],
    [{ MDSC_MIN_SCORE: '80; ls' }, "'min-score' must be"],
  ])(
    'rejects invalid input %o with exit 2 before running mdsc',
    async (env, message) => {
      const result = await runAction({ MDSC_FILE: fixture('ohlcv-valid.csv'), ...env })
      expect(result.code).toBe(2)
      expect(result.stdout).toContain(message)
      expect(result.outputs).toEqual({})
    },
    TIMEOUT_MS,
  )

  it(
    'encodes rejected action inputs before emitting an error annotation',
    async () => {
      const result = await runAction({
        MDSC_FILE: fixture('ohlcv-valid.csv'),
        MDSC_VERSION: 'latest\n::warning::forged',
      })

      expect(result.code).toBe(2)
      expect(result.stdout).toContain(String.raw`\n::warning::forged`)
      expect(result.stdout.trim().split('\n')).toHaveLength(1)
      expect(result.stdout).not.toMatch(/(?:^|\r?\n)::warning::forged/)
    },
    TIMEOUT_MS,
  )

  it(
    'preserves rejected input inside the one intended error annotation',
    async () => {
      const version = 'latest\r\n##[warning]forged%0A::add-mask::value#café'
      const result = await runAction({ MDSC_FILE: fixture('ohlcv-valid.csv'), MDSC_VERSION: version })
      const prefix = '::error title=market-data-sanity-checker::'

      expect(result.code).toBe(2)
      expect(result.outputs).toEqual({})
      expect(result.stderr).toBe('')
      expect(result.stdout.startsWith(prefix)).toBe(true)
      expect(result.stdout.trimEnd().split('\n')).toHaveLength(1)
      expect(result.stdout).not.toContain('##[')
      // The runner unescapes %25 after parsing the fixed V2 error command.
      expect(JSON.parse(result.stdout.slice(prefix.length).trimEnd().replaceAll('%25', '%'))).toBe(
        `'version' must be a major, major.minor or exact version, got: ${version}`,
      )
    },
    TIMEOUT_MS,
  )

  it.each(['symbol', 'source'])(
    'reads the score, the counts and the summary from a report with a lone surrogate in the %s',
    async (field) => {
      const plainFile = await writeDataset('plain.json', { [field]: 'SAB' })
      const plain = await runAction({ MDSC_FILE: plainFile })
      const { cli, copy } = await copyingCli()
      const loneFile = await writeDataset('plain.json', { [field]: 'SA\ud800B' })
      expect(await readFile(loneFile, 'utf8')).toContain(String.raw`"SA\ud800B"`)

      const lone = await runAction({ MDSC_FILE: loneFile, MDSC_CLI: cli })

      expect(lone.stdout).not.toContain('mdsc produced no report')
      expect(lone.code).toBe(plain.code)
      expect(lone.code).toBe(0)
      const { report, ...outputs } = lone.outputs
      const { report: plainReport, ...plainOutputs } = plain.outputs
      expect(outputs).toEqual(plainOutputs)
      expect(outputs).toEqual({ score: '100', critical: '0', warning: '0', info: '0' })
      // The same summary, the lone surrogate left out like any character that does not print.
      expect(lone.summary.replace(report!, '<report>')).toBe(plain.summary.replace(plainReport!, '<report>'))
      if (field === 'symbol') expect(summaryRow(lone, 'plain')).toContain('| SAB |')
      // The report the caller gets is exactly what mdsc wrote, escape included.
      const bytes = await readFile(report!)
      expect(bytes.equals(await readFile(copy))).toBe(true)
      expect(bytes.toString('utf8')).toContain(String.raw`"SA\ud800B"`)
      expect(REPORT_PATH.test(relative(dir, report!))).toBe(true)
    },
    TIMEOUT_MS,
  )

  it.each([
    ['writes nothing and exits 0', '', 0],
    ['writes a JSON value without a score and exits 0', '{"summary":{"critical":0,"warning":0,"info":0}}\n', 0],
    ['writes a null score and exits 1', '{"sanity_score":null,"summary":{"critical":0,"warning":0,"info":0}}\n', 1],
    ['writes a cut-off report and exits 3', '{\n  "symbol": "SA\\ud800B",\n  "sanity_score": 100,\n', 3],
    ['writes text that is not JSON and exits 2', 'mdsc: something went wrong\n', 2],
  ])(
    'still fails as before when mdsc %s',
    async (_name, stdout, cliCode) => {
      const result = await runAction({ MDSC_FILE: fixture('ohlcv-valid.csv'), MDSC_CLI: await fakeCli(stdout, cliCode) })
      expect(result.code).toBe(cliCode === 0 ? 2 : cliCode)
      expect(result.stdout).toContain(
        `::error title=market-data-sanity-checker::mdsc produced no report (exit ${cliCode})\n`,
      )
      expect(result.outputs).toEqual({})
      expect(result.summary).toBe('')
      expect(await reportFiles()).toEqual([])
    },
    TIMEOUT_MS,
  )

  it.each([
    ['a CSI sequence', '\u001b[31m'],
    ['an OSC title ended by BEL', '\u001b]0;title\u0007'],
    ['an OSC hyperlink ended by ST', '\u001b]8;;https://evil.example\u001b\\'],
    ['a two-character sequence', '\u001bM'],
    ['an 8-bit CSI sequence', '\u009b31m'],
  ])(
    'leaves %s out of the job summary whole, payload included',
    async (_name, sequence) => {
      const file = await writeDataset('crafted.json', { symbol: 'AAPLx' })
      const plain = await runAction({ MDSC_FILE: file })
      await writeDataset('crafted.json', { symbol: `AAPL${sequence}x` })
      const crafted = await runAction({ MDSC_FILE: file })

      expect(summaryRow(plain, 'AAPL')).toContain('| AAPLx |')
      expect(summaryRow(crafted, 'AAPL')).toBe(summaryRow(plain, 'AAPL'))
    },
    TIMEOUT_MS,
  )

  it(
    'leaves a terminal sequence out of the file name cell of the job summary',
    async () => {
      const plain = await runAction({ MDSC_FILE: await writeDataset('namex.json', {}) })
      const crafted = await runAction({ MDSC_FILE: await writeDataset('name\u001b]0;title\u0007x.json', {}) })

      const cell = `| ${escapedAscii(join(dir, 'namex.json'))} |`
      expect(summaryRow(plain, 'namex')).toContain(cell)
      expect(summaryRow(crafted, 'name')).toBe(summaryRow(plain, 'namex'))
    },
    TIMEOUT_MS,
  )

  it(
    'keeps ordinary text in the job summary byte for byte',
    async () => {
      const symbol =
        'AAPL café 東京 \u{1F468}‍\u{1F469}‍\u{1F467} a‌b\r\n\nc !"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~ x'
      const file = await writeDataset('plain.json', { symbol })
      const result = await runAction({ MDSC_FILE: file })

      expect(summaryRow(result, 'AAPL')).toBe(
        `| ${escapedAscii(file)} | ` +
          'AAPL café 東京 \u{1F468}‍\u{1F469}‍\u{1F467} a‌b c ' +
          String.raw`\!\"\#\$\%\&\'\(\)\*\+\,\-\.\/\:\;\<\=\>\?\@\[\\\]\^\_\`\{\|\}\~ x` +
          ' | 100 | 0 | 0 | 0 |',
      )
    },
    TIMEOUT_MS,
  )
})
