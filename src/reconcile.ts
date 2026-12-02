import { isAbsolute, relative, resolve } from 'node:path'
import {
  IMPORT_PREFIX,
  type ImportedThread,
  MAX_AGE_MS,
  MAX_FILE_BYTES,
  type NativeSession,
  type SessionEntry,
  type Snapshot,
  type SnapshotChanges,
} from './types.ts'

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ROLLOUT =
  /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\.jsonl(?:\.zst)?$/i

export function rolloutId(path: string): string | undefined {
  return path.match(ROLLOUT)?.[1]
}

export function within(path: string, root: string): boolean {
  if (!isAbsolute(path)) return false
  const rel = relative(resolve(root), resolve(path))
  return (
    rel !== '' &&
    rel !== '..' &&
    !rel.startsWith('../') &&
    !rel.startsWith('..\\') &&
    !isAbsolute(rel)
  )
}

export function originIdentity(
  thread: ImportedThread,
  codexHome: string,
  instance = 'codex',
): string | undefined {
  const id = thread.nativeId
  if (
    !id ||
    !UUID.test(id) ||
    thread.provider !== 'codex' ||
    thread.providerInstanceId !== instance ||
    thread.threadId !== `${IMPORT_PREFIX}${instance}:${id}` ||
    !thread.sources.length
  )
    return
  if (
    !thread.sources.every(
      (source) =>
        source.provider === 'codex' &&
        source.providerInstanceId === instance &&
        source.providerSessionId === id &&
        rolloutId(source.filePath) === id &&
        (within(source.filePath, resolve(codexHome, 'sessions')) ||
          within(source.filePath, resolve(codexHome, 'archived_sessions'))),
    )
  )
    return
  return id
}

export function canPrune(thread: ImportedThread): boolean {
  return thread.runs === 0 && thread.status === 'stopped'
}

export function liveCanPrune(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  const background = row.pendingBackgroundTasks
  return (
    row.status === 'idle' &&
    row.runCount === 0 &&
    row.activeRunId === null &&
    row.pendingRequestCount === 0 &&
    (background === 0 || (Array.isArray(background) && background.length === 0))
  )
}

export function classify(
  session: NativeSession,
  existing: ImportedThread | undefined,
  inProject: boolean,
  now = Date.now(),
): SessionEntry {
  const label = (
    classification: SessionEntry['classification'],
    reason?: string,
  ): SessionEntry => ({ ...session, classification, reason })
  const source = existing?.sources.find(
    (s) =>
      s.filePath === session.file &&
      s.providerSessionId === session.id &&
      s.provider === session.provider &&
      s.providerInstanceId === session.providerInstanceId,
  )
  const unchanged =
    source &&
    source.size === session.size &&
    source.mtimeMs !== null &&
    Math.abs(source.mtimeMs - session.mtimeMs) <= 10
  if (unchanged) return label('unchanged')
  if (existing && existing.runs > 0) return label('protected', 'T3 has its own runs')
  if (!inProject)
    return session.homeCwd
      ? label(
          'unassigned',
          'T3 excludes the home directory; No project uses managed scratch folders',
        )
      : label('outside', 'Not in scanned project roots')
  if (session.size > MAX_FILE_BYTES) return label('limited', 'Over 4 GiB')
  if (session.mtimeMs < now - MAX_AGE_MS) return label('limited', 'Older than 30 days')
  if (!existing && session.transcriptCwd && session.transcriptCwd !== session.cwd)
    return label('relocated', `Original transcript cwd: ${session.transcriptCwd}`)
  return label(existing ? 'refresh' : 'new')
}

export function diffSnapshots(before: Snapshot, after: Snapshot): SnapshotChanges {
  const groups: SnapshotChanges = { new: [], updated: [], metadata: [], removed: [] }
  for (const [id, row] of after) {
    const old = before.get(id)
    if (!old) groups.new.push(row.title)
    else if (old.history !== row.history) groups.updated.push(row.title)
    else if (old.source !== row.source) groups.metadata.push(row.title)
  }
  for (const [id, row] of before) if (!after.has(id)) groups.removed.push(row.title)
  return groups
}
