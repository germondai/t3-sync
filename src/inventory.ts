import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  catalogs,
  type Homes,
  type OriginState,
  type ProviderCatalog,
  providerRoots,
} from './providers.ts'
import { canPrune, classify } from './reconcile.ts'
import { json, normalizePath, openReadOnly, requireSchema, rows, stat } from './storage.ts'
import {
  type AcpDiscovery,
  type AcpOwner,
  type AcpProject,
  type ImportedThread,
  type Options,
  type Plan,
  providerLabel,
  type ScanResult,
  type Snapshot,
  type SourceIdentity,
  sessionKey,
} from './types.ts'

export { type Homes, homes } from './providers.ts'
export { normalizePath, stat, transcriptCwd } from './storage.ts'

export function runtimeOrigin(t3Home: string): string {
  const path = join(t3Home, 'userdata', 'server-runtime.json')
  if (!stat(path)) throw Error('T3 Code is not running. Open T3 Code and retry.')
  let data: { origin?: string }
  try {
    data = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw Error('T3 runtime is not ready. Wait for T3 Code to start and retry.')
  }
  if (
    typeof data?.origin !== 'string' ||
    !/^http:\/\/(127\.0\.0\.1|\[::1\]):\d+$/.test(data.origin)
  )
    throw Error('T3 runtime must use a local loopback address.')
  return data.origin
}

function sources(value: string | null): SourceIdentity[] {
  const records = json(value).importedTranscripts
  if (!Array.isArray(records)) return []
  const valid = records.every(
    (s) =>
      s &&
      typeof s.provider === 'string' &&
      typeof s.providerInstanceId === 'string' &&
      typeof s.providerSessionId === 'string' &&
      typeof s.filePath === 'string' &&
      typeof s.size === 'number' &&
      (s.device === undefined || typeof s.device === 'number') &&
      (s.mtimeMs === null || typeof s.mtimeMs === 'number'),
  )
  return valid ? (records as SourceIdentity[]) : []
}
interface ImportRow {
  thread_id: string
  project_id: string
  title: string
  workspace_root: string
  resume_cursor_json: string | null
  runtime_payload_json: string | null
  provider_name: string
  provider_instance_id: string | null
  status: string
  runs: number
}

/** T3's native resume cursor differs across providers. Never infer identity from a title. */
function importedIdentity(row: ImportRow, identity: SourceIdentity[]) {
  const first = identity[0]
  const instance = row.provider_instance_id || first?.providerInstanceId || row.provider_name
  const id = first?.providerSessionId
  const cursor = json(row.resume_cursor_json)
  const valid =
    !!id &&
    row.thread_id === `import:${instance}:${id}` &&
    identity.every(
      (s) =>
        s.provider === row.provider_name &&
        s.providerInstanceId === instance &&
        s.providerSessionId === id,
    ) &&
    (row.provider_name === 'codex'
      ? cursor.threadId === id
      : row.provider_name === 'claudeAgent'
        ? cursor.threadId === row.thread_id && cursor.resume === id
        : row.provider_name === 'pi'
          ? identity.some((s) => cursor.threadId === s.filePath)
          : false)
  return { providerInstanceId: instance, nativeId: valid ? id : null }
}

export class Inventory {
  readonly t3: DatabaseSync
  readonly dirs: Homes
  private readonly providers: ProviderCatalog[]
  private readonly instanceColumn: boolean
  constructor(dirs: Homes) {
    this.dirs = dirs
    this.t3 = openReadOnly(join(dirs.t3, 'userdata', 'statev2.sqlite'))
    try {
      requireSchema(
        this.t3,
        {
          orchestration_v2_projection_threads: ['thread_id', 'project_id', 'title', 'deleted_at'],
          orchestration_v2_projection_runs: ['thread_id'],
          orchestration_v2_projection_messages: ['thread_id', 'message_id', 'payload_json'],
          provider_session_runtime: [
            'thread_id',
            'resume_cursor_json',
            'runtime_payload_json',
            'status',
            'provider_name',
          ],
          projection_projects: ['project_id', 'workspace_root', 'deleted_at'],
        },
        'T3',
      )
      this.instanceColumn = this.t3
        .prepare('PRAGMA table_info(provider_session_runtime)')
        .all()
        .some((r) => r.name === 'provider_instance_id')
      this.providers = catalogs(dirs)
    } catch (error) {
      this.t3.close()
      throw error
    }
  }
  close() {
    for (const catalog of this.providers) catalog.close()
    this.t3.close()
  }
  providerChecks() {
    return this.providers.map((p) => ({
      name:
        providerLabel(p.root.provider) +
        (p.root.instance === p.root.provider ? '' : ` (${p.root.instance})`),
      detail: p.note || 'Local session metadata available',
      available: !p.note,
    }))
  }
  imports(): ImportedThread[] {
    return rows<ImportRow>(
      this.t3,
      `select t.thread_id,t.project_id,t.title,p.workspace_root,r.resume_cursor_json,r.runtime_payload_json,r.status,r.provider_name,
      ${this.instanceColumn ? 'r.provider_instance_id' : 'null as provider_instance_id'},
      (select count(*) from orchestration_v2_projection_runs where thread_id=t.thread_id) as runs
      from orchestration_v2_projection_threads t join provider_session_runtime r on r.thread_id=t.thread_id
      join projection_projects p on p.project_id=t.project_id
      where t.deleted_at is null and t.thread_id like 'import:%'`,
    ).map((r) => {
      const identity = sources(r.runtime_payload_json)
      return {
        threadId: r.thread_id,
        projectId: r.project_id,
        cwd: r.workspace_root,
        title: r.title,
        provider: r.provider_name,
        ...importedIdentity(r, identity),
        sources: identity,
        runs: r.runs,
        status: r.status,
      }
    })
  }
  projectId(root: string): string | undefined {
    return rows<{ project_id: string }>(
      this.t3,
      'select project_id from projection_projects where workspace_root=? and deleted_at is null',
      root,
    )[0]?.project_id
  }
  existingProjects(selected: string[] = []): AcpProject[] {
    const chosen = new Set(selected.map(normalizePath))
    return rows<{ project_id: string; workspace_root: string }>(
      this.t3,
      'select project_id,workspace_root from projection_projects where deleted_at is null',
    )
      .flatMap((r) => {
        try {
          if (
            !stat(r.workspace_root)?.isDirectory() ||
            (chosen.size && !chosen.has(normalizePath(r.workspace_root)))
          )
            return []
          return [{ projectId: r.project_id, path: r.workspace_root }]
        } catch {
          return []
        }
      })
      .sort((a, b) => a.path.localeCompare(b.path))
  }
  projectRoot(projectId: string): string | undefined {
    return rows<{ workspace_root: string }>(
      this.t3,
      'select workspace_root from projection_projects where project_id=? and deleted_at is null',
      projectId,
    )[0]?.workspace_root
  }
  threadProject(threadId: string): string | undefined {
    return rows<{ project_id: string }>(
      this.t3,
      'select project_id from orchestration_v2_projection_threads where thread_id=? and deleted_at is null',
      threadId,
    )[0]?.project_id
  }
  /** Read the same provider-native identity binding used by T3's ACP import service. */
  acpOwner(instanceId: string, driver: string, sessionId: string): AcpOwner | null {
    const owner = rows<{
      thread_id: string
      project_id: string
      payload_json: string
      runs: number
    }>(
      this.t3,
      `select t.thread_id,t.project_id,t.payload_json,
      (select count(*) from orchestration_v2_projection_runs where thread_id=t.thread_id) as runs
      from orchestration_v2_projection_provider_threads p join orchestration_v2_projection_threads t on p.thread_id=t.thread_id
      where t.deleted_at is null and p.driver=? and p.provider_instance_id=?
      and json_extract(p.payload_json,'$.nativeThreadRef.nativeId')=? order by t.updated_at desc limit 1`,
      driver,
      instanceId,
      sessionId,
    )[0]
    if (!owner) return null
    const historyOrigin = json(owner.payload_json).historyOrigin
    return {
      threadId: owner.thread_id,
      projectId: owner.project_id,
      nativeHistoryPending:
        typeof historyOrigin === 'string' && historyOrigin !== 'v1_import' && owner.runs === 0,
    }
  }
  /** Only a provider's verified local store may establish deletion eligibility. */
  originState(thread: ImportedThread, fresh = false): OriginState {
    const catalog = this.providers.find(
      (p) => p.root.provider === thread.provider && p.root.instance === thread.providerInstanceId,
    )
    if (!catalog) return 'unverified'
    const state = catalog.origin(thread, fresh)
    if (state !== 'absent') return state
    // Preserve the existing default-instance-only cleanup contract. An
    // ambiguous root or changed provider configuration must fail closed.
    if (!catalog.root.cleanupSafe) return 'unverified'
    if (fresh) {
      try {
        const current = providerRoots(this.dirs).find(
          (p) => p.provider === thread.provider && p.instance === thread.providerInstanceId,
        )
        if (!current?.cleanupSafe || current.path !== catalog.root.path) return 'unverified'
      } catch {
        return 'unverified'
      }
    }
    return state
  }
  plan(options: Options, scan: ScanResult, acp?: AcpDiscovery): Plan {
    const scanTruncated = !!scan.truncated || !!acp?.incomplete
    for (const catalog of this.providers) catalog.reset()
    const chosen = new Set(options.projects.map(normalizePath))
    const matches = (p: string) => !chosen.size || chosen.has(normalizePath(p))
    const targets =
      options.mode === 'prune'
        ? []
        : scan.candidates.filter(
            (p) => matches(p.path) && p.sources.length > 0 && stat(p.path)?.isDirectory(),
          )
    const mixedProjects = targets.filter((p) => p.sources.length > 1)
    const imported = this.imports().filter((t) => matches(t.cwd))
    const byId = new Map(
      imported.flatMap((t) =>
        t.nativeId ? [[sessionKey(t.providerInstanceId, t.nativeId), t] as const] : [],
      ),
    )
    const roots = new Map(targets.map((p) => [normalizePath(p.path), new Set(p.sources)]))
    const native =
      options.mode === 'prune' ? [] : this.providers.flatMap((catalog) => catalog.sessions(byId))
    const sessions = native
      .filter((s) => matches(s.cwd))
      .map((s) =>
        classify(
          s,
          byId.get(sessionKey(s.providerInstanceId, s.id)),
          !!roots.get(s.cwd)?.has(s.provider),
        ),
      )
    const stale: ImportedThread[] = [],
      protectedImports: Plan['protectedImports'] = []
    if (options.mode !== 'import') {
      for (const t of imported) {
        const origin = this.originState(t)
        if (origin === 'present') continue
        if (origin === 'unverified') {
          protectedImports.push({
            thread: t,
            reason: 'Unverified provider identity, storage, or incomplete local inventory',
          })
          continue
        }
        if (scanTruncated) {
          protectedImports.push({ thread: t, reason: 'Incomplete T3 scan' })
          continue
        }
        if (canPrune(t)) stale.push(t)
        else protectedImports.push({ thread: t, reason: 'T3 work or active runtime' })
      }
    }
    const unmatchedProjects = [...chosen].filter(
      (p) => !scan.candidates.some((c) => normalizePath(c.path) === p) && !this.projectId(p),
    )
    const scannedProviders = new Set(targets.flatMap((p) => p.sources))
    const providerNotes = this.providers.flatMap((p) =>
      p.note &&
      (scannedProviders.has(p.root.provider) ||
        imported.some((t) => t.providerInstanceId === p.root.instance))
        ? [`${providerLabel(p.root.provider)} (${p.root.instance}): ${p.note}`]
        : [],
    )
    for (const source of scannedProviders) {
      if (!this.providers.some((p) => p.root.provider === source))
        providerNotes.push(
          `${providerLabel(source)}: T3 scans/imports this provider; local per-session estimates are unavailable.`,
        )
      else if (!sessions.some((s) => s.provider === source))
        providerNotes.push(
          `${providerLabel(source)}: T3 found project candidates but no matching local session metadata. The importer remains authoritative.`,
        )
    }
    return {
      mode: options.mode,
      targets,
      mixedProjects,
      scanTruncated,
      sessions,
      linkedCount: imported.length,
      stale,
      protectedImports,
      unmatchedProjects,
      providerNotes,
      ...(acp ? { acp } : {}),
    }
  }
  snapshot(projectIds?: Set<string>, extraThreadIds = new Set<string>()): Snapshot {
    const threads = rows<{
      thread_id: string
      project_id: string
      title: string
      runtime_payload_json: string | null
    }>(
      this.t3,
      `select t.thread_id,t.project_id,t.title,r.runtime_payload_json from orchestration_v2_projection_threads t left join provider_session_runtime r on r.thread_id=t.thread_id where t.deleted_at is null and t.thread_id like 'import:%'`,
    )
    const known = new Set(threads.map((r) => r.thread_id))
    for (const id of extraThreadIds) {
      if (known.has(id)) continue
      const extra = rows<{
        thread_id: string
        project_id: string
        title: string
        runtime_payload_json: string | null
      }>(
        this.t3,
        'select t.thread_id,t.project_id,t.title,r.runtime_payload_json from orchestration_v2_projection_threads t left join provider_session_runtime r on r.thread_id=t.thread_id where t.deleted_at is null and t.thread_id=?',
        id,
      )
      threads.push(...extra)
    }
    const messages = this.t3.prepare(
      'select message_id,payload_json from orchestration_v2_projection_messages where thread_id=? order by message_id',
    )
    return new Map(
      threads
        .filter((row) => !projectIds || projectIds.has(row.project_id))
        .map((row) => {
          const hash = createHash('sha256')
          for (const m of messages.iterate(row.thread_id))
            hash.update(JSON.stringify([m.message_id, m.payload_json]))
          return [
            row.thread_id,
            {
              title: row.title,
              history: hash.digest('hex'),
              source: JSON.stringify(sources(row.runtime_payload_json)),
            },
          ]
        }),
    )
  }
}
