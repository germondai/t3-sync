import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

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
export function openReadOnly(path: string): DatabaseSync {
  if (!stat(path)?.isFile())
    throw Error(`Required database unavailable: ${path}. Check the configured data directories.`)
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA query_only=ON;')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
// SQL result types are known at these checked schema boundaries.
export function rows<T>(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): T[] {
  return db.prepare(sql).all(...params) as T[]
}
export function requireSchema(db: DatabaseSync, tables: Record<string, string[]>, label: string) {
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
export function json(value: string | null | undefined): Record<string, unknown> {
  try {
    const decoded = JSON.parse(value || '{}')
    return decoded && typeof decoded === 'object' && !Array.isArray(decoded) ? decoded : {}
  } catch {
    return {}
  }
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
