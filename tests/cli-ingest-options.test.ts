import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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

  it('says that two codes are for compare when the value has a comma, before reading the file', async () => {
    const result = await runCli(['check', '--file', 'does-not-exist.csv', '--currency', 'GBX,GBP'])
    expect(result.code).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr.trim()).toBe(
      'mdsc: --currency "GBX,GBP": currency must be a 3-letter uppercase code (e.g. USD, EUR, GBX); ' +
        'check reads one file and takes one code; one code per file is for `mdsc compare --files`',
    )
  }, CLI_TIMEOUT_MS)

  it('keeps the plain message for an invalid value without a comma', async () => {
    const result = await runCli(['check', '--file', 'does-not-exist.csv', '--currency', 'usd'])
    expect(result.stderr.trim()).toBe('mdsc: --currency "usd": currency must be a 3-letter uppercase code (e.g. USD, EUR, GBX)')
  }, CLI_TIMEOUT_MS)

  it('says in the help that it is for files and that a JSON currency wins', async () => {
    const { stdout } = await runCli(['check', '--help'])
    expect(stdout.replace(/\s+/g, ' ')).toContain('a currency already in a JSON file wins')
  }, CLI_TIMEOUT_MS)
})

describe('compare --currency', () => {
  // A GBX/GBP pair: the same prices, the pence file ×100. Written to a temp dir per test.
  const days = Array.from({ length: 10 }, (_, index) => new Date(Date.UTC(2025, 2, 3 + index)).toISOString().slice(0, 10))
  const closeOn = (index: number) => 50 + (index % 4) * 0.25
  const csv = (scale: number) =>
    ['date,open,high,low,close,volume']
      .concat(days.map((day, index) => {
        const close = closeOn(index) * scale
        return `${day},${close},${close * 1.01},${close * 0.99},${close},${1000 + index}`
      }))
      .join('\n') + '\n'

  interface CompareJson {
    findings: Array<{ rule: string; severity: string; evidence: Record<string, unknown> }>
    consistency_score: number
  }
  const currencyFindings = (stdout: string) =>
    (JSON.parse(stdout) as CompareJson).findings.filter((finding) => finding.rule === 'CURRENCY_MISMATCH')

  let dir: string
  let gbx: string
  let gbp: string
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mdsc-compare-currency-'))
    gbx = join(dir, 'pence.csv')
    gbp = join(dir, 'pounds.csv')
    await writeFile(gbx, csv(100), 'utf8')
    await writeFile(gbp, csv(1), 'utf8')
  })
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('one code labels both files', async () => {
    const result = await runCli(['compare', '--files', `${AV_CSV},${AV_CSV}`, '--currency', 'USD', '--format', 'json'])
    expect(result.code).toBe(0)
    const report = JSON.parse(result.stdout) as CompareJson
    expect(report.consistency_score).toBe(100)
    expect(currencyFindings(result.stdout)).toEqual([])
  }, CLI_TIMEOUT_MS)

  it('two codes label the first and the second file, in --files order', async () => {
    const result = await runCli(['compare', '--files', `${gbx},${gbp}`, '--currency', 'GBX,GBP', '--format', 'json'])
    expect(result.stderr).toBe('')
    const findings = currencyFindings(result.stdout)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      severity: 'info',
      evidence: { reason: 'sub_unit_pair', currency_a: 'GBX', currency_b: 'GBP', expected_factor: 100 },
    })
    // Labelled, the unit gap is one CURRENCY_MISMATCH note, not close divergences.
    const rules = (JSON.parse(result.stdout) as CompareJson).findings.map((finding) => finding.rule)
    expect(rules).not.toContain('CLOSE_DIVERGENCE')

    // Swapped labels: the closes no longer match the labels.
    const swapped = await runCli(['compare', '--files', `${gbx},${gbp}`, '--currency', 'GBP,GBX', '--format', 'json'])
    expect(currencyFindings(swapped.stdout)[0]).toMatchObject({
      severity: 'warning',
      evidence: { reason: 'sub_unit_label_conflict', currency_a: 'GBP', currency_b: 'GBX' },
    })
  }, CLI_TIMEOUT_MS * 2)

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

  it.each([
    ['USD,eur', 'second code "eur"'],
    ['us,USD', 'first code "us"'],
    ['USD,', 'second code ""'],
  ])('rejects --currency %s before reading the files, naming the wrong code', async (codes, named) => {
    const result = await runCli(['compare', '--files', 'missing-a.csv,missing-b.csv', '--currency', codes])
    expect(result.code).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr.trim()).toBe(
      `mdsc: --currency ${JSON.stringify(codes)}: ${named}: currency must be a 3-letter uppercase code (e.g. USD, EUR, GBX)`,
    )
  }, CLI_TIMEOUT_MS)

  it('rejects three codes before reading the files', async () => {
    const result = await runCli(['compare', '--files', 'missing-a.csv,missing-b.csv', '--currency', 'USD,GBP,EUR'])
    expect(result.code).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('mdsc: --currency "USD,GBP,EUR": give one code for both files, or two separated by a comma')
    expect(result.stderr).toContain('not 3')
    expect(result.stderr).not.toContain('missing-a.csv')
  }, CLI_TIMEOUT_MS)

  it('a JSON file keeps its own currency on its side only', async () => {
    const json = join(dir, 'labelled.json')
    const bars = days.map((day, index) => {
      const close = closeOn(index)
      return { date: day, open: close, high: close * 1.01, low: close * 0.99, close, volume: 1000 + index }
    })
    await writeFile(json, JSON.stringify({ symbol: 'DEMO', source: 'labelled', currency: 'USD', bars }), 'utf8')
    const result = await runCli(['compare', '--files', `${json},${gbx}`, '--currency', 'GBP,GBX', '--format', 'json'])
    const findings = currencyFindings(result.stdout)
    expect(findings).toHaveLength(1)
    // a: the JSON's USD wins over GBP; b: the CSV takes GBX from the option.
    expect(findings[0]).toMatchObject({
      severity: 'warning',
      evidence: { reason: 'different_currency', currency_a: 'USD', currency_b: 'GBX' },
    })
  }, CLI_TIMEOUT_MS)

  it('says in the help that it takes one code or one per source, for files and providers, as a fallback', async () => {
    const { stdout } = await runCli(['compare', '--help'])
    const help = stdout.replace(/\s+/g, ' ')
    expect(help).toContain('--currency <code[,code]>')
    expect(help).toContain('one code for both, or two separated by a comma in the order of --files or --providers')
    expect(help).toContain('a currency already in a JSON file, or sent by the provider, wins')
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

describe('ignored-columns note with many or long names', () => {
  const days = Array.from({ length: 30 }, (_, index) => new Date(Date.UTC(2024, 0, 1 + index)).toISOString().slice(0, 10))
  const extraNames = (count: number) => Array.from({ length: count }, (_, index) => `extra${index + 1}`)
  const csvWith = (extra: string[]) =>
    [['date', 'open', 'high', 'low', 'close', 'volume', ...extra].join(',')]
      .concat(days.map((day, index) => [day, 100, 101, 99, 100 + (index % 3) * 0.1, 1000 + index, ...extra.map(() => 1)].join(',')))
      .join('\n') + '\n'
  const jsonWith = (extra: string[]) =>
    JSON.stringify(
      days.map((date, index) => ({
        date,
        open: 100,
        high: 101,
        low: 99,
        close: 100 + (index % 3) * 0.1,
        volume: 1000 + index,
        ...Object.fromEntries(extra.map((name) => [name, 1])),
      })),
    )
  const quoted = (names: string[]) => names.map((name) => JSON.stringify(name)).join(', ')

  let dir: string
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mdsc-ignored-note-'))
  })
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  const noteFor = async (kind: 'csv' | 'json', extra: string[]) => {
    const file = join(dir, `data.${kind}`)
    await writeFile(file, kind === 'csv' ? csvWith(extra) : jsonWith(extra), 'utf8')
    const result = await runCli(['check', '--file', file, '--symbol', 'DEMO', '--currency', 'USD', '--format', 'json'])
    return { file, notes: result.stderr.split('\n').filter((line) => line.includes('mdsc: note — ignored')) }
  }
  const label = { csv: 'CSV column(s)', json: 'JSON bar key(s)' }

  it.each(['csv', 'json'] as const)('%s: names all of 10 ignored names, as before', async (kind) => {
    const names = extraNames(10)
    const { file, notes } = await noteFor(kind, names)
    expect(notes).toEqual([`mdsc: note — ignored ${label[kind]} in ${file}: ${quoted(names)}`])
  }, CLI_TIMEOUT_MS)

  it.each(['csv', 'json'] as const)('%s: names the first 10 of 11 ignored names, then "and 1 more"', async (kind) => {
    const names = extraNames(11)
    const { file, notes } = await noteFor(kind, names)
    expect(notes).toEqual([`mdsc: note — ignored ${label[kind]} in ${file}: ${quoted(names.slice(0, 10))}, and 1 more`])
  }, CLI_TIMEOUT_MS)

  it.each(['csv', 'json'] as const)('%s: keeps a name of 80 characters and cuts a longer one with a visible mark', async (kind) => {
    const exact = 'a'.repeat(80)
    const long = 'b'.repeat(120)
    const { file, notes } = await noteFor(kind, [exact, long])
    expect(notes).toEqual([
      `mdsc: note — ignored ${label[kind]} in ${file}: "${exact}", "${'b'.repeat(80)}"… (120 characters)`,
    ])
  }, CLI_TIMEOUT_MS)
})

describe('note when a JSON file\'s own currency wins over --currency', () => {
  const bars = Array.from({ length: 30 }, (_, index) => ({
    date: new Date(Date.UTC(2024, 0, 1 + index)).toISOString().slice(0, 10),
    open: 100,
    high: 101,
    low: 99,
    close: 100 + (index % 3) * 0.1,
    volume: 1000 + index,
  }))
  const noteLines = (stderr: string) => stderr.split('\n').filter((line) => line.includes('own currency'))
  const expected = (file: string, own: string, flag: string) =>
    `mdsc: note — ${file} has its own currency "${own}": used it, not --currency "${flag}"`
  const withoutTime = (stdout: string) => ({ ...(JSON.parse(stdout) as object), generated_at: undefined })

  let dir: string
  let gbpJson: string
  let noCurrencyJson: string
  let bareJson: string
  let invalidJson: string
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mdsc-file-currency-'))
    gbpJson = join(dir, 'gbp.json')
    noCurrencyJson = join(dir, 'no-currency.json')
    bareJson = join(dir, 'bare.json')
    invalidJson = join(dir, 'invalid-currency.json')
    await writeFile(gbpJson, JSON.stringify({ symbol: 'DEMO', source: 'test', currency: 'GBP', bars }), 'utf8')
    await writeFile(noCurrencyJson, JSON.stringify({ symbol: 'DEMO', source: 'test', bars }), 'utf8')
    await writeFile(bareJson, JSON.stringify(bars), 'utf8')
    await writeFile(invalidJson, JSON.stringify({ symbol: 'DEMO', source: 'test', currency: 'gbp', bars }), 'utf8')
  })
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('check: one line when the file\'s currency differs from --currency; report, score and exit code unchanged', async () => {
    const differs = await runCli(['check', '--file', gbpJson, '--currency', 'USD', '--format', 'json'])
    expect(noteLines(differs.stderr)).toEqual([expected(gbpJson, 'GBP', 'USD')])
    const plain = await runCli(['check', '--file', gbpJson, '--format', 'json'])
    expect(noteLines(plain.stderr)).toEqual([])
    expect(differs.code).toBe(plain.code)
    expect(withoutTime(differs.stdout)).toEqual(withoutTime(plain.stdout))
  }, CLI_TIMEOUT_MS)

  it('check: no line when the codes are equal, the file has no valid currency, or a CSV is labelled', async () => {
    for (const [file, flag] of [
      [gbpJson, 'GBP'],
      [noCurrencyJson, 'USD'],
      [bareJson, 'USD'],
      [invalidJson, 'USD'],
      [AV_CSV, 'USD'],
    ] as const) {
      const result = await runCli(['check', '--file', file, '--symbol', 'DEMO', '--currency', flag, '--format', 'json'])
      expect(noteLines(result.stderr)).toEqual([])
    }
  }, CLI_TIMEOUT_MS * 2)

  it('compare: one line for the side whose file wins, first or second', async () => {
    const first = await runCli(['compare', '--files', `${gbpJson},${AV_CSV}`, '--currency', 'USD', '--format', 'json'])
    expect(noteLines(first.stderr)).toEqual([expected(gbpJson, 'GBP', 'USD')])
    const second = await runCli(['compare', '--files', `${AV_CSV},${gbpJson}`, '--currency', 'USD', '--format', 'json'])
    expect(noteLines(second.stderr)).toEqual([expected(gbpJson, 'GBP', 'USD')])
    const both = await runCli(['compare', '--files', `${gbpJson},${gbpJson}`, '--currency', 'USD,EUR', '--format', 'json'])
    expect(noteLines(both.stderr)).toEqual([expected(gbpJson, 'GBP', 'USD'), expected(gbpJson, 'GBP', 'EUR')])

    // Same report, score and exit code as without the flag.
    const plain = await runCli(['compare', '--files', `${AV_CSV},${gbpJson}`, '--currency', 'USD,GBP', '--format', 'json'])
    expect(noteLines(plain.stderr)).toEqual([])
    expect(second.code).toBe(plain.code)
    expect(withoutTime(second.stdout)).toEqual(withoutTime(plain.stdout))
  }, CLI_TIMEOUT_MS * 2)

  it('compare: no line when the codes are equal, a file has no valid currency, or the flag is not given', async () => {
    for (const args of [
      ['--files', `${gbpJson},${noCurrencyJson}`, '--currency', 'GBP'],
      ['--files', `${bareJson},${invalidJson}`, '--currency', 'USD'],
      ['--files', `${noCurrencyJson},${gbpJson}`, '--currency', 'USD,GBP'],
      ['--files', `${gbpJson},${gbpJson}`],
    ]) {
      const result = await runCli(['compare', ...args, '--format', 'json'])
      expect(noteLines(result.stderr)).toEqual([])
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
