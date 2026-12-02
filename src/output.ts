import { homedir } from 'node:os'
import type { ApplyResult, Plan, SessionEntry } from './types.ts'

// biome-ignore lint/suspicious/noControlCharactersInRegex: intentionally strip terminal control characters from provider metadata.
export const safeText = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
const shortPath = (path: string) =>
  safeText(
    path.startsWith(`${homedir()}/`)
      ? `~${path.slice(homedir().length)}`
      : path === homedir()
        ? '~'
        : path,
  )
export function formatSize(bytes: number): string {
  return bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(2)} GiB`
    : `${(bytes / 1024 ** 2).toFixed(1)} MiB`
}
const labels: Record<SessionEntry['classification'], string> = {
  new: 'Possible new imports',
  refresh: 'Possible refreshes',
  unchanged: 'Unchanged',
  protected: 'Protected from history replacement',
  limited: 'Outside importer limits',
  relocated: 'Relocated sessions',
  outside: 'Outside scanned project roots',
}
export function printPlan(plan: Plan, details: boolean, color: boolean) {
  const heading = (s: string) => (color ? `\x1b[1;36m${s}\x1b[0m` : s)
  console.log(`\n${heading('SYNC PREVIEW')}  ·  No session changes yet`)
  console.log(`  Projects to scan    ${plan.targets.length}`)
  console.log(`  Codex inventory     ${plan.sessions.length} named sessions with files`)
  console.log(`  Linked imports      ${plan.linkedCount}`)
  console.log(`  Stale candidates    ${plan.stale.length}`)
  console.log(`  Protected imports   ${plan.protectedImports.length}`)
  console.log(`  Mixed projects      ${plan.mixedProjects.length} (excluded)`)
  if (plan.scanTruncated) console.log('  Warning: T3 scan is incomplete; cleanup is disabled.')
  for (const path of plan.unmatchedProjects) console.log(`  Unknown T3 project: ${shortPath(path)}`)
  console.log(
    '\nEstimates only: T3 decides import eligibility. No original Codex sessions are changed.',
  )
  for (const key of Object.keys(labels) as SessionEntry['classification'][]) {
    const entries = plan.sessions.filter((s) => s.classification === key)
    console.log(`\n${heading(labels[key])}: ${entries.length}`)
    if (details || key === 'new' || key === 'refresh' || key === 'protected' || key === 'relocated')
      for (const s of entries)
        console.log(
          `  ${safeText(s.title)} · ${shortPath(s.cwd)} · ${formatSize(s.size)}${s.reason ? ` · ${safeText(s.reason.replace(homedir(), '~'))}` : ''}`,
        )
  }
  if (plan.stale.length) {
    console.log(`\n${heading('Stale T3 imports to remove')}`)
    for (const s of plan.stale) console.log(`  ${safeText(s.title)} (${s.nativeId})`)
  }
  for (const s of plan.protectedImports)
    console.log(`  Retained: ${safeText(s.thread.title)} — ${s.reason}`)
  if (!details) console.log('\nUse --details to list unchanged and skipped sessions.')
}
export function printResult(result: ApplyResult, color: boolean) {
  const heading = (s: string) => (color ? `\x1b[1;32m${s}\x1b[0m` : s)
  console.log(
    `\n${heading('OBSERVED T3 CHANGES')}  ·  ${result.before} → ${result.after} linked imports in scope`,
  )
  for (const [key, label] of [
    ['new', 'New imports'],
    ['updated', 'Updated histories'],
    ['metadata', 'Refreshed source metadata'],
    ['removed', 'Removed imports'],
  ] as const) {
    const entries = result.changes[key]
    console.log(`  ${label}: ${entries.length}`)
    for (const name of entries) console.log(`    ${safeText(name)}`)
  }
  console.log(`  Skipped by T3: ${result.skipped}`)
  for (const msg of result.retained) console.log(`  Retained: ${safeText(msg)}`)
  for (const msg of result.errors) console.error(`  Error: ${safeText(msg)}`)
  console.log(
    result.errors.length
      ? `\nFinished with ${result.errors.length} error(s). Run status before retrying.`
      : '\nSync complete. Codex history is unchanged.',
  )
}
