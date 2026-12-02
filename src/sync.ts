import { type Inventory, stat } from './inventory.ts'
import { canPrune, diffSnapshots, liveCanPrune, originIdentity } from './reconcile.ts'
import type { SyncClient } from './t3-client.ts'
import type { ApplyResult, Plan } from './types.ts'

/** Apply only the exact previewed scope; recheck every destructive action. */
export async function applyPlan(
  inv: Inventory,
  client: SyncClient,
  plan: Plan,
  progress: (message: string) => void = () => {},
): Promise<ApplyResult> {
  const projectIds = new Set([
    ...plan.stale.map((t) => t.projectId),
    ...plan.targets.flatMap((t) => {
      const id = t.projectId || inv.projectId(t.path)
      return id ? [id] : []
    }),
  ])
  const before = inv.snapshot(projectIds),
    errors: string[] = [],
    retained: string[] = []
  let reportedImports = 0,
    skipped = 0
  for (const [i, target] of plan.targets.entries()) {
    progress(`Importing projects ${i + 1}/${plan.targets.length}: ${target.title}`)
    try {
      if (!stat(target.path)?.isDirectory()) throw Error('Project directory is unavailable.')
      let projectId = target.projectId || inv.projectId(target.path)
      if (!projectId) {
        client.createProject(target.path)
        projectId = inv.projectId(target.path)
      }
      if (!projectId) throw Error('Project unavailable.')
      projectIds.add(projectId)
      const result = await client.importProject(projectId, target.path)
      reportedImports += result.importedCount
      skipped += result.skippedCount
    } catch (error) {
      errors.push(`${target.title}: ${(error as Error).message}`)
      break // An uncertain import result must not lead to more mutations or pruning.
    }
  }
  if (errors.length || plan.scanTruncated)
    retained.push(...plan.stale.map((t) => `${t.title} — incomplete import/scan; cleanup skipped`))
  else
    for (const planned of plan.stale) {
      progress(`Checking stale import: ${planned.title}`)
      try {
        const current = inv.imports().find((t) => t.threadId === planned.threadId)
        if (!current) continue
        if (
          current.nativeId !== planned.nativeId ||
          current.projectId !== planned.projectId ||
          current.cwd !== planned.cwd ||
          !originIdentity(current, inv.dirs.codex) ||
          !canPrune(current) ||
          inv.originalExists(current) ||
          !liveCanPrune(client.threadStatus(current.threadId))
        ) {
          retained.push(`${planned.title} — source returned, identity changed, or thread in use`)
          continue
        }
        // T3 has no atomic delete-if-stale RPC. Recheck source and T3 state immediately before dispatch.
        const latest = inv.imports().find((t) => t.threadId === planned.threadId)
        if (
          !latest ||
          !canPrune(latest) ||
          latest.nativeId !== planned.nativeId ||
          latest.projectId !== planned.projectId ||
          latest.cwd !== planned.cwd ||
          inv.originalExists(latest) ||
          !liveCanPrune(client.threadStatus(latest.threadId))
        ) {
          retained.push(`${planned.title} — state changed`)
          continue
        }
        await client.deleteThread(latest.threadId)
        if (inv.imports().some((t) => t.threadId === latest.threadId))
          throw Error('Deletion not reflected in T3 state.')
      } catch (error) {
        errors.push(`${planned.title}: ${(error as Error).message}`)
        break
      }
    }
  const after = inv.snapshot(projectIds)
  return {
    changes: diffSnapshots(before, after),
    before: before.size,
    after: after.size,
    reportedImports,
    skipped,
    errors,
    retained,
  }
}
