import { closeSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { originIdentity, rolloutId, UUID, within } from './reconcile.ts'
import { normalizePath, openReadOnly, requireSchema, rows, stat, transcriptCwd } from './storage.ts'
import {
  type ImportedThread,
  type NativeSession,
  PROVIDERS,
  type Provider,
  providerLabel,
  sessionKey,
} from './types.ts'

export interface Homes {
  codex: string
  t3: string
  claude?: string
  pi?: string
}
export const homes = (): Homes => ({
  codex: resolve(process.env.CODEX_HOME || join(homedir(), '.codex')),
  t3: resolve(process.env.T3CODE_HOME || join(homedir(), '.t3')),
  claude: resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')),
  pi: resolve(
    process.env.PI_CODING_AGENT_SESSION_DIR ||
      join(process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent'), 'sessions'),
  ),
})

interface Root {
  provider: Provider
  instance: string
  path: string
  cleanupSafe: boolean
}
export type OriginState = 'present' | 'absent' | 'unverified'
export interface ProviderCatalog {
  root: Root
  note?: string
  reset(): void
  sessions(imported: Map<string, ImportedThread>): NativeSession[]
  origin(thread: ImportedThread, fresh?: boolean): OriginState
  close(): void
}

const MAX_FILES = 20000
const MAX_METADATA_BYTES = 64 * 1024 ** 2
const HEAD_BYTES = 256 * 1024
const MAX_HISTORY_INDEX_BYTES = 16 * 1024 ** 2
const MAX_READ_ENTRIES = 40000

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}
function expand(path: string, home = homedir()): string {
  return resolve(path === '~' ? home : path.startsWith('~/') ? join(home, path.slice(2)) : path)
}

/** Match the native scanner's configured roots; only read settings used for locating data. */
export function providerRoots(dirs: Homes): Root[] {
  const file = join(dirs.t3, 'userdata', 'settings.json')
  const settings = stat(file)?.isFile() ? JSON.parse(readFileSync(file, 'utf8')) : {}
  const configured = object(object(settings).providerInstances)
  const defaults: Record<Provider, string | undefined> = {
    codex: dirs.codex,
    claudeAgent: dirs.claude,
    pi: dirs.pi,
  }
  const roots: Root[] = [],
    seen = new Set<string>()
  for (const provider of PROVIDERS) {
    let ambiguous = false
    const instances = Object.entries(configured).filter(([, v]) => object(v).driver === provider)
    if (!Object.hasOwn(configured, provider)) instances.unshift([provider, { driver: provider }])
    instances.sort(([a], [b]) => Number(b === provider) - Number(a === provider))
    for (const [instance, value] of instances) {
      const config = object(value)
      const options = object(config.config)
      const environment = Array.isArray(config.environment) ? config.environment.map(object) : []
      const env = (name: string) => text(environment.findLast((v) => v.name === name)?.value)
      if (config.enabled === false) {
        if (
          text(options.homePath) ||
          text(options.shadowHomePath) ||
          env('CODEX_HOME') ||
          env('CLAUDE_CONFIG_DIR') ||
          env('PI_CODING_AGENT_DIR') ||
          env('PI_CODING_AGENT_SESSION_DIR') ||
          env('HOME') ||
          env('USERPROFILE')
        )
          ambiguous = true
        continue
      }
      let path = defaults[provider]
      if (provider === 'codex') {
        // Shadow homes have a T3-specific layout. Let the native importer handle
        // them; never guess which SQLite database owns an orphan.
        if (text(options.shadowHomePath)) {
          ambiguous = true
          continue
        }
        path = text(options.homePath) || env('CODEX_HOME') || path
      } else if (provider === 'claudeAgent') {
        path = text(options.homePath) || env('CLAUDE_CONFIG_DIR') || path
      } else {
        const home = env(process.platform === 'win32' ? 'USERPROFILE' : 'HOME')
        const agent = env('PI_CODING_AGENT_DIR')
        path =
          env('PI_CODING_AGENT_SESSION_DIR') ||
          (agent
            ? join(expand(agent, home), 'sessions')
            : home
              ? join(home, '.pi', 'agent', 'sessions')
              : path)
        if (path) path = expand(path, home)
      }
      if (!path) continue
      path = expand(path)
      let canonical = path
      try {
        canonical = normalizePath(path)
      } catch {
        ambiguous = true
      }
      const key = `${provider}\0${canonical}`
      if (seen.has(key)) continue
      seen.add(key)
      roots.push({ provider, instance, path, cleanupSafe: instance === provider })
    }
    if (ambiguous || roots.filter((r) => r.provider === provider).length > 1) {
      for (const r of roots.filter((r) => r.provider === provider)) r.cleanupSafe = false
    }
  }
  return roots
}

interface IndexedFiles {
  files: string[]
  complete: boolean
}
/** Don't silently follow symlinked directories or regard a partial scan as deletion evidence. */
function listFiles(root: string): IndexedFiles {
  const files: string[] = [],
    queue = [root]
  let complete = true,
    visited = 0
  while (queue.length) {
    const directory = queue.pop() as string
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (++visited > MAX_READ_ENTRIES || files.length >= MAX_FILES)
        return { files, complete: false }
      const path = join(directory, entry.name)
      if (entry.isSymbolicLink()) {
        complete = false
        continue
      }
      if (entry.isDirectory()) queue.push(path)
      else if (
        entry.isFile() &&
        (entry.name.endsWith('.jsonl') ||
          entry.name.endsWith('.jsonl.zst') ||
          entry.name === 'sessions-index.json')
      )
        files.push(path)
    }
  }
  return { files, complete }
}

function firstRecords(file: string, budget: { remaining: number }): Record<string, unknown>[] {
  const info = stat(file)
  if (!info?.isFile()) throw Error('Transcript unavailable')
  const length = Math.min(info.size, HEAD_BYTES, budget.remaining)
  if (!length) return []
  const fd = openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const read = readSync(fd, buffer, 0, length, 0)
    budget.remaining -= read
    const contents = buffer.subarray(0, read).toString('utf8')
    const lines = contents.split('\n')
    if (read < info.size) lines.pop()
    return lines
      .filter((line) => line.trim())
      .flatMap((line) => {
        try {
          return [object(JSON.parse(line))]
        } catch {
          return []
        }
      })
  } finally {
    closeSync(fd)
  }
}
function sessionTitle(records: Record<string, unknown>[], provider: Provider, id: string): string {
  const named = records
    .map(
      (r) =>
        text(r.customTitle) ||
        text(r.aiTitle) ||
        (r.type === 'session_info' ? text(r.name) : undefined),
    )
    .findLast(Boolean)
  if (named) return named.slice(0, 120)
  for (const r of records) {
    const message = object(r.message)
    if (r.type !== 'user' && message.role !== 'user') continue
    const content = message.content
    const first =
      text(content) ||
      (Array.isArray(content) ? content.map((v) => text(object(v).text)).find(Boolean) : undefined)
    if (first && !first.startsWith('<')) return first.replace(/\s+/g, ' ').slice(0, 100)
  }
  return `${providerLabel(provider)} session ${id.slice(0, 8)}`
}

function fileIdentity(thread: ImportedThread, root: Root): boolean {
  return (
    !!thread.nativeId &&
    thread.provider === root.provider &&
    thread.providerInstanceId === root.instance &&
    thread.threadId === `import:${root.instance}:${thread.nativeId}` &&
    thread.sources.length > 0 &&
    thread.sources.every(
      (s) =>
        s.provider === root.provider &&
        s.providerInstanceId === root.instance &&
        s.providerSessionId === thread.nativeId &&
        within(
          s.filePath,
          root.provider === 'claudeAgent' ? join(root.path, 'projects') : root.path,
        ) &&
        s.filePath.endsWith('.jsonl') &&
        (root.provider !== 'claudeAgent' ||
          (UUID.test(thread.nativeId as string) &&
            basename(s.filePath) === `${thread.nativeId}.jsonl`)),
    )
  )
}

function fileCatalog(root: Root): ProviderCatalog {
  const folder = root.provider === 'claudeAgent' ? join(root.path, 'projects') : root.path
  let cached: ReturnType<typeof collect> | undefined
  let note: string | undefined
  try {
    if (!stat(folder)?.isDirectory()) note = 'Local transcript directory unavailable'
  } catch {
    note = 'Local transcript directory unavailable'
  }
  function collect() {
    if (!stat(folder)?.isDirectory()) throw Error('Transcript directory unavailable')
    const indexed = listFiles(folder)
    const found = new Set<string>(),
      sessions: NativeSession[] = [],
      indexes: string[] = []
    const budget = { remaining: MAX_METADATA_BYTES }
    let complete = indexed.complete
    for (const file of indexed.files) {
      // Claude keeps subagent histories inside the parent session directory.
      // They are not native import candidates, but preserve that parent's ID.
      if (root.provider === 'claudeAgent') {
        const parts = relative(folder, file).split(sep)
        const parent = parts.slice(0, -1).find((part) => UUID.test(part))
        if (parent && parts.includes('subagents') && basename(file).startsWith('agent-')) {
          found.add(parent.toLowerCase())
          continue
        }
      }
      if (basename(file) === 'sessions-index.json') {
        indexes.push(file)
        continue
      }
      if (!file.endsWith('.jsonl')) {
        complete = false
        continue
      }
      if (budget.remaining <= 0) {
        complete = false
        break
      }
      const info = stat(file)
      if (!info?.isFile()) {
        complete = false
        continue
      }
      const records = firstRecords(file, budget)
      const header =
        root.provider === 'pi'
          ? records[0]?.type === 'session'
            ? records[0]
            : undefined
          : records.find((r) => typeof r.sessionId === 'string' && !r.isSidechain)
      const id = text(root.provider === 'pi' ? header?.id : header?.sessionId)
      const cwd =
        text(header?.cwd) ||
        (root.provider === 'claudeAgent'
          ? records.map((r) => text(r.cwd)).find(Boolean)
          : undefined)
      const filename = basename(file, '.jsonl')
      if (UUID.test(filename)) found.add(filename.toLowerCase())
      if (id) found.add(UUID.test(id) ? id.toLowerCase() : id)
      if (root.provider === 'claudeAgent') {
        for (const record of records) {
          const recordedId = text(record.sessionId)
          if (recordedId) found.add(recordedId.toLowerCase())
        }
        if (
          dirname(dirname(file)) === folder &&
          (!UUID.test(filename) || id?.toLowerCase() !== filename.toLowerCase())
        )
          complete = false
      }
      if (!id || !cwd || !isAbsolute(cwd)) {
        // A malformed or renamed transcript could carry an otherwise missing session.
        if (info.size > 0 && !id) complete = false
        continue
      }
      // Native Claude imports are top-level files under a single project directory;
      // recursion is only used to conservatively protect additional copies.
      if (root.provider === 'claudeAgent' && !UUID.test(filename)) continue
      if (root.provider === 'claudeAgent' && dirname(dirname(file)) !== folder) continue
      const normalized = normalizePath(cwd)
      sessions.push({
        provider: root.provider,
        providerInstanceId: root.instance,
        id,
        cwd: normalized,
        homeCwd: normalized === normalizePath(homedir()),
        file,
        size: info.size,
        mtimeMs: info.mtimeMs,
        title: sessionTitle(records, root.provider, id),
      })
    }
    if (!complete) note = 'Local metadata scan incomplete; cleanup is protected'
    return { found, sessions, indexes, complete }
  }
  const scan = (fresh = false) => {
    if (fresh || !cached) cached = collect()
    return cached
  }
  return {
    root,
    get note() {
      return note
    },
    reset() {
      cached = undefined
    },
    sessions(imported) {
      try {
        if (!stat(folder)?.isDirectory()) return []
        const result = scan()
        const byId = new Map<string, NativeSession>()
        for (const s of result.sessions) {
          const prev = byId.get(s.id)
          if (!prev || prev.mtimeMs < s.mtimeMs)
            byId.set(s.id, {
              ...s,
              title: imported.get(sessionKey(root.instance, s.id))?.title || s.title,
            })
        }
        return [...byId.values()]
      } catch {
        note = 'Local metadata could not be read; cleanup is protected'
        return []
      }
    },
    origin(thread, fresh) {
      if (!fileIdentity(thread, root)) return 'unverified'
      try {
        if (thread.sources.some((s) => stat(s.filePath))) return 'present'
        const result = scan(fresh)
        const id = thread.nativeId as string
        if (result.found.has(UUID.test(id) ? id.toLowerCase() : id)) return 'present'
        if (!result.complete) return 'unverified'
        const device = stat(folder)?.dev
        if (
          device === undefined ||
          thread.sources.some((s) => s.device !== undefined && s.device !== device)
        )
          return 'unverified'
        // An entirely empty Pi directory could be a disconnected mount or changed store.
        if (root.provider === 'pi' && result.sessions.length === 0) return 'unverified'
        if (root.provider === 'claudeAgent') {
          // Claude retains session identity in its history and optional project indexes.
          const history = join(root.path, 'history.jsonl')
          if (!stat(history)?.isFile()) return 'unverified'
          let remaining = MAX_HISTORY_INDEX_BYTES
          for (const file of [history, ...result.indexes]) {
            const info = stat(file)
            if (!info?.isFile() || info.size > remaining) return 'unverified'
            remaining -= info.size
            if (readFileSync(file, 'utf8').toLowerCase().includes(id.toLowerCase()))
              return 'present'
          }
        }
        // Pi's session files are its native store. A complete scan of the
        // configured root must corroborate the missing recorded path and ID.
        return 'absent'
      } catch {
        return 'unverified'
      }
    },
    close() {},
  }
}

function codexCatalog(root: Root): ProviderCatalog {
  let state: DatabaseSync | undefined, history: DatabaseSync | undefined, note: string | undefined
  try {
    state = openReadOnly(join(root.path, 'state_5.sqlite'))
    requireSchema(
      state,
      {
        threads: ['id', 'cwd', 'name', 'title', 'rollout_path', 'source', 'archived', 'agent_path'],
      },
      'Codex',
    )
    if (!stat(join(root.path, 'sessions'))?.isDirectory()) throw Error('Missing Codex sessions')
  } catch {
    state?.close()
    state = undefined
    note = 'Local Codex index unavailable; cleanup is protected'
  }
  if (state) {
    try {
      history = openReadOnly(join(root.path, 'thread_history_1.sqlite'))
      requireSchema(
        history,
        {
          thread_turns: ['thread_id'],
          thread_items: ['thread_id'],
          thread_history_projection_state: ['thread_id'],
        },
        'Codex history',
      )
    } catch {
      history?.close()
      history = undefined
      note = 'Codex history index unavailable; cleanup is protected'
    }
  }
  let cached: { byId: Map<string, string[]>; complete: boolean } | undefined
  function files(includeArchived: boolean) {
    const byId = new Map<string, string[]>()
    let complete = true
    for (const sub of includeArchived ? ['sessions', 'archived_sessions'] : ['sessions']) {
      const folder = join(root.path, sub)
      const info = stat(folder)
      if (!info && sub === 'archived_sessions') continue
      if (!info?.isDirectory()) throw Error('Missing Codex session directory')
      const listing = listFiles(folder)
      complete &&= listing.complete
      for (const file of listing.files) {
        const id = rolloutId(file)
        if (id) byId.set(id.toLowerCase(), [...(byId.get(id.toLowerCase()) || []), file])
      }
    }
    return { byId, complete }
  }
  return {
    root,
    get note() {
      return note
    },
    reset() {
      cached = undefined
    },
    sessions(imported) {
      if (!state) return []
      try {
        const index = files(false)
        if (!index.complete) note = 'Local Codex file scan incomplete; cleanup is protected'
        const records = rows<{ id: string; cwd: string; title: string; rollout_path: string }>(
          state,
          "select id,cwd,coalesce(nullif(name,''),title) as title,rollout_path from threads where archived=0 and agent_path is null and source in ('cli','vscode')",
        )
        return records.flatMap((r) => {
          if (!r.title || !r.cwd) return []
          let file = r.rollout_path,
            info = stat(file)
          if (!info?.isFile()) {
            const found = (index.byId.get(r.id.toLowerCase()) || [])
              .flatMap((file) => {
                const info = stat(file)
                return info?.isFile() ? [{ file, info }] : []
              })
              .sort((a, b) => b.info.mtimeMs - a.info.mtimeMs)[0]
            if (!found) return []
            file = found.file
            info = found.info
          }
          const cwd = normalizePath(r.cwd)
          return [
            {
              provider: root.provider,
              providerInstanceId: root.instance,
              id: r.id,
              title: r.title,
              cwd,
              homeCwd: cwd === normalizePath(homedir()),
              file,
              size: info.size,
              mtimeMs: info.mtimeMs,
              transcriptCwd:
                imported.has(sessionKey(root.instance, r.id)) || !within(file, root.path)
                  ? undefined
                  : transcriptCwd(file),
            },
          ]
        })
      } catch {
        note = 'Local Codex index could not be read; cleanup is protected'
        return []
      }
    },
    origin(thread, fresh) {
      const id = originIdentity(thread, root.path, root.instance)
      if (!id || !state || !history) return 'unverified'
      try {
        if (state.prepare('select 1 from threads where id=?').get(id)) return 'present'
        for (const table of ['thread_turns', 'thread_items', 'thread_history_projection_state'])
          if (history.prepare(`select 1 from ${table} where thread_id=? limit 1`).get(id))
            return 'present'
        if (thread.sources.some((s) => stat(s.filePath))) return 'present'
        if (fresh || !cached) cached = files(true)
        if (cached.byId.has(id.toLowerCase())) return 'present'
        const device = stat(root.path)?.dev
        if (
          device === undefined ||
          thread.sources.some((s) => s.device !== undefined && s.device !== device)
        )
          return 'unverified'
        return cached.complete ? 'absent' : 'unverified'
      } catch {
        return 'unverified'
      }
    },
    close() {
      state?.close()
      history?.close()
    },
  }
}

export function catalogs(dirs: Homes): ProviderCatalog[] {
  return providerRoots(dirs).map((root) =>
    root.provider === 'codex' ? codexCatalog(root) : fileCatalog(root),
  )
}
