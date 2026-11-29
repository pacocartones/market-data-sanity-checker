import { execFile } from 'node:child_process'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

/**
 * Shared by every test file that runs the compiled CLI (`node dist/cli.js`) as a subprocess.
 * `ensureFreshBuild()` runs `pnpm build` when dist/cli.js is missing or older than any file
 * under src/, so a stale local dist/ cannot make those tests check old code. When dist/ is
 * fresh (CI builds once, a developer who just ran `pnpm build`) it only reads mtimes.
 *
 * Test files run in parallel workers, so the build is serialized with a lock directory: the
 * first worker that finds dist/ stale builds it, the others wait and then see it fresh.
 */

const execFileAsync = promisify(execFile)

export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url))
export const CLI = join(REPO_ROOT, 'dist', 'cli.js')

const SRC = join(REPO_ROOT, 'src')
const LOCK = join(REPO_ROOT, 'node_modules', '.cache', 'mdsc-cli-build.lock')
const BUILD_TIMEOUT_MS = 120_000
/** A lock older than this is left over from a killed run and is taken over. */
const STALE_LOCK_MS = BUILD_TIMEOUT_MS + 30_000
const LOCK_POLL_MS = 200

/** The newest modification time (ms) of any file under `dir`, recursively. */
async function newestMtime(dir: string): Promise<number> {
  let newest = 0
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) newest = Math.max(newest, await newestMtime(path))
    else if (entry.isFile()) newest = Math.max(newest, (await stat(path)).mtimeMs)
  }
  return newest
}

/** True when dist/cli.js exists and no file under src/ is newer than it. */
export async function isBuildFresh(): Promise<boolean> {
  let built: number
  try {
    built = (await stat(CLI)).mtimeMs
  } catch {
    return false
  }
  return (await newestMtime(SRC)) <= built
}

async function acquireLock(): Promise<void> {
  await mkdir(join(LOCK, '..'), { recursive: true })
  for (;;) {
    try {
      await mkdir(LOCK)
      return
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'EEXIST') throw error
    }
    try {
      if (Date.now() - (await stat(LOCK)).mtimeMs > STALE_LOCK_MS) await rm(LOCK, { recursive: true, force: true })
    } catch {
      // Released between mkdir and stat: try again.
    }
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS))
  }
}

/** Builds dist/ unless it is already fresh. Call it from a beforeAll with a ~180 s timeout. */
export async function ensureFreshBuild(): Promise<void> {
  if (await isBuildFresh()) return
  await acquireLock()
  try {
    // Another worker may have built it while this one waited.
    if (await isBuildFresh()) return
    await execFileAsync('pnpm build', { cwd: REPO_ROOT, timeout: BUILD_TIMEOUT_MS, shell: true })
  } finally {
    await rm(LOCK, { recursive: true, force: true })
  }
}
