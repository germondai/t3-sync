import { expect, test } from 'bun:test'
import { renderPlan, renderResult } from '../src/output.ts'
import type { Plan, SessionEntry } from '../src/types.ts'

const entry: SessionEntry = {
  provider: 'codex',
  providerInstanceId: 'codex',
  id: 'fixture',
  title: 'Example imported conversation',
  cwd: '/fixture/project',
  file: '/fixture/rollout.jsonl',
  size: 1024 ** 2,
  mtimeMs: 1,
  classification: 'protected',
  reason: 'T3 has its own runs',
}
const plan: Plan = {
  mode: 'full',
  targets: [],
  mixedProjects: [],
  scanTruncated: false,
  sessions: [entry],
  linkedCount: 1,
  stale: [],
  protectedImports: [],
  unmatchedProjects: [],
}
test('compact preview separates changes, retained histories and skipped sessions', () => {
  const compact = renderPlan(plan)
  expect(compact).toContain('No locally estimated changes found')
  expect(compact).toContain('Would change')
  expect(compact).toContain('Keep as-is')
  expect(compact).toContain('Protected histories')
  expect(compact).not.toContain(entry.title)
  expect(renderPlan(plan, true)).toContain(entry.title)
  expect(compact).not.toContain('\x1b')
})
test('preview does not imply prune or import was scanned when excluded', () => {
  const imported = renderPlan({ ...plan, mode: 'import' })
  expect(imported).toContain('Cleanup is disabled')
  expect(imported).not.toContain('Stale T3 imports')
  const prune = renderPlan({ ...plan, mode: 'prune', sessions: [] })
  expect(prune).toContain('linked T3 imports checked')
  expect(prune).not.toContain('New imports')
  expect(prune).not.toContain('Outside scanned projects')
})
test('successful no-op result is unambiguous', () => {
  const text = renderResult({
    before: 21,
    after: 21,
    changes: { new: [], updated: [], metadata: [], removed: [] },
    reportedImports: 0,
    skipped: 4,
    retained: [],
    errors: [],
  })
  expect(text).toContain('No changes were necessary')
  expect(text).toContain('4  Skipped by T3 importer')
})

test('home sessions are identified separately from unmatched project roots', () => {
  const result = renderPlan({
    ...plan,
    sessions: [{ ...entry, classification: 'unassigned', homeCwd: true }],
  })
  expect(result).toContain('1  No project / home')
  expect(result).toContain('0  Outside scanned projects')
})
