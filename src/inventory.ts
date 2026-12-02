import { createHash } from 'node:crypto'
import {
  closeSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { canPrune, classify, originIdentity, rolloutId, within } from './reconcile.ts'
import type {
  ImportedThread,
  NativeSession,
  Options,
  Plan,
  ScanResult,
  Snapshot,
  SourceIdentity,
} from './types.ts'

export const homes = () => ({
  codex: resolve(process.env.CODEX_HOME || join(homedir(), '.codex')),
  t3: resolve(process.env.T3CODE_HOME || join(homedir(), '.t3')),
})
export type Homes = ReturnType<typeof homes>
export function stat(path: string) {
  try {
    return statSync(path)
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code === 'ENOENT' ||
      (error as NodeJS.ErrnoException).code === 'ENOTDIR'
    )
      return undefined
    throw error
  }
}
export function normalizePath(path: string): string {
  const full = resolve(
    path === '~' ? homedir() : path.startsWith('~/') ? join(homedir(), path.slice(2)) : path,
  )
  return stat(full) ? realpathSync(full) : full
}
export function runtimeOrigin(t3Home: string): string {
  const path = join(t3Home, 'userdata', 'server-runtime.json')
  if (!stat(path)) throw Error('T3 Code is not running. Open T3 Code and retry.')
  let data: { origin?: string }
  try {
    data = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw Error('T3 runtime is not ready. Wait for T3 Code to start and retry.')
  }
  if (!data.origin || !/^http:\/\/(127\.0\.0\.1|\[::1\]):\d+$/.test(data.origin))
    throw Error('T3 runtime must use a local loopback address.')
  return data.origin
}

function openReadOnly(path: string): DatabaseSync {
  if (!stat(path)?.isFile())
    throw Error(`Required database unavailable: ${path}. Check the configured data directories.`)
  const db = new DatabaseSync(path, { readOnly: true })
  db.exec('PRAGMA busy_timeout=5000; PRAGMA query_only=ON;')
  return db
}
// SQL result types are known at these checked schema boundaries.
function rows<T>(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): T[] {
  return db.prepare(sql).all(...params) as T[]
}
function requireSchema(db: DatabaseSync, tables: Record<string, string[]>, label: string) {
  for (const [table, columns] of Object.entries(tables)) {
    const found = new Set(
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((r) => r.name),
    )
    if (!columns.every((c) => found.has(c)))
      throw Error(
        `Unsupported ${label} schema (${table}). No changes were made. Run doctor or check compatibility.`,
      )
  }
}
function json(value: string | null | undefined): Record<string, unknown> {
  try {
    const decoded = JSON.parse(value || '{}')
    return decoded && typeof decoded === 'object' && !Array.isArray(decoded) ? decoded : {}
  } catch {
    return {}
  }
}
function sources(value: string | null): SourceIdentity[] {
  const records = json(value).importedTranscripts
  if (!Array.isArray(records)) return []
  const valid = records.every(
    (s) =>
      s &&
      s.provider === 'codex' &&
      typeof s.providerInstanceId === 'string' &&
      typeof s.providerSessionId === 'string' &&
      typeof s.filePath === 'string' &&
      typeof s.size === 'number' &&
      (s.mtimeMs === null || typeof s.mtimeMs === 'number'),
  )
  return valid ? (records as SourceIdentity[]) : []
}

export function transcriptCwd(file: string): string | undefined {
  if (!file.endsWith('.jsonl')) return
  let fd: number | undefined
  try {
    fd = openSync(file, 'r')
    const buf = Buffer.alloc(256 * 1024)
    const n = readSync(fd, buf, 0, buf.length, 0)
    const end = buf.subarray(0, n).indexOf(10)
    if (end < 0) return
    const line = JSON.parse(buf.subarray(0, end).toString('utf8'))
    if (line.type === 'session_meta' && typeof line.payload?.cwd === 'string')
      return normalizePath(line.payload.cwd)
  } catch {
    return
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

interface ImportRow {
  thread_id: string
  project_id: string
  title: string
  workspace_root: string
  resume_cursor_json: string | null
  runtime_payload_json: string | null
  status: string
  runs: number
}
interface NativeRow {
  id: string
  cwd: string
  title: string
  rollout_path: string
}

export class Inventory {
  readonly codex: DatabaseSync
  readonly history: DatabaseSync
  readonly t3: DatabaseSync
  readonly dirs: Homes
  constructor(dirs: Homes) {
    this.dirs = dirs
    const opened: DatabaseSync[] = []
    try {
      this.codex = openReadOnly(join(dirs.codex, 'state_5.sqlite'))
      opened.push(this.codex)
      this.history = openReadOnly(join(dirs.codex, 'thread_history_1.sqlite'))
      opened.push(this.history)
      this.t3 = openReadOnly(join(dirs.t3, 'userdata', 'statev2.sqlite'))
      opened.push(this.t3)
      requireSchema(
        this.codex,
        {
          threads: [
            'id',
            'cwd',
            'name',
            'title',
            'rollout_path',
            'source',
            'archived',
            'agent_path',
          ],
        },
        'Codex',
      )
      requireSchema(
        this.history,
        {
          thread_turns: ['thread_id'],
          thread_items: ['thread_id'],
          thread_history_projection_state: ['thread_id'],
        },
        'Codex history',
      )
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
      if (!stat(join(dirs.codex, 'sessions'))?.isDirectory())
        throw Error('Codex sessions directory is unavailable. Cannot safely reconcile.')
    } catch (error) {
      for (const db of opened) db.close()
      throw error
    }
  }
  close() {
    this.codex.close()
    this.history.close()
    this.t3.close()
  }

  /** Read file names, not multi-GiB transcript content. Throws on scan failures. */
  rolloutFiles(includeArchived: boolean): Map<string, string[]> {
    const result = new Map<string, string[]>()
    for (const folder of includeArchived ? ['sessions', 'archived_sessions'] : ['sessions']) {
      const root = join(this.dirs.codex, folder)
      const info = stat(root)
      if (!info) {
        if (folder === 'sessions') throw Error('Codex session directory disappeared.')
        continue
      }
      if (!info.isDirectory()) throw Error(`Invalid Codex ${folder} directory.`)
      for (const rel of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
        const id = rolloutId(rel)
        if (id) result.set(id, [...(result.get(id) || []), join(root, rel)])
      }
    }
    return result
  }
  imports(): ImportedThread[] {
    return rows<ImportRow>(
      this.t3,
      `select t.thread_id,t.project_id,t.title,p.workspace_root,r.resume_cursor_json,r.runtime_payload_json,r.status,
      (select count(*) from orchestration_v2_projection_runs where thread_id=t.thread_id) as runs
      from orchestration_v2_projection_threads t join provider_session_runtime r on r.thread_id=t.thread_id
      join projection_projects p on p.project_id=t.project_id
      where t.deleted_at is null and t.thread_id like 'import:codex:%' and r.provider_name='codex'`,
    ).map((r) => ({
      threadId: r.thread_id,
      projectId: r.project_id,
      cwd: r.workspace_root,
      title: r.title,
      nativeId:
        typeof json(r.resume_cursor_json).threadId === 'string'
          ? (json(r.resume_cursor_json).threadId as string)
          : null,
      sources: sources(r.runtime_payload_json),
      runs: r.runs,
      status: r.status,
    }))
  }
  projectId(root: string): string | undefined {
    return rows<{ project_id: string }>(
      this.t3,
      'select project_id from projection_projects where workspace_root=? and deleted_at is null',
      root,
    )[0]?.project_id
  }
  /** Missing must be corroborated by the index, paginated history, and every rollout path. */
  originalExists(thread: ImportedThread, fileIndex?: Map<string, string[]>): boolean {
    const id = originIdentity(thread, this.dirs.codex)
    if (!id) throw Error('Cannot verify provider identity or Codex home.')
    if (this.codex.prepare('select 1 from threads where id=?').get(id)) return true
    for (const table of ['thread_turns', 'thread_items', 'thread_history_projection_state'])
      if (this.history.prepare(`select 1 from ${table} where thread_id=? limit 1`).get(id))
        return true
    if (thread.sources.some((s) => stat(s.filePath))) return true
    return (fileIndex || this.rolloutFiles(true)).has(id)
  }
  sessions(imported: Map<string, ImportedThread>): NativeSession[] {
    const files = this.rolloutFiles(false)
    const homeRoot = normalizePath(homedir())
    const sessions = rows<NativeRow>(
      this.codex,
      `select id,cwd,coalesce(nullif(name,''),title) as title,rollout_path from threads where archived=0 and agent_path is null and source in ('cli','vscode')`,
    )
    return sessions.flatMap((row) => {
      if (!row.title || !row.cwd) return []
      let file = row.rollout_path,
        info = stat(file)
      if (!info?.isFile()) {
        const candidates = (files.get(row.id) || [])
          .flatMap((file) => {
            const info = stat(file)
            return info?.isFile() ? [{ file, info }] : []
          })
          .sort((a, b) => b.info.mtimeMs - a.info.mtimeMs)
        if (!candidates[0]) return []
        file = candidates[0].file
        info = candidates[0].info
      }
      if (!info?.isFile()) return []
      return [
        {
          id: row.id,
          title: row.title,
          cwd: normalizePath(row.cwd),
          homeCwd: normalizePath(row.cwd) === homeRoot,
          file,
          size: info.size,
          mtimeMs: info.mtimeMs,
          transcriptCwd:
            imported.has(row.id) || !within(file, this.dirs.codex)
              ? undefined
              : transcriptCwd(file),
        },
      ]
    })
  }
  plan(options: Options, scan: ScanResult): Plan {
    const chosen = new Set(options.projects.map(normalizePath)),
      matches = (p: string) => !chosen.size || chosen.has(normalizePath(p))
    const targets =
      options.mode === 'prune'
        ? []
        : scan.candidates.filter(
            (p) =>
              matches(p.path) &&
              p.sources.length === 1 &&
              p.sources[0] === 'codex' &&
              stat(p.path)?.isDirectory(),
          )
    const mixedProjects = scan.candidates.filter(
      (p) => matches(p.path) && p.sources.includes('codex') && p.sources.length > 1,
    )
    const imported = this.imports().filter((t) => matches(t.cwd)),
      byId = new Map(imported.flatMap((t) => (t.nativeId ? [[t.nativeId, t] as const] : [])))
    const paths = new Set(targets.map((p) => normalizePath(p.path)))
    const sessions =
      options.mode === 'prune'
        ? []
        : this.sessions(byId)
            .filter((s) => matches(s.cwd))
            .map((s) => classify(s, byId.get(s.id), paths.has(s.cwd)))
    const stale: ImportedThread[] = [],
      protectedImports: Plan['protectedImports'] = []
    if (options.mode !== 'import') {
      const files = this.rolloutFiles(true)
      for (const t of imported) {
        if (!originIdentity(t, this.dirs.codex)) {
          protectedImports.push({ thread: t, reason: 'Unverified provider identity or Codex home' })
          continue
        }
        if (this.originalExists(t, files)) continue
        if (scan.truncated) {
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
    return {
      mode: options.mode,
      targets,
      mixedProjects,
      scanTruncated: !!scan.truncated,
      sessions,
      linkedCount: imported.length,
      stale,
      protectedImports,
      unmatchedProjects,
    }
  }
  snapshot(projectIds?: Set<string>): Snapshot {
    const threads = rows<{
      thread_id: string
      project_id: string
      title: string
      runtime_payload_json: string | null
    }>(
      this.t3,
      `select t.thread_id,t.project_id,t.title,r.runtime_payload_json from orchestration_v2_projection_threads t left join provider_session_runtime r on r.thread_id=t.thread_id where t.deleted_at is null and t.thread_id like 'import:codex:%'`,
    )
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
