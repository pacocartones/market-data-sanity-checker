// Runner for .github/workflows/issue-assign.yml: reads the event from the environment and the event file
// and wires the GitHub calls into the pure handler in scripts/lib/issue-assign.mjs. No dependency is installed.
import process from 'node:process'
import console from 'node:console'
import { readFileSync } from 'node:fs'
import { commentBodyFromEvent, handleComment, latestAssignedEvent } from './lib/issue-assign.mjs'
import { githubRest } from './lib/github-rest.mjs'

const { GH_TOKEN, REPO, ISSUE, AUTHOR, GITHUB_EVENT_PATH } = process.env
const issue = Number(ISSUE)
if (!Number.isInteger(issue) || issue < 1 || !/^[A-Za-z0-9-]+$/.test(AUTHOR ?? '')) {
  throw new Error('issue-assign: invalid event data')
}
let eventText
try {
  eventText = readFileSync(GITHUB_EVENT_PATH ?? '', 'utf8')
} catch {
  eventText = undefined
}
const body = commentBodyFromEvent(eventText)
const api = githubRest({ token: GH_TOKEN, repository: REPO })
const repo = `/repos/${REPO}`
const login = encodeURIComponent(AUTHOR)

const gh = {
  getIssue: (number) => api.request('GET', `${repo}/issues/${number}`),
  listOpenAssigned: () => api.paginate(`${repo}/issues?state=open&assignee=${login}&per_page=100`),
  assignedEvent: async (number, who) => latestAssignedEvent(await api.paginate(`${repo}/issues/${number}/events?per_page=100`), who),
  addAssignee: (number, who) => api.request('POST', `${repo}/issues/${number}/assignees`, { assignees: [who] }),
  removeAssignee: (number, who) => api.request('DELETE', `${repo}/issues/${number}/assignees`, { assignees: [who] }),
  comment: (number, body) => api.request('POST', `${repo}/issues/${number}/comments`, { body }),
}

console.log(await handleComment({ issue, author: AUTHOR, body }, gh))
