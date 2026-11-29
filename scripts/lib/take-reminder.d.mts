export const REMINDER_DAYS: number
export const MAX_COMMENTS: number
export const SKIP_LABELS: string[]
export function marker(eventId: number): string
export function reminderText(login: string, eventId: number): string
export function parseMaintainers(markdown: string): Set<string>
export function parseMode(value: string | undefined): 'on' | 'shadow' | 'off'
export interface ReminderIssue {
  number: number
  title?: string
  labels?: Array<string | { name: string }>
  assignees?: Array<{ login: string }>
  pull_request?: unknown
}
export type Evaluation = { remind: true; eventId: number; assignedAt: string } | { remind: false; reason: string }
export function evaluate(input: { issue: ReminderIssue; login: string; timeline: unknown[]; now: number; maintainers: Set<string> }): Evaluation
export interface Due { number: number; title?: string; login: string; eventId: number; assignedAt: string }
export interface ReminderResult { mode: 'on' | 'shadow' | 'off'; due: Due[]; posted: Due[] }
export interface ReminderGitHub {
  listAssignedOpenIssues(): Promise<ReminderIssue[]>
  timeline(number: number): Promise<unknown[]>
  comment(number: number, body: string): Promise<unknown>
}
export function runReminder(input: { mode: string; now: number; maintainers: Set<string> }, gh: ReminderGitHub): Promise<ReminderResult>
export function summary(result: ReminderResult): string
