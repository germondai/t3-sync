export const IMPORT_PREFIX = 'import:codex:'
export const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
export const MAX_FILE_BYTES = 4 * 1024 ** 3

export interface Options {
  mode: 'full' | 'import' | 'prune'
  projects: string[]
  apply: boolean
  json: boolean
  noColor: boolean
  details: boolean
}

export interface SourceIdentity {
  provider: 'codex'
  providerInstanceId: string
  providerSessionId: string
  filePath: string
  size: number
  mtimeMs: number | null
}

export interface ImportedThread {
  threadId: string
  projectId: string
  cwd: string
  title: string
  nativeId: string | null
  sources: SourceIdentity[]
  runs: number
  status: string
}

export interface ProjectCandidate {
  path: string
  title: string
  projectId?: string
  sources: string[]
  threadCount: number
}

export interface ScanResult {
  candidates: ProjectCandidate[]
  truncated?: boolean
}

export interface NativeSession {
  id: string
  title: string
  cwd: string
  file: string
  size: number
  mtimeMs: number
  transcriptCwd?: string
  homeCwd?: boolean
}

export type Classification =
  | 'new'
  | 'refresh'
  | 'unchanged'
  | 'protected'
  | 'limited'
  | 'relocated'
  | 'unassigned'
  | 'outside'
export interface SessionEntry extends NativeSession {
  classification: Classification
  reason?: string
}

export interface Plan {
  mode: Options['mode']
  targets: ProjectCandidate[]
  mixedProjects: ProjectCandidate[]
  scanTruncated: boolean
  sessions: SessionEntry[]
  linkedCount: number
  stale: ImportedThread[]
  protectedImports: { thread: ImportedThread; reason: string }[]
  unmatchedProjects: string[]
}

export interface SnapshotEntry {
  title: string
  history: string
  source: string
}
export type Snapshot = Map<string, SnapshotEntry>
export type SnapshotChanges = Record<'new' | 'updated' | 'metadata' | 'removed', string[]>
export interface ApplyResult {
  changes: SnapshotChanges
  before: number
  after: number
  reportedImports: number
  skipped: number
  errors: string[]
  retained: string[]
}
