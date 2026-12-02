import { acpTargets, listProviderPair, localGemini, matchesProject } from './acp.ts'
import { type Inventory, normalizePath, stat } from './inventory.ts'
import { canPrune, diffSnapshots, liveCanPrune } from './reconcile.ts'
import type { SyncClient } from './t3-client.ts'
import { type AcpEntry, type ApplyResult, type Plan, sessionKey } from './types.ts'

/** Apply only the exact previewed scope; recheck every destructive action. */
export async function applyPlan(
  inv: Inventory,
  client: SyncClient,
  plan: Plan,
  progress: (message: string) => void = () => {},
): Promise<ApplyResult> {
  const projectIds = new Set([
    ...plan.stale.map((t) => t.projectId),
    ...(plan.acp?.sessions || []).map((s) => s.projectId),
    ...plan.targets.flatMap((t) => {
      const id = t.projectId || inv.projectId(t.path)
      return id ? [id] : []
    }),
  ])
  const trackedAcp = new Set(
    (plan.acp?.sessions || []).flatMap((s) =>
      s.importedThreadId && inv.threadProject(s.importedThreadId) === s.projectId
        ? [s.importedThreadId]
        : [],
    ),
  )
  const before = inv.snapshot(projectIds, trackedAcp),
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
  if (!errors.length) {
    const groups = new Map<string, AcpEntry[]>()
    for (const entry of acpTargets(plan.acp)) {
      const key = sessionKey(entry.instanceId, entry.projectId)
      groups.set(key, [...(groups.get(key) || []), entry])
    }
    for (const entries of groups.values()) {
      const first = entries[0]
      try {
        if (!client.listAcpSessions || !client.importAcpSession)
          throw Error('ACP import capability unavailable.')
        const root = inv.projectRoot(first.projectId)
        if (
          !root ||
          normalizePath(root) !== normalizePath(first.projectRoot) ||
          !stat(root)?.isDirectory()
        )
          throw Error('ACP project changed after preview.')
        progress(`Rechecking ACP sessions · ${first.providerName}`)
        let provider = plan.acp?.providers.find((p) => p.instanceId === first.instanceId)
        if (!provider) throw Error('ACP provider not in reviewed plan.')
        if (localGemini(provider)) {
          const current = (await client.providerCapabilities?.())?.find(
            (p) => p.instanceId === first.instanceId,
          )
          if (
            current?.availability !== 'ready' ||
            !current.canImport ||
            current.driver !== provider.driver ||
            current.agentId !== provider.agentId ||
            current.geminiRoot !== provider.geminiRoot
          )
            throw Error('Gemini provider configuration changed after preview.')
          provider = { ...provider, ...current }
        }
        const listed = await listProviderPair(
          { listAcpSessions: client.listAcpSessions.bind(client) },
          provider,
          { projectId: first.projectId, path: root },
          (instance, driver, id) => inv.acpOwner(instance, driver, id),
        )

        if (!listed.complete || !listed.canImport)
          throw Error('ACP session inventory is incomplete or no longer importable.')
        for (const planned of entries) {
          const matching = listed.sessions.filter((s) => s.sessionId === planned.sessionId)
          const current = matching[0]
          const label = planned.title || 'ACP session'
          if (
            !current ||
            !matching.every(
              (s) =>
                matchesProject(s, planned.projectRoot) &&
                s.importedThreadId === current.importedThreadId &&
                s.nativeHistoryPending === current.nativeHistoryPending,
            )
          ) {
            retained.push(`${label} — ACP session missing, moved, or ambiguous`)
            continue
          }
          if (planned.classification === 'repair') {
            if (
              !current.nativeHistoryPending ||
              current.importedThreadId !== planned.importedThreadId ||
              !current.importedThreadId ||
              inv.threadProject(current.importedThreadId) !== planned.projectId
            ) {
              retained.push(`${label} — ACP binding or pending history changed`)
              continue
            }
          } else if (current.importedThreadId) {
            skipped++
            continue
          }
          const latestRoot = inv.projectRoot(planned.projectId)
          if (
            !latestRoot ||
            normalizePath(latestRoot) !== normalizePath(planned.projectRoot) ||
            !stat(latestRoot)?.isDirectory()
          )
            throw Error('ACP project changed before import.')
          progress(`Importing ACP · ${planned.providerName} · ${label}`)
          const result = await client.importAcpSession({
            instanceId: planned.instanceId,
            projectId: planned.projectId,
            sessionId: planned.sessionId,
            title: current.title,
            updatedAt: current.updatedAt,
          })
          if (!result.imported) {
            skipped++
            continue
          }
          if (inv.threadProject(result.threadId) !== planned.projectId)
            throw Error('ACP import not verified in the expected project.')
          trackedAcp.add(result.threadId)
          reportedImports++
        }
      } catch (error) {
        errors.push(`${first.providerName}: ${(error as Error).message}`)
        break
      }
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
          current.provider !== planned.provider ||
          current.providerInstanceId !== planned.providerInstanceId ||
          current.projectId !== planned.projectId ||
          current.cwd !== planned.cwd ||
          !canPrune(current) ||
          inv.originState(current, true) !== 'absent' ||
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
          latest.provider !== planned.provider ||
          latest.providerInstanceId !== planned.providerInstanceId ||
          latest.projectId !== planned.projectId ||
          latest.cwd !== planned.cwd ||
          inv.originState(latest, true) !== 'absent' ||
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
  const after = inv.snapshot(projectIds, trackedAcp)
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
