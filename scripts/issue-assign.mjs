// Runner for .github/workflows/issue-assign.yml: reads the event from the environment and wires the
// GitHub calls into the pure handler in scripts/lib/issue-assign.mjs. No dependency is installed.
import process from 'node:process'
import console from 'node:console'
import { handleComment, latestAssignedEvent } from './lib/issue-assign.mjs'
import { githubRest } from './lib/github-rest.mjs'

const { GH_TOKEN, REPO, ISSUE, AUTHOR, BODY } = process.env
const issue = Number(ISSUE)
if (!Number.isInteger(issue) || issue < 1 || !/^[A-Za-z0-9-]+$/.test(AUTHOR ?? '')) {
  throw new Error('issue-assign: invalid event data')
}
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

console.log(await handleComment({ issue, author: AUTHOR, body: BODY ?? '' }, gh))
