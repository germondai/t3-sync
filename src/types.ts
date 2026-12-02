export const IMPORT_PREFIX = 'import:'
export const PROVIDERS = ['codex', 'claudeAgent', 'pi'] as const
export type Provider = (typeof PROVIDERS)[number]
export const providerLabel = (provider: string) =>
  provider === 'codex'
    ? 'Codex'
    : provider === 'claudeAgent'
      ? 'Claude Code'
      : provider === 'pi'
        ? 'Pi'
        : provider
export const sessionKey = (instance: string, id: string) => `${instance}\0${id}`
export const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
export const MAX_FILE_BYTES = 4 * 1024 ** 3

export interface Options {
  mode: 'full' | 'import' | 'prune'
  projects: string[]
  apply: boolean
  json: boolean
  noColor: boolean
  details: boolean
  skipAcp?: boolean
}

export interface SourceIdentity {
  provider: string
  providerInstanceId: string
  providerSessionId: string
  filePath: string
  size: number
  mtimeMs: number | null
  device?: number
}

export interface ImportedThread {
  provider: string
  providerInstanceId: string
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
  provider: Provider
  providerInstanceId: string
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
  providerNotes?: string[]
  acp?: AcpDiscovery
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

export interface AcpProvider {
  instanceId: string
  driver: string
  name: string
  availability: string
  canList: boolean
  canImport: boolean
  agentId?: string
  geminiRoot?: string
}
export interface AcpOwner {
  threadId: string
  projectId: string
  nativeHistoryPending: boolean
}
export interface AcpSession {
  sessionId: string
  cwd: string
  title: string | null
  updatedAt: string | null
  importedThreadId: string | null
  nativeHistoryPending?: boolean
}
export interface AcpPage {
  sessions: AcpSession[]
  nextCursor: string | null
  canLoad: boolean
  canResume: boolean
}
export interface AcpImportInput {
  instanceId: string
  projectId: string
  sessionId: string
  title: string | null
  updatedAt: string | null
}
export interface AcpImportResult {
  threadId: string
  imported: boolean
}
export interface AcpProject {
  projectId: string
  path: string
}
export interface AcpEntry extends AcpSession {
  instanceId: string
  providerName: string
  projectId: string
  projectRoot: string
  classification: 'new' | 'repair' | 'linked' | 'blocked'
}
export interface AcpProviderReport extends AcpProvider {
  projectsScanned: number
  sessionsFound: number
  incomplete: boolean
}
export interface AcpDiscovery {
  providers: AcpProviderReport[]
  sessions: AcpEntry[]
  incomplete: boolean
  outside: number
  notes: string[]
}
