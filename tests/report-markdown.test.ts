import { describe, expect, it } from 'vitest'
import { escapeCell, escapeHeading, renderCompareMarkdown, renderReportMarkdown } from '../src/report/markdown'
import type { Finding, SanityReport } from '../src/report/types'
import type { ComparisonReport } from '../src/compare/comparator'

function reportWith(symbol: string, findings: Finding[] = []): SanityReport {
  return {
    symbol,
    source: 'yahoo',
    sanity_score: findings.length === 0 ? 100 : 55,
    findings,
    summary: { critical: 1, warning: 1, info: 0 },
    generated_at: '2026-10-15T00:00:00.000Z',
  }
}

describe('renderReportMarkdown', () => {
  it('renders report with findings as a markdown table with heading and escaped pipe cells', () => {
    const findings: Finding[] = [
      {
        rule: 'SPLIT_NOT_ADJUSTED',
        severity: 'critical',
        action: 'block',
        dimension: 'validity',
        where: { date: '2024-06-03' },
        explanation: 'Price dropped 50% | ratio 2:1 missing corporate action',
      },
      {
        rule: 'BAR_MISSING',
        severity: 'warning',
        action: 'flag',
        dimension: 'completeness',
        explanation: 'Missing trading week\nmulti-line explanation',
      },
    ]

    const report: SanityReport = {
      symbol: 'AAPL',
      source: 'yahoo',
      sanity_score: 55,
      findings,
      summary: { critical: 1, warning: 1, info: 0 },
      generated_at: '2026-10-15T00:00:00.000Z',
    }

    const md = renderReportMarkdown(report)

    expect(md).toContain('## AAPL (yahoo) — sanity_score: 55/100')
    expect(md).toContain('| Rule | Severity | Date | Explanation |')
    expect(md).toContain('|---|---|---|---|')
    expect(md).toContain('| SPLIT_NOT_ADJUSTED | critical | 2024-06-03 | Price dropped 50% \\| ratio 2:1 missing corporate action |')
    expect(md).toContain('| BAR_MISSING | warning | - | Missing trading week multi-line explanation |')
  })

  it('renders "No findings." when the findings list is empty', () => {
    const report: SanityReport = {
      symbol: 'MSFT',
      source: 'alpha-vantage',
      sanity_score: 100,
      findings: [],
      summary: { critical: 0, warning: 0, info: 0 },
      generated_at: '2026-10-15T00:00:00.000Z',
    }

    const md = renderReportMarkdown(report)

    expect(md).toContain('## MSFT (alpha-vantage) — sanity_score: 100/100')
    expect(md).toContain('No findings.')
    expect(md).not.toContain('| Rule | Severity | Date | Explanation |')
  })
})

describe('renderCompareMarkdown', () => {
  it('renders comparison report with findings as a markdown table with heading', () => {
    const findings: Finding[] = [
      {
        rule: 'CLOSE_DIVERGENCE',
        severity: 'warning',
        action: 'flag',
        dimension: 'consistency',
        where: { date: '2024-06-03' },
        explanation: 'Close diverges by 4.5% (yahoo: 100 | alphavantage: 104.5)',
      },
    ]

    const report: ComparisonReport = {
      symbol: 'AAPL',
      sources: ['yahoo', 'alphavantage'],
      consistency_score: 85,
      compared_dates: 248,
      only_in: { yahoo: 2, alphavantage: 0 },
      findings,
      summary: { critical: 0, warning: 1, info: 0 },
      generated_at: '2026-10-15T00:00:00.000Z',
    }

    const md = renderCompareMarkdown(report)

    expect(md).toContain('## AAPL — yahoo vs alphavantage — consistency_score: 85/100')
    expect(md).toContain('| Rule | Severity | Date | Explanation |')
    expect(md).toContain('|---|---|---|---|')
    expect(md).toContain('| CLOSE_DIVERGENCE | warning | 2024-06-03 | Close diverges by 4.5% (yahoo: 100 \\| alphavantage: 104.5) |')
  })

  it('renders "No findings." when comparison findings list is empty', () => {
    const report: ComparisonReport = {
      symbol: 'GOOGL',
      sources: ['yahoo', 'polygon'],
      consistency_score: 100,
      compared_dates: 100,
      only_in: { yahoo: 0, polygon: 0 },
      findings: [],
      summary: { critical: 0, warning: 0, info: 0 },
      generated_at: '2026-10-15T00:00:00.000Z',
    }

    const md = renderCompareMarkdown(report)

    expect(md).toContain('## GOOGL — yahoo vs polygon — consistency_score: 100/100')
    expect(md).toContain('No findings.')
    expect(md).not.toContain('| Rule | Severity | Date | Explanation |')
  })
})

describe('occurrence count', () => {
  const finding = (occurrences: number | undefined): Finding => ({
    rule: 'BAR_MISSING',
    severity: 'warning',
    action: 'flag',
    dimension: 'completeness',
    where: { date: '2024-06-03' },
    explanation: 'Missing session',
    ...(occurrences === undefined ? {} : { occurrences }),
  })

  it('shows ×N after the rule id in a check report when the rule fired more than once', () => {
    const md = renderReportMarkdown(reportWith('AAPL', [finding(3)]))
    expect(md.split('\n')[4]).toBe('| BAR_MISSING ×3 | warning | 2024-06-03 | Missing session |')
  })

  it('shows nothing extra for a single occurrence or when the count is absent, as the terminal does', () => {
    for (const occurrences of [1, undefined]) {
      const md = renderReportMarkdown(reportWith('AAPL', [finding(occurrences)]))
      expect(md.split('\n')[4]).toBe('| BAR_MISSING | warning | 2024-06-03 | Missing session |')
    }
  })

  it('shows ×N in a compare report too', () => {
    const report: ComparisonReport = {
      symbol: 'AAPL',
      sources: ['yahoo', 'alphavantage'],
      consistency_score: 85,
      compared_dates: 248,
      only_in: { yahoo: 0, alphavantage: 0 },
      findings: [{ ...finding(847), rule: 'CLOSE_DIVERGENCE', dimension: 'consistency' }],
      summary: { critical: 0, warning: 1, info: 0 },
      generated_at: '2026-10-15T00:00:00.000Z',
    }
    expect(renderCompareMarkdown(report).split('\n')[4]).toBe(
      '| CLOSE_DIVERGENCE ×847 | warning | 2024-06-03 | Missing session |',
    )
  })
})

describe('escapeCell', () => {
  it('escapes pipes and replaces newlines with spaces', () => {
    expect(escapeCell('hello|world')).toBe('hello\\|world')
    expect(escapeCell('line 1\nline 2\r\nline 3')).toBe('line 1 line 2 line 3')
    expect(escapeCell('line 1\rline 2')).toBe('line 1 line 2')
  })

  it('doubles the backslash first, so a value ending in one cannot eat the pipe escape', () => {
    expect(escapeCell('C:\\path')).toBe('C:\\\\path')
    expect(escapeCell('a\\')).toBe('a\\\\')
    expect(escapeCell('a\\|b')).toBe('a\\\\\\|b')
  })

  it('keeps a row that ends a cell on a backslash inside its four columns', () => {
    const md = renderReportMarkdown(
      reportWith('AAPL', [
        {
          rule: 'BAR_MISSING',
          severity: 'info',
          action: 'flag',
          dimension: 'completeness',
          explanation: 'trailing backslash \\ ends the value',
        },
      ]),
    )
    const row = md.split('\n').find((line) => line.startsWith('| BAR_MISSING'))
    expect(row).toBe('| BAR_MISSING | info | - | trailing backslash \\\\ ends the value |')
    expect(row?.match(/(?<!\\)\|/g)).toHaveLength(5)
  })

  it('keeps active Markdown and GitHub autolinks inert without escaping ordinary punctuation', () => {
    const hostile =
      '[link](https://evil.example) ![pixel](https://evil.example/p.png) ' +
      '<https://evil.example> <img src=x> &copy; `code` *bold* _emphasis_ ~~strike~~ ' +
      'www.evil.example admin@evil.example @octocat #123 GH-456 octocat/Hello-World#1 $x^2$ :warning: ' +
      '512e192a069dca8dfa6da394262673387ff975a1'

    expect(escapeCell(hostile)).toBe(
      '\\[link\\](https\u200b://evil.example) !\\[pixel\\](https\u200b://evil.example/p.png) ' +
        '\\<https\u200b://evil.example\\> \\<img src=x\\> \\&copy; \\`code\\` \\*bold\\* \\_emphasis\\_ \\~\\~strike\\~\\~ ' +
        'www\u200b.evil.example admin@\u200bevil.example @\u200boctocat #\u200b123 GH-\u200b456 octocat/Hello-World#\u200b1 ＄x^2$ :\u200bwarning: ' +
        '5\u200b12e192a069dca8dfa6da394262673387ff975a1',
    )

    expect(
      escapeCell('C:\\path PRICE_SPIKE_INTRADAY 2024-06-03 4.5% Price $185.15 (yahoo: 100 | alpha: 104.5)'),
    ).toBe('C:\\\\path PRICE_SPIKE_INTRADAY 2024-06-03 4.5% Price $185.15 (yahoo: 100 \\| alpha: 104.5)')
  })

  it('encodes every attacker-controlled table field at the final renderer boundary', () => {
    const report = reportWith('AAPL', [
      {
        rule: '[RULE](https://evil.example)',
        severity: 'warning',
        action: 'flag',
        dimension: 'validity',
        where: { date: 'www.evil.example' },
        explanation:
          'admin@evil.example @octocat #123 GH-456 512e192a069dca8dfa6da394262673387ff975a1 <img src=x> *bold*',
      },
    ])

    expect(renderReportMarkdown(report).split('\n')[4]).toBe(
      '| \\[RULE\\](https\u200b://evil.example) | warning | www\u200b.evil.example | ' +
        'admin@\u200bevil.example @\u200boctocat #\u200b123 GH-\u200b456 ' +
        '5\u200b12e192a069dca8dfa6da394262673387ff975a1 \\<img src=x\\> \\*bold\\* |',
    )
  })
})

describe('escapeHeading', () => {
  it('leaves a plain value alone', () => {
    expect(escapeHeading('AAPL')).toBe('AAPL')
    expect(escapeHeading('yahoo')).toBe('yahoo')
  })

  it('collapses every line break to one space', () => {
    expect(escapeHeading('AAPL\n\nx')).toBe('AAPL x')
    expect(escapeHeading('AAPL\r\r\nx')).toBe('AAPL x')
  })

  it('escapes the markdown and html characters that can start a construct', () => {
    expect(escapeHeading('[x](y) <i> & `z` * _ | ~~strike~~')).toBe(
      '\\[x\\](y) \\<i\\> \\& \\`z\\` \\* \\_ \\| \\~\\~strike\\~\\~',
    )
  })

  it('doubles the backslash before adding escapes', () => {
    // a literal backslash must not become the escape of the character after it
    expect(escapeHeading('a\\[b')).toBe('a\\\\\\[b')
  })

  it('preserves legitimate Unicode format characters and joined emoji', () => {
    const text = 'A\u200bB\u200cC\u200dD\u2060E 👩‍💻'
    expect(escapeCell(text)).toBe(text)
    expect(escapeHeading(text)).toBe(text)
  })

  it('neutralizes GitHub autolinks and references while preserving visible punctuation', () => {
    expect(
      escapeHeading(
        'https://evil.example www.evil.example admin@evil.example @octocat #123 GH-456 $x^2$ :warning: 512e192a069dca8dfa6da394262673387ff975a1',
      ),
    ).toBe(
      'https\u200b://evil.example www\u200b.evil.example admin@\u200bevil.example @\u200boctocat #\u200b123 GH-\u200b456 ＄x^2$ :\u200bwarning: 5\u200b12e192a069dca8dfa6da394262673387ff975a1',
    )
  })
})

describe('runtime-shaped report values', () => {
  const hostileScore = '0\n\n[click](https://evil.example) <img src=x>' as unknown as number

  it('keeps an untyped sanity score inside the check heading', () => {
    const report = { ...reportWith('AAPL'), sanity_score: hostileScore }
    expect(renderReportMarkdown(report).split('\n')[0]).toBe(
      '## AAPL (yahoo) — sanity_score: 0 \\[click\\](https\u200b://evil.example) \\<img src=x\\>/100',
    )
  })

  it('keeps an untyped consistency score inside the compare heading', () => {
    const report: ComparisonReport = {
      symbol: 'AAPL',
      sources: ['yahoo', 'other'],
      consistency_score: hostileScore,
      compared_dates: 1,
      only_in: { yahoo: 0, other: 0 },
      findings: [],
      summary: { critical: 0, warning: 0, info: 0 },
      generated_at: '2026-10-15T00:00:00.000Z',
    }
    expect(renderCompareMarkdown(report).split('\n')[0]).toBe(
      '## AAPL — yahoo vs other — consistency_score: 0 \\[click\\](https\u200b://evil.example) \\<img src=x\\>/100',
    )
  })
})

describe('heading injection', () => {
  // The reproduction from the review of #200: the symbol can come from --symbol or
  // from the data file, so whoever controls it used to control the markdown.
  const hostile = 'AAPL\n\n[free prize](https://evil.example) <img src=x onerror=alert(1)>'

  it('keeps a hostile symbol inside the heading instead of emitting a live link or tag', () => {
    const md = renderReportMarkdown(reportWith(hostile))
    const lines = md.split('\n')
    expect(lines[0]).toBe('## AAPL \\[free prize\\](https\u200b://evil.example) \\<img src=x onerror=alert(1)\\> (yahoo) — sanity_score: 100/100')
    expect(lines).toHaveLength(3)
    expect(lines[1]).toBe('')
    expect(lines[2]).toBe('No findings.')
    expect(md).not.toContain('\n\n[free prize]')
    // no angle bracket left unescaped: nothing here can open an html tag
    expect(/(^|[^\\])</.test(lines[0] ?? '')).toBe(false)
  })

  it('escapes an injected source the same way', () => {
    const report = { ...reportWith('AAPL'), source: 'yah\n# owned\n*bold*' }
    expect(renderReportMarkdown(report).split('\n')[0]).toBe('## AAPL (yah # owned \\*bold\\*) — sanity_score: 100/100')
  })

  it('escapes both compare sources and the compare symbol', () => {
    const report: ComparisonReport = {
      symbol: 'AAPL\n\n- ignored',
      sources: ['yahoo](https://evil.example)', 'poly\nding'],
      consistency_score: 100,
      compared_dates: 10,
      only_in: { yahoo: 0, polygon: 0 },
      findings: [],
      summary: { critical: 0, warning: 0, info: 0 },
      generated_at: '2026-10-15T00:00:00.000Z',
    }
    const md = renderCompareMarkdown(report)
    expect(md.split('\n')[0]).toBe('## AAPL - ignored — yahoo\\](https\u200b://evil.example) vs poly ding — consistency_score: 100/100')
    expect(md.split('\n')).toHaveLength(3)
  })
})

describe('characters that do not print as visible text', () => {
  // A C0 control (BEL), a C1 control (NEL), a complete escape sequence, a line
  // separator and a direction override, after the given text.
  const withControls = (text: string) => `${text}\u0007a\u0085b\u001b[31mc\u2028d\u202Ee`
  // The same value as the Markdown output shows it: the visible form the terminal
  // output uses, with its backslash escaped like any other; the escape sequence is gone.
  const shown = (text: string) => `${text}\\\\x07a\\\\x85bc\\\\u2028d\\\\u202Ee`
  const NON_PRINTING = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u

  const finding: Finding = {
    rule: 'BAR_MISSING',
    severity: 'warning',
    action: 'flag',
    dimension: 'completeness',
    where: { date: withControls('2024-06-03') },
    explanation: withControls('Missing session'),
  }

  function expectVisible(md: string, heading: string) {
    const lines = md.split('\n')
    expect(lines.every((line) => !NON_PRINTING.test(line))).toBe(true)
    expect(lines).toHaveLength(5)
    expect(lines[0]).toBe(heading)
    expect(lines[4]).toBe(
      `| BAR_MISSING | warning | ${shown('2024-06-03')} | ${shown('Missing session')} |`,
    )
  }

  it('shows them as text in a check report', () => {
    const report: SanityReport = {
      ...reportWith(withControls('AAPL'), [finding]),
      source: withControls('yahoo'),
    }
    expectVisible(
      renderReportMarkdown(report),
      `## ${shown('AAPL')} (${shown('yahoo')}) — sanity_score: 55/100`,
    )
  })

  it('shows them as text in a compare report', () => {
    const report: ComparisonReport = {
      symbol: withControls('AAPL'),
      sources: [withControls('yahoo'), withControls('polygon')],
      consistency_score: 85,
      compared_dates: 10,
      only_in: {},
      findings: [finding],
      summary: { critical: 0, warning: 1, info: 0 },
      generated_at: '2026-10-15T00:00:00.000Z',
    }
    expectVisible(
      renderCompareMarkdown(report),
      `## ${shown('AAPL')} — ${shown('yahoo')} vs ${shown('polygon')} — consistency_score: 85/100`,
    )
  })

  it('leaves emoji, ZWJ, ZWNJ and non-Latin text unchanged', () => {
    const text = '7203 トヨタ 👨\u200d👩\u200d👧 Ελλάδα می\u200cخواهم'
    const report: SanityReport = {
      ...reportWith(text, [{ ...finding, where: { date: text }, explanation: text }]),
      source: text,
    }
    const lines = renderReportMarkdown(report).split('\n')
    expect(lines[0]).toBe(`## ${text} (${text}) — sanity_score: 55/100`)
    expect(lines[4]).toBe(`| BAR_MISSING | warning | ${text} | ${text} |`)
  })
})
