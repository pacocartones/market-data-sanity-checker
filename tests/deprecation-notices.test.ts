import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { beforeAll, describe, expect, expectTypeOf, it } from 'vitest'
import { CLI, REPO_ROOT, ensureFreshBuild } from './helpers/built-cli'
import {
  compareDatasets,
  compareRegistry,
  ingestFile,
  marketDataSetSchema,
  registry,
  type Finding,
  type ReportedFinding,
} from '../src/index'

/**
 * The 1.x notices that announce the 2.0 changes (docs/proposals/v2.0.md, C1-C3): each one is a
 * single stderr line, printed exactly in the case it describes and never otherwise, and it
 * changes neither the exit code nor stdout.
 */

const execFileAsync = promisify(execFile)
const CLI_TIMEOUT_MS = 30_000
const fixture = (name: string) => join(REPO_ROOT, 'tests', 'fixtures', name)

const NOTE_PREFIX = 'mdsc: note: from 2.0'
const NOTE_RULES = 'mdsc: note: from 2.0 an unknown rule id exits 2 (usage error), not 1.'
const NOTE_USAGE = 'mdsc: note: from 2.0 usage errors exit 2, not 1.'
const NOTE_COMPARE =
  'mdsc: note: from 2.0 invalid input to compare is reported as SCHEMA_INVALID and exits 1, like check.'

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

function stderrLines(result: CliResult): string[] {
  return result.stderr.trimEnd().split('\n')
}

/** The notice lines in stderr (any of the three). */
function notes(result: CliResult): string[] {
  return result.stderr.split('\n').filter((line) => line.startsWith(NOTE_PREFIX))
}

let dir: string
let invalidDataset: string

beforeAll(async () => {
  await ensureFreshBuild()
  dir = await mkdtemp(join(tmpdir(), 'mdsc-notices-'))
  invalidDataset = join(dir, 'bad-date.json')
  await writeFile(
    invalidDataset,
    JSON.stringify({
      symbol: 'BAD',
      source: 'test',
      bars: [{ timestamp: '2024-02-30', open: 1, high: 1, low: 1, close: 1 }],
    }),
    'utf8',
  )
  return () => rm(dir, { recursive: true, force: true })
}, 180_000)

describe('C1 — mdsc rules <unknown-id>', () => {
  it('prints the notice once, after the diagnostic; exit 1 and empty stdout as before', async () => {
    for (const format of ['table', 'json']) {
      const result = await runCli(['rules', 'NOPE_RULE', '--format', format])
      expect(result.code).toBe(1)
      expect(result.stdout).toBe('')
      expect(stderrLines(result)).toEqual(['mdsc: unknown rule "NOPE_RULE"', NOTE_RULES])
    }
  }, CLI_TIMEOUT_MS)

  it('keeps the "did you mean" lines before the notice', async () => {
    const result = await runCli(['rules', 'SPLIT_NOTHING_LIKE_THIS'])
    expect(result.code).toBe(1)
    const lines = stderrLines(result)
    expect(lines[1]).toMatch(/^mdsc: did you mean one of: SPLIT_/)
    expect(lines.at(-1)).toBe(NOTE_RULES)
    expect(notes(result)).toEqual([NOTE_RULES])
  }, CLI_TIMEOUT_MS)

  it('prints no notice for a known id, the catalog, or an invalid --format (exit 2)', async () => {
    const known = await runCli(['rules', 'split_not_adjusted', '--format', 'json'])
    expect(known.code).toBe(0)
    expect(known.stderr).toBe('')
    const catalog = await runCli(['rules'])
    expect(catalog.code).toBe(0)
    expect(catalog.stderr).toBe('')
    const badFormat = await runCli(['rules', 'NOPE_RULE', '--format', 'yaml'])
    expect(badFormat.code).toBe(2)
    expect(notes(badFormat)).toEqual([])
  }, CLI_TIMEOUT_MS)
})

describe('C2 — command-line usage errors', () => {
  const cases: [string[], string][] = [
    [['check', '--bogus'], "error: unknown option '--bogus'"],
    [['nosuch'], "error: unknown command 'nosuch'"],
    [['check', '--file'], "error: option '--file <path>' argument missing"],
    [['check', '--format'], "error: option '--format <format>' argument missing"],
    [['history'], "error: required option '--symbol <symbol>' not specified"],
    [['providers', 'extra'], "error: too many arguments for 'providers'. Expected 0 arguments but got 1: extra."],
  ]

  for (const [args, message] of cases) {
    it(`mdsc ${args.join(' ')}: parser message, then the notice; exit 1, empty stdout`, async () => {
      const result = await runCli(args)
      expect(result.code).toBe(1)
      expect(result.stdout).toBe('')
      expect(stderrLines(result)).toEqual([message, NOTE_USAGE])
    }, CLI_TIMEOUT_MS)
  }

  it('mdsc help <unknown>: the help on stderr, then the notice; exit 1, empty stdout', async () => {
    const result = await runCli(['help', 'nosuch'])
    const help = await runCli(['help'])
    expect(result.code).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe(`${help.stdout}${NOTE_USAGE}\n`)
    expect(notes(result)).toEqual([NOTE_USAGE])
  }, CLI_TIMEOUT_MS)

  it('prints no notice for --help, --version, mdsc help or bare mdsc (exit 0)', async () => {
    for (const args of [['--help'], ['--version'], [], ['check', '--help'], ['help'], ['help', 'check']]) {
      const result = await runCli(args)
      expect(result.code).toBe(0)
      expect(result.stderr).toBe('')
      expect(result.stdout).not.toContain(NOTE_PREFIX)
    }
  }, CLI_TIMEOUT_MS)

  it('prints no notice for flag values the CLI validates itself (exit 2)', async () => {
    for (const args of [
      ['check', '--file', fixture('ohlcv-valid.csv'), '--fail-on', 'bogus'],
      ['check', '--file', fixture('ohlcv-valid.csv'), '--format', 'yaml'],
      ['history', '--symbol', 'X', '--limit', '0'],
      ['schema'],
    ]) {
      const result = await runCli(args)
      expect(result.code).toBe(2)
      expect(notes(result)).toEqual([])
    }
  }, CLI_TIMEOUT_MS)
})

describe('C3 — mdsc compare on structurally invalid input', () => {
  const valid = fixture('ohlcv-valid.csv')

  it('ends the issue list with the notice, once; exit 2 and empty stdout as before', async () => {
    for (const files of [`${invalidDataset},${valid}`, `${valid},${invalidDataset}`]) {
      const result = await runCli(['compare', '--files', files, '--format', 'json'])
      expect(result.code).toBe(2)
      expect(result.stdout).toBe('')
      const lines = stderrLines(result)
      expect(lines[0]).toMatch(/^mdsc: compare input [ab] \(.*bad-date\.json\) has invalid structure in 1 place:$/)
      expect(lines.at(-1)).toBe(NOTE_COMPARE)
      expect(notes(result)).toEqual([NOTE_COMPARE])
    }
  }, CLI_TIMEOUT_MS)

  it('prints no notice for a valid pair, for other compare errors, or for check on the same file', async () => {
    const ok = await runCli(['compare', '--files', `${valid},${valid}`, '--format', 'json'])
    expect(ok.code).toBe(0)
    expect(ok.stderr).toBe('')

    const missing = await runCli(['compare', '--files', `${join(dir, 'missing.csv')},${valid}`])
    expect(missing.code).toBe(2)
    expect(notes(missing)).toEqual([])

    const check = await runCli(['check', '--file', invalidDataset, '--format', 'json'])
    expect(check.code).toBe(1)
    expect(notes(check)).toEqual([])
    const report = JSON.parse(check.stdout) as { findings: { rule: string }[] }
    expect(report.findings.map((finding) => finding.rule)).toEqual(['SCHEMA_INVALID'])
  }, CLI_TIMEOUT_MS)
})

describe('stdout and reports are unchanged', () => {
  const normalize = (json: string) => json.replace(/"generated_at": "[^"]+"/, '"generated_at": "<time>"')

  it('rules --format json is byte-identical to the registries', async () => {
    const catalog = await runCli(['rules', '--format', 'json'])
    expect(catalog.stdout).toBe(
      `${JSON.stringify({ single_source: registry.map((r) => r.meta), compare: compareRegistry.map((r) => r.meta) }, null, 2)}\n`,
    )
    const one = await runCli(['rules', 'SPLIT_NOT_ADJUSTED', '--format', 'json'])
    expect(one.stdout).toBe(`${JSON.stringify(registry.find((r) => r.meta.id === 'SPLIT_NOT_ADJUSTED')!.meta, null, 2)}\n`)
  }, CLI_TIMEOUT_MS)

  it('compare --format json is byte-identical to the SDK report and carries no notice', async () => {
    const a = fixture('ohlcv-valid.csv')
    const b = fixture('ohlcv-zero-volume-moved.csv')
    const result = await runCli(['compare', '--files', `${a},${b}`, '--format', 'json'])
    expect(result.stderr).not.toContain(NOTE_PREFIX)
    const read = async (path: string) => marketDataSetSchema.parse(await ingestFile(path, { source: basename(path) }))
    const expected = compareDatasets(await read(a), await read(b))
    expect(normalize(result.stdout)).toBe(`${normalize(JSON.stringify(expected, null, 2))}\n`)
  }, CLI_TIMEOUT_MS)

  it('never prints a notice on stdout', async () => {
    for (const args of [
      ['rules', 'NOPE_RULE'],
      ['check', '--bogus'],
      ['compare', '--files', `${invalidDataset},${fixture('ohlcv-valid.csv')}`],
    ]) {
      expect((await runCli(args)).stdout).not.toContain(NOTE_PREFIX)
    }
  }, CLI_TIMEOUT_MS)
})

describe('C4 — ReportedFinding', () => {
  it('is exported: a Finding with references and occurrences required', () => {
    expectTypeOf<ReportedFinding>().toExtend<Finding>()
    expectTypeOf<ReportedFinding['references']>().toEqualTypeOf<string[]>()
    expectTypeOf<ReportedFinding['occurrences']>().toEqualTypeOf<number>()
    expectTypeOf<Finding>().not.toExtend<ReportedFinding>()
    // Finding itself is unchanged: both fields stay optional.
    expectTypeOf<Finding['references']>().toEqualTypeOf<string[] | undefined>()
    expectTypeOf<Finding['occurrences']>().toEqualTypeOf<number | undefined>()
  })
})
