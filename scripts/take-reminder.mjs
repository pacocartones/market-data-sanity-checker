// Runner for .github/workflows/take-reminder.yml: wires the GitHub calls into the pure module in
// scripts/lib/take-reminder.mjs and writes the job summary. No dependency is installed.
import process from 'node:process'
import console from 'node:console'
import { URL } from 'node:url'
import { appendFile, readFile } from 'node:fs/promises'
import { parseMaintainers, parseMode, runReminder, summary } from './lib/take-reminder.mjs'
import { githubRest } from './lib/github-rest.mjs'

const mode = parseMode(process.env.TAKE_REMINDER_MODE)
let result = { mode: 'off', due: [], posted: [] }
if (mode !== 'off') {
  const { GH_TOKEN, REPO } = process.env
  const api = githubRest({ token: GH_TOKEN, repository: REPO })
  const repo = `/repos/${REPO}`
  const maintainers = parseMaintainers(await readFile(new URL('../MAINTAINERS.md', import.meta.url), 'utf8'))
  result = await runReminder({ mode, now: Date.now(), maintainers }, {
    listAssignedOpenIssues: () => api.paginate(`${repo}/issues?state=open&assignee=*&per_page=100`),
    timeline: (number) => api.paginate(`${repo}/issues/${number}/timeline?per_page=100`),
    comment: (number, body) => api.request('POST', `${repo}/issues/${number}/comments`, { body }),
  })
}
const text = summary(result)
console.log(text)
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, text)
