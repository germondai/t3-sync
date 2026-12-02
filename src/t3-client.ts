import { spawnSync } from 'node:child_process'
import { runtimeOrigin } from './inventory.ts'
import type { ScanResult } from './types.ts'

interface Pending {
  method: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}
export interface ImportResult {
  importedCount: number
  skippedCount: number
}
export interface SyncClient {
  importProject(projectId: string, path: string): Promise<ImportResult>
  createProject(path: string): void
  threadStatus(threadId: string): unknown
  deleteThread(threadId: string): Promise<void>
}

export class T3Client implements SyncClient {
  private sessionId?: string
  private ws?: WebSocket
  private sequence = 0
  private pending = new Map<string, Pending>()
  readonly t3Home: string
  constructor(t3Home: string) {
    this.t3Home = t3Home
  }
  private cli(args: string[]): string {
    const result = spawnSync('t3', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, T3CODE_HOME: this.t3Home },
    })
    if (result.status !== 0)
      throw Error(
        `T3 CLI failed: ${args.slice(0, 2).join(' ')}. Check that T3 is running and compatible.`,
      )
    return result.stdout.trim()
  }
  async open(write: boolean): Promise<void> {
    const origin = runtimeOrigin(this.t3Home)
    const scopes = [
      '--scope',
      'orchestration:read',
      ...(write ? ['--scope', 'orchestration:operate'] : []),
    ]
    try {
      const issued = JSON.parse(
        this.cli([
          'auth',
          'session',
          'issue',
          ...scopes,
          '--ttl',
          '20m',
          '--label',
          'Local t3-sync',
          '--json',
        ]),
      )
      if (typeof issued.sessionId !== 'string')
        throw Error('Unsupported T3 authentication response.')
      this.sessionId = issued.sessionId
      if (typeof issued.token !== 'string') throw Error('Unsupported T3 authentication response.')
      const response = await fetch(`${origin}/api/auth/websocket-ticket`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${issued.token}` },
      })
      if (!response.ok) throw Error(`T3 authentication failed (${response.status}).`)
      const data = (await response.json()) as Record<string, unknown>
      const ticket = data.ticket ?? data.token ?? data.wsTicket
      if (typeof ticket !== 'string') throw Error('Unsupported T3 ticket response.')
      const url = new URL(`${origin.replace(/^http/, 'ws')}/ws`)
      url.searchParams.set('orchestrationProtocol', '2')
      url.searchParams.set('wsTicket', ticket)
      const ws = new WebSocket(url)
      this.ws = ws
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('T3 connection timed out.')), 10_000)
        ws.onopen = () => {
          clearTimeout(timer)
          resolve()
        }
        ws.onerror = () => {
          clearTimeout(timer)
          reject(Error('Could not connect to T3.'))
        }
      })
      ws.onmessage = (event) => {
        try {
          const decoded = JSON.parse(String(event.data))
          for (const msg of Array.isArray(decoded) ? decoded : [decoded]) {
            if (msg._tag === 'Ping') {
              ws.send(JSON.stringify({ _tag: 'Pong' }))
              continue
            }
            if (msg._tag !== 'Exit') continue
            const call = this.pending.get(msg.requestId)
            if (!call) continue
            clearTimeout(call.timer)
            this.pending.delete(msg.requestId)
            if (msg.exit?._tag === 'Success') call.resolve(msg.exit.value)
            else call.reject(Error(`${call.method} failed on T3.`))
          }
        } catch {
          this.failPending('Unrecognized T3 RPC response.')
          ws.close()
        }
      }
      ws.onclose = () => this.failPending('T3 connection closed.')
    } catch (error) {
      this.close()
      throw error
    }
  }
  private failPending(message: string) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(Error(message))
    }
    this.pending.clear()
  }
  close() {
    this.failPending('Connection closed.')
    this.ws?.close()
    this.ws = undefined
    if (this.sessionId) {
      try {
        this.cli(['auth', 'session', 'revoke', this.sessionId])
      } catch {
        console.error('Temporary T3 authentication session will expire automatically.')
      }
      this.sessionId = undefined
    }
  }
  private rpc(method: string, payload: unknown): Promise<unknown> {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(Error('T3 is disconnected.'))
    return new Promise((resolve, reject) => {
      const id = String(++this.sequence)
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(Error(`${method} timed out. Result is uncertain; run status before retrying.`))
        ws.close()
      }, 240_000)
      this.pending.set(id, { method, resolve, reject, timer })
      try {
        ws.send(JSON.stringify({ _tag: 'Request', id, tag: method, payload, headers: [] }))
      } catch {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(Error('Could not send T3 request.'))
      }
    })
  }
  async scan(): Promise<ScanResult> {
    const result = (await this.rpc('agentSessions.scan', {})) as ScanResult
    if (
      !result ||
      !Array.isArray(result.candidates) ||
      !result.candidates.every(
        (c) =>
          typeof c.path === 'string' &&
          typeof c.title === 'string' &&
          Array.isArray(c.sources) &&
          c.sources.every((s) => typeof s === 'string'),
      )
    )
      throw Error('Unsupported T3 scan response.')
    return result
  }
  async importProject(projectId: string, path: string): Promise<ImportResult> {
    const result = (await this.rpc('agentSessions.import', {
      projectId,
      expectedWorkspaceRoot: path,
    })) as ImportResult
    if (
      !result ||
      !Number.isInteger(result.importedCount) ||
      !Number.isInteger(result.skippedCount) ||
      result.importedCount < 0 ||
      result.skippedCount < 0
    )
      throw Error('Unsupported T3 import response.')
    return result
  }
  createProject(path: string) {
    this.cli(['project', 'add', path])
  }
  threadStatus(id: string): unknown {
    return JSON.parse(this.cli(['thread', 'show', '--messages', '0', '--json', id])).thread
  }
  async deleteThread(id: string) {
    await this.rpc('orchestration.dispatchCommand', {
      type: 'thread.delete',
      commandId: crypto.randomUUID(),
      threadId: id,
    })
  }
}
