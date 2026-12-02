import { isAbsolute } from 'node:path'
import { listGeminiSessions } from './gemini.ts'
import { normalizePath } from './storage.ts'
import type {
  AcpDiscovery,
  AcpEntry,
  AcpOwner,
  AcpPage,
  AcpProject,
  AcpProvider,
  AcpProviderReport,
  AcpSession,
} from './types.ts'
import { PROVIDERS, sessionKey } from './types.ts'

export interface AcpReader {
  listAcpSessions(instanceId: string, projectId: string, cursor?: string): Promise<AcpPage>
}

const MAX_PAGES = 8
const MAX_PAIRS = 100
const MAX_SESSIONS = 10000
const SCAN_BUDGET_MS = 90000

/** ACP APIs are per existing T3 project and may be paginated. Never invent a session ID. */
export async function listAcpPair(
  client: AcpReader,
  instanceId: string,
  projectId: string,
  deadline = Date.now() + 45_000,
) {
  const sessions: AcpSession[] = []
  const cursors = new Set<string>()
  let cursor: string | undefined,
    canImport = true
  let complete = false
  for (let page = 0; page < MAX_PAGES && Date.now() < deadline; page++) {
    const result = await client.listAcpSessions(instanceId, projectId, cursor)
    sessions.push(...result.sessions)
    canImport &&= result.canLoad || result.canResume
    if (result.nextCursor === null) {
      complete = true
      break
    }
    if (!result.nextCursor || cursors.has(result.nextCursor)) break
    cursors.add(result.nextCursor)
    cursor = result.nextCursor
  }
  return { sessions, complete, canImport }
}

export const localGemini = (p: AcpProvider) =>
  !p.canList &&
  p.canImport &&
  (p.agentId === 'gemini' || p.agentId === 'gemini-cli') &&
  !!p.geminiRoot

export const acpReady = (p: AcpProvider) =>
  p.availability === 'ready' &&
  (p.canList || localGemini(p)) &&
  !PROVIDERS.some((native) => native === p.driver)

export type AcpOwnerLookup = (
  instanceId: string,
  driver: string,
  sessionId: string,
) => AcpOwner | null
export function listProviderPair(
  client: AcpReader,
  provider: AcpProvider,
  project: AcpProject,
  owner?: AcpOwnerLookup,
  deadline?: number,
) {
  if (provider.canList) return listAcpPair(client, provider.instanceId, project.projectId, deadline)
  if (localGemini(provider) && provider.geminiRoot && owner)
    return Promise.resolve(
      listGeminiSessions(provider.geminiRoot, project.path, (id) =>
        owner(provider.instanceId, provider.driver, id),
      ),
    )
  throw Error('Provider session discovery unavailable.')
}

export function matchesProject(session: AcpSession, root: string): boolean {
  try {
    return isAbsolute(session.cwd) && normalizePath(session.cwd) === normalizePath(root)
  } catch {
    return false
  }
}

export async function discoverAcp(
  client: AcpReader,
  providers: AcpProvider[],
  projects: AcpProject[],
  threadProject: (id: string) => string | undefined,
  progress: (message: string) => void = () => {},
  owner?: AcpOwnerLookup,
): Promise<AcpDiscovery> {
  const reports: AcpProviderReport[] = providers
    .filter((p) => !PROVIDERS.some((native) => native === p.driver))
    .map((p) => ({ ...p, projectsScanned: 0, sessionsFound: 0, incomplete: false }))
  const ready = reports.filter(acpReady)
  const result: AcpDiscovery = {
    providers: reports,
    sessions: [],
    incomplete: false,
    outside: 0,
    notes: [],
  }
  const entries = new Map<string, AcpEntry>()
  const outside = new Set<string>()
  const conflicts = new Set<string>()
  let pairs = 0,
    total = 0,
    nextProvider = 0
  const started = Date.now()
  if (ready.length && !projects.length)
    result.notes.push(
      'ACP listing needs an existing T3 project. Add the project in T3, then run status again.',
    )
  // At most two provider workers, serial within each provider. This avoids
  // starting an ACP process for every project at once.
  await Promise.all(
    Array.from({ length: Math.min(2, ready.length) }, async () => {
      while (nextProvider < ready.length) {
        const provider = ready[nextProvider++]
        for (const project of projects) {
          if (
            pairs >= MAX_PAIRS ||
            total >= MAX_SESSIONS ||
            Date.now() - started >= SCAN_BUDGET_MS
          ) {
            provider.incomplete = true
            result.notes.push(
              `${provider.name}: ACP scan budget reached; narrow the scope with --project.`,
            )
            break
          }
          pairs++
          progress(
            `Scanning ACP · ${provider.name} · ${provider.projectsScanned + 1}/${projects.length} projects`,
          )
          try {
            const listed = await listProviderPair(
              client,
              provider,
              project,
              owner,
              Math.min(started + SCAN_BUDGET_MS, Date.now() + 45_000),
            )
            provider.projectsScanned++
            total += listed.sessions.length
            if (!listed.complete) {
              provider.incomplete = true
              result.notes.push(`${provider.name}: session metadata incomplete for a project.`)
            }
            for (const session of listed.sessions) {
              const key = sessionKey(provider.instanceId, session.sessionId)
              if (!matchesProject(session, project.path)) {
                if (!entries.has(key)) outside.add(key)
                continue
              }
              outside.delete(key)
              const old = entries.get(key)
              if (old && old.projectId !== project.projectId) {
                conflicts.add(key)
                continue
              }
              const canImport = provider.canImport && listed.canImport
              const classification = session.importedThreadId
                ? session.nativeHistoryPending &&
                  threadProject(session.importedThreadId) === project.projectId &&
                  canImport
                  ? 'repair'
                  : 'linked'
                : canImport
                  ? 'new'
                  : 'blocked'
              entries.set(key, {
                ...session,
                instanceId: provider.instanceId,
                providerName: provider.name,
                projectId: project.projectId,
                projectRoot: project.path,
                classification,
              })
            }
          } catch {
            provider.incomplete = true
            result.notes.push(
              `${provider.name}: ACP session listing failed; remaining projects for this provider were skipped.`,
            )
            break
          }
        }
      }
    }),
  )
  for (const key of conflicts) {
    const entry = entries.get(key)
    if (entry) entry.classification = 'blocked'
    result.notes.push('An ACP session was associated with more than one project; it is protected.')
  }
  result.sessions = [...entries.values()]
  for (const provider of reports)
    provider.sessionsFound = result.sessions.filter(
      (s) => s.instanceId === provider.instanceId,
    ).length
  result.incomplete = reports.some((p) => p.incomplete) || conflicts.size > 0
  result.outside = outside.size
  result.notes = [...new Set(result.notes)]
  return result
}

export const acpTargets = (acp?: AcpDiscovery) =>
  acp?.sessions.filter((s) => s.classification === 'new' || s.classification === 'repair') || []
