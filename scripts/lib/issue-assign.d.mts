export const MAX_OPEN: number
export const EVENT_RETRIES: number
export const EVENT_RETRY_MS: number
export const messages: {
  alreadyAssigned(author: string, assignee: string): string
  limit(author: string, open: number): string
  assigned(author: string): string
  released(author: string): string
  notYours(author: string): string
  alreadyYours(author: string): string
}
export function parseCommand(body: unknown): '/take' | '/release' | null
export function commentBodyFromEvent(eventText: string | undefined): string
export interface DatedIssue { number: number; assignedAt: string; eventId: number }
export function keptIssues(issues: DatedIssue[], max?: number): number[]
export interface AssignedEvent { id: number; event: string; created_at: string; assignee?: { login: string } }
export function latestAssignedEvent(events: unknown[] | null | undefined, login: string): AssignedEvent | null
export function sameLogin(a: unknown, b: unknown): boolean
export interface IssueAssignGitHub {
  getIssue(number: number): Promise<{ number: number; state: string; pull_request?: unknown; assignees?: Array<{ login: string }> }>
  listOpenAssigned(login: string): Promise<Array<{ number: number; pull_request?: unknown }>>
  assignedEvent(number: number, login: string): Promise<{ id: number; created_at: string } | null>
  addAssignee(number: number, login: string): Promise<unknown>
  removeAssignee(number: number, login: string): Promise<unknown>
  comment(number: number, body: string): Promise<unknown>
}
export function handleComment(input: { issue: number; author: string; body: string }, gh: IssueAssignGitHub, options?: { pause?: (ms: number) => Promise<unknown> }): Promise<string>
