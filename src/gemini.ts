import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { json, normalizePath, stat } from './storage.ts'
import type { AcpOwner, AcpSession } from './types.ts'

const HEAD_LIMIT = 256 * 1024
const TOTAL_LIMIT = 32 * 1024 ** 2
const FILE_LIMIT = 512
const DIRECTORY_LIMIT = 1000
const hash = (path: string) => createHash('sha256').update(path).digest('hex')

function smallFile(path: string, max: number): string | undefined {
  if (!stat(path)?.isFile()) return
  const info = lstatSync(path)
  if (info.isSymbolicLink() || info.size > max)
    throw Error('Gemini metadata exceeds safe scan bounds.')
  return readFileSync(path, 'utf8')
}
function slug(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '.' &&
    value !== '..' &&
    basename(value) === value &&
    /^[a-zA-Z0-9._-]+$/.test(value)
  )
}
function sameRoot(a: string, b: string) {
  return isAbsolute(a) && normalizePath(a) === normalizePath(b)
}
function metadata(file: string, budget: { remaining: number }) {
  const info = lstatSync(file)
  const bytes = Math.min(info.size, HEAD_LIMIT, budget.remaining)
  if (!bytes || !info.isFile()) return {}
  const fd = openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const read = readSync(fd, buffer, 0, bytes, 0)
    budget.remaining -= read
    const head = buffer.subarray(0, read).toString('utf8')
    if (file.endsWith('.jsonl')) {
      const end = head.indexOf('\n')
      return end >= 0 || read === info.size ? json(end >= 0 ? head.slice(0, end) : head) : {}
    }
    // Legacy recordings are single JSON objects. Parse only their metadata
    // prefix when the message array does not fit in the bounded read.
    if (read === info.size) return json(head)
    const messages = /"messages"\s*:\s*\[/.exec(head)
    if (!messages) return {}
    return json(`${head.slice(0, messages.index).replace(/,\s*$/, '')}}`)
  } finally {
    closeSync(fd)
  }
}

/**
 * Gemini CLI exposes ACP loadSession but not necessarily session/list.
 * Only use its own project registry/ownership markers and session metadata,
 * and confirm the project hash. Read bounded prefixes without launching the agent.
 */
export function listGeminiSessions(
  root: string,
  project: string,
  owner: (id: string) => AcpOwner | null,
) {
  const sessions: AcpSession[] = []
  let complete = true
  try {
    const tmp = join(root, 'tmp')
    if (!stat(tmp)?.isDirectory()) return { sessions, complete: false, canImport: true }
    const canonical = normalizePath(project)
    const hashes = new Set([hash(project), hash(canonical)])
    const names = new Set<string>(hashes)
    const registry = json(smallFile(join(root, 'projects.json'), 1024 ** 2))
    if (registry.projects && typeof registry.projects === 'object') {
      for (const [path, id] of Object.entries(registry.projects)) {
        if (slug(id) && sameRoot(path, project)) names.add(id)
      }
    }
    // Ownership markers are written by Gemini and can recover its short-id mapping.
    let directories = 0
    if (names.size === hashes.size)
      for (const entry of readdirSync(tmp, { withFileTypes: true })) {
        if (++directories > DIRECTORY_LIMIT) {
          complete = false
          break
        }
        if (!entry.isDirectory() || !slug(entry.name)) continue
        const marker = smallFile(join(tmp, entry.name, '.project_root'), 8192)?.trim()
        if (marker && sameRoot(marker, project)) names.add(entry.name)
      }
    const budget = { remaining: TOTAL_LIMIT }
    let files = 0
    const seen = new Set<string>()
    for (const name of names) {
      const dir = join(tmp, name)
      if (!stat(dir)?.isDirectory() || lstatSync(dir).isSymbolicLink()) continue
      const marker = smallFile(join(dir, '.project_root'), 8192)?.trim()
      if (marker && !sameRoot(marker, project)) {
        complete = false
        continue
      }
      const chats = join(dir, 'chats')
      if (!stat(chats)?.isDirectory() || lstatSync(chats).isSymbolicLink()) continue
      for (const entry of readdirSync(chats, { withFileTypes: true })) {
        if (!entry.isFile() || !/^session-.*\.jsonl?$/.test(entry.name)) continue
        if (++files > FILE_LIMIT || budget.remaining <= 0) {
          complete = false
          break
        }
        const file = join(chats, entry.name),
          m = metadata(file, budget)
        if (m.kind === 'subagent') continue
        const id = m.sessionId
        if (
          typeof id !== 'string' ||
          !/^[a-zA-Z0-9_-]{1,1024}$/.test(id) ||
          typeof m.projectHash !== 'string' ||
          !hashes.has(m.projectHash)
        ) {
          complete = false
          continue
        }
        if (seen.has(id)) {
          complete = false
          continue
        }
        seen.add(id)
        const linked = owner(id)
        sessions.push({
          sessionId: id,
          cwd: project,
          title:
            typeof m.summary === 'string' && m.summary.trim()
              ? m.summary.trim().slice(0, 1024)
              : `Gemini session ${id.slice(0, 8)}`,
          updatedAt: new Date(lstatSync(file).mtimeMs).toISOString(),
          importedThreadId: linked?.threadId ?? null,
          nativeHistoryPending: linked?.nativeHistoryPending ?? false,
        })
      }
    }
    // A duplicate or unreadable file can make the identity ambiguous. Do not
    // schedule writes from partial local metadata.
    return { sessions: complete ? sessions : [], complete, canImport: true }
  } catch {
    return { sessions: [], complete: false, canImport: true }
  }
}
