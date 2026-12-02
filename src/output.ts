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

function styles(color: boolean) {
  const paint = (code: string, text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text)
  return {
    heading: (s: string) => paint('1;36', s),
    good: (s: string) => paint('1;32', s),
    warning: (s: string) => paint('1;33', s),
    dim: (s: string) => paint('2', s),
    bold: (s: string) => paint('1', s),
  }
}

export function renderPlan(plan: Plan, details = false, color = false): string {
  const s = styles(color),
    lines: string[] = []
  const entries = (key: SessionEntry['classification']) =>
    plan.sessions.filter((row) => row.classification === key)
  const count = (key: SessionEntry['classification']) => entries(key).length
  const pending = count('new') + count('refresh') + plan.stale.length
  const mode =
    plan.mode === 'import'
      ? 'Import & refresh only'
      : plan.mode === 'prune'
        ? 'Stale cleanup only'
        : 'Full sync'
  const section = (title: string) => lines.push('', s.heading(`── ${title} ──`))
  const row = (label: string, n: number, hint?: string, tone: 'good' | 'warning' | 'dim' = 'dim') =>
    lines.push(
      `  ${(n === 0 ? s.dim : s[tone])(String(n).padStart(3))}  ${label.padEnd(26)}${hint ? s.dim(hint) : ''}`,
    )
  const describe = (entry: SessionEntry) => {
    lines.push(`       ${safeText(entry.title)}`)
    lines.push(
      `       ${s.dim(`${shortPath(entry.cwd)} · ${formatSize(entry.size)}${entry.reason ? ` · ${safeText(entry.reason.replace(homedir(), '~'))}` : ''}`)}`,
    )
  }
  lines.push('', `${s.heading('◆ SYNC PREVIEW')}  ${s.dim('·')}  ${s.dim(mode)}`)
  lines.push(
    pending
      ? s.bold(`  ${pending} potential change${pending === 1 ? '' : 's'} to review`)
      : s.good('  ✓ No eligible changes found'),
  )
  lines.push(
    plan.mode === 'prune'
      ? `  ${plan.linkedCount} linked T3 imports checked`
      : `  ${plan.sessions.length} named Codex sessions · ${plan.linkedCount} linked to T3 · ${plan.targets.length} projects in scope`,
  )
  section('Would change')
  if (plan.mode !== 'prune') {
    row('New imports', count('new'), 'Create missing T3 entries', 'good')
    for (const entry of entries('new')) describe(entry)
    row('History refreshes', count('refresh'), 'Update eligible imports', 'good')
    for (const entry of entries('refresh')) describe(entry)
  }
  if (plan.mode !== 'import') {
    row('Stale T3 imports', plan.stale.length, 'Remove only missing, unused imports', 'warning')
    for (const item of plan.stale)
      lines.push(`       ${safeText(item.title)} ${s.dim(`(${item.nativeId})`)}`)
  } else lines.push(s.dim('       Cleanup is disabled in import-only mode.'))
  if (plan.mode !== 'prune') {
    section('Keep as-is')
    row('Unchanged', count('unchanged'), 'Already up to date', 'good')
    row('Protected histories', count('protected'), 'T3 has its own runs', 'warning')
    if (details)
      for (const entry of [...entries('unchanged'), ...entries('protected')]) describe(entry)
    section('Skipped by scope or limits')
    row('Importer age / size', count('limited'), '30 days / 4 GiB', 'warning')
    row('Relocated sessions', count('relocated'), 'Original cwd differs', 'warning')
    row('No project / home', count('unassigned'), 'Home import unsupported by T3', 'warning')
    row('Outside scanned projects', count('outside'), 'No matching project in scope', 'warning')
    if (details)
      for (const entry of [
        ...entries('limited'),
        ...entries('relocated'),
        ...entries('unassigned'),
        ...entries('outside'),
      ])
        describe(entry)
  }
  if (plan.protectedImports.length) {
    section('Protected stale / unknown imports')
    row('Retained', plan.protectedImports.length, 'Not safe to remove', 'warning')
    if (details)
      for (const item of plan.protectedImports)
        lines.push(`       ${safeText(item.thread.title)} · ${safeText(item.reason)}`)
  }
  if (plan.mixedProjects.length || plan.scanTruncated || plan.unmatchedProjects.length) {
    section('Warnings')
    if (plan.mixedProjects.length)
      lines.push(`  ! ${plan.mixedProjects.length} mixed-provider project(s) excluded.`)
    if (plan.scanTruncated) lines.push(s.warning('  ! T3 scan is incomplete; cleanup is disabled.'))
    for (const path of plan.unmatchedProjects)
      lines.push(`  ! Unknown T3 project: ${shortPath(path)}`)
  }
  lines.push('', s.dim('Estimate only · T3 validates eligibility · Codex sessions stay untouched.'))
  if (!details) lines.push(s.dim('Run t3-sync status --details to inspect every session.'))
  return lines.join('\n')
}
export function printPlan(plan: Plan, details: boolean, color: boolean) {
  console.log(renderPlan(plan, details, color))
}

export function renderResult(result: ApplyResult, color = false): string {
  const s = styles(color),
    lines: string[] = []
  const total = Object.values(result.changes).reduce((sum, items) => sum + items.length, 0)
  lines.push('', s.heading('◆ SYNC RESULT'))
  lines.push(
    result.errors.length
      ? s.warning(`  Finished with ${result.errors.length} error(s)`)
      : s.good(
          total
            ? `  ✓ ${total} observed change${total === 1 ? '' : 's'}`
            : '  ✓ No changes were necessary',
        ),
  )
  lines.push(`  ${result.before} → ${result.after} linked imports in scope`)
  for (const [key, label] of [
    ['new', 'New imports'],
    ['updated', 'Updated histories'],
    ['metadata', 'Source metadata refreshed'],
    ['removed', 'Removed stale imports'],
  ] as const) {
    const items = result.changes[key]
    lines.push(`  ${(items.length ? s.good : s.dim)(String(items.length).padStart(3))}  ${label}`)
    for (const title of items) lines.push(`       ${safeText(title)}`)
  }
  if (result.skipped || result.retained.length || result.errors.length) {
    lines.push('', s.heading('── Not applied ──'))
    if (result.skipped)
      lines.push(`  ${s.warning(String(result.skipped).padStart(3))}  Skipped by T3 importer`)
    for (const msg of result.retained) lines.push(`  Retained: ${safeText(msg)}`)
    for (const msg of result.errors) lines.push(`  Error: ${safeText(msg)}`)
  }
  lines.push(
    '',
    s.dim(result.errors.length ? 'Run status before retrying.' : 'Codex history is unchanged.'),
  )
  return lines.join('\n')
}
export function printResult(result: ApplyResult, color: boolean) {
  console.log(renderResult(result, color))
}
