import { homedir } from 'node:os'
import { acpTargets, localGemini } from './acp.ts'
import { type ApplyResult, type Plan, providerLabel, type SessionEntry } from './types.ts'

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
  const pending = count('new') + count('refresh') + plan.stale.length + acpTargets(plan.acp).length
  const mode =
    plan.mode === 'import'
      ? 'Import & refresh only'
      : plan.mode === 'prune'
        ? 'Stale cleanup only'
        : 'Full sync'
  const section = (title: string) => lines.push('', s.heading(title))
  const row = (label: string, n: number, hint?: string, tone: 'good' | 'warning' | 'dim' = 'dim') =>
    lines.push(
      `  ${(n === 0 ? s.dim : s[tone])(String(n).padStart(3))}  ${label.padEnd(26)}${hint ? s.dim(hint) : ''}`,
    )
  const describe = (entry: SessionEntry) => {
    lines.push(`       ${safeText(entry.title)}`)
    lines.push(
      `       ${s.dim(`${providerLabel(entry.provider)}, ${shortPath(entry.cwd)}, ${formatSize(entry.size)}${entry.reason ? `, ${safeText(entry.reason.replace(homedir(), '~'))}` : ''}`)}`,
    )
  }
  lines.push('', `${s.heading('Sync preview')}: ${s.dim(mode)}`)
  lines.push(
    pending
      ? s.bold(`  ${pending} potential change${pending === 1 ? '' : 's'} to review`)
      : s.good('  No locally estimated changes found'),
  )
  lines.push(
    plan.mode === 'prune'
      ? `  ${plan.linkedCount} linked T3 imports checked`
      : `  ${plan.sessions.length} locally indexed sessions, ${plan.linkedCount} native linked to T3, ${plan.targets.length} project${plan.targets.length === 1 ? '' : 's'} in scope`,
  )
  if (plan.mode !== 'prune' && plan.targets.length) {
    const providers = [...new Set(plan.targets.flatMap((p) => p.sources))].map(providerLabel)
    lines.push(
      `  T3 scan: ${plan.targets.reduce((n, p) => n + p.threadCount, 0)} transcripts, ${safeText(providers.join(', '))}`,
    )
  }
  section('Would change')
  if (plan.mode !== 'prune') {
    row('New imports', count('new'), 'Create missing T3 entries', 'good')
    for (const entry of entries('new')) describe(entry)
    row('History refreshes', count('refresh'), 'Update eligible imports', 'good')
    for (const entry of entries('refresh')) describe(entry)
  }
  if (plan.acp) {
    const acp = plan.acp
    const actionable = acpTargets(acp)
    row(
      'ACP new imports',
      actionable.filter((e) => e.classification === 'new').length,
      'Native session adoption',
      'good',
    )
    row(
      'ACP history repairs',
      actionable.filter((e) => e.classification === 'repair').length,
      'Complete pending history',
      'good',
    )
    for (const entry of actionable) {
      lines.push(`       ${safeText(entry.title || 'ACP session')}`)
      lines.push(
        `       ${s.dim(`${safeText(entry.providerName)}, ${shortPath(entry.projectRoot)}`)}`,
      )
    }
  }
  if (plan.mode !== 'import') {
    row('Stale T3 imports', plan.stale.length, 'Remove only missing, unused imports', 'warning')
    for (const item of plan.stale)
      lines.push(
        `       ${safeText(item.title)} ${s.dim(`(${safeText(providerLabel(item.provider))}, ${item.nativeId})`)}`,
      )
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
  if (plan.acp) {
    section('ACP providers')
    const acp = plan.acp
    row(
      'Already linked',
      acp.sessions.filter((e) => e.classification === 'linked').length,
      'Existing histories are retained',
      'good',
    )
    row(
      'Protected / unsupported',
      acp.sessions.filter((e) => e.classification === 'blocked').length,
      'No safe native adoption',
      'warning',
    )
    if (acp.outside)
      row('Outside project scope', acp.outside, 'Primary cwd does not match', 'warning')
    for (const p of acp.providers) {
      const status =
        p.availability !== 'ready'
          ? p.availability
          : !p.canList && !localGemini(p)
            ? 'no native ACP listing'
            : !p.canImport
              ? 'listing only'
              : `${p.sessionsFound} sessions, ${p.projectsScanned} projects scanned${localGemini(p) ? ', local metadata' : ''}${p.incomplete ? ', partial' : ''}`
      lines.push(`  ${safeText(p.name)}: ${s.dim(safeText(status))}`)
    }
    for (const note of acp.notes) lines.push(`  ! ${safeText(note)}`)
    if (details)
      for (const entry of acp.sessions.filter(
        (e) => e.classification === 'linked' || e.classification === 'blocked',
      )) {
        lines.push(
          `       ${safeText(entry.title || 'ACP session')}, ${s.dim(safeText(entry.providerName))}`,
        )
        lines.push(`       ${s.dim(shortPath(entry.projectRoot))}`)
      }
    lines.push(
      s.dim(
        '  ACP-linked threads are never automatically pruned. T3 repairs pending histories only.',
      ),
    )
  }
  if (plan.protectedImports.length) {
    section('Protected stale / unknown imports')
    row('Retained', plan.protectedImports.length, 'Not safe to remove', 'warning')
    if (details)
      for (const item of plan.protectedImports)
        lines.push(`       ${safeText(item.thread.title)}, ${safeText(item.reason)}`)
  }
  if (
    plan.mixedProjects.length ||
    plan.scanTruncated ||
    plan.unmatchedProjects.length ||
    plan.providerNotes?.length
  ) {
    section('Warnings')
    if (plan.mixedProjects.length)
      lines.push(
        `  ${plan.mixedProjects.length} multi-provider project(s) included; T3 imports all supported sources.`,
      )
    for (const note of plan.providerNotes || []) lines.push(`  ! ${safeText(note)}`)
    if (plan.scanTruncated) lines.push(s.warning('  ! T3 scan is incomplete; cleanup is disabled.'))
    for (const path of plan.unmatchedProjects)
      lines.push(`  ! Unknown T3 project: ${shortPath(path)}`)
  }
  lines.push(
    '',
    s.dim('Preview is an estimate. T3 validates eligibility. Original sessions stay untouched.'),
  )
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
  lines.push('', s.heading('Sync result'))
  lines.push(
    result.errors.length
      ? s.warning(`  Finished with ${result.errors.length} error(s)`)
      : s.good(
          total
            ? `  ${total} observed change${total === 1 ? '' : 's'}`
            : '  No changes were necessary',
        ),
  )
  lines.push(`  Linked threads in scope: ${result.before} before, ${result.after} after`)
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
    lines.push('', s.heading('Not applied'))
    if (result.skipped)
      lines.push(`  ${s.warning(String(result.skipped).padStart(3))}  Skipped by T3 importer`)
    for (const msg of result.retained) lines.push(`  Retained: ${safeText(msg)}`)
    for (const msg of result.errors) lines.push(`  Error: ${safeText(msg)}`)
  }
  lines.push(
    '',
    s.dim(
      result.errors.length
        ? 'Run status before retrying.'
        : 'Original provider history is unchanged.',
    ),
  )
  return lines.join('\n')
}
export function printResult(result: ApplyResult, color: boolean) {
  console.log(renderResult(result, color))
}
