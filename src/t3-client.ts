import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { runtimeOrigin } from './inventory.ts'
import { t3Command } from './t3-command.ts'
import type { AcpImportInput, AcpImportResult, AcpPage, AcpProvider, ScanResult } from './types.ts'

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
  providerCapabilities?(): Promise<AcpProvider[]>
  listAcpSessions?(instanceId: string, projectId: string, cursor?: string): Promise<AcpPage>
  importAcpSession?(input: AcpImportInput): Promise<AcpImportResult>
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
    const spec = t3Command()
    if (!spec) throw Error('T3 CLI is not on PATH. Install the standalone T3 CLI and retry.')
    const result = spawnSync(spec.command, [...spec.args, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...spec.env, T3CODE_HOME: this.t3Home },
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
  private rpc(method: string, payload: unknown, timeout = 240_000): Promise<unknown> {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(Error('T3 is disconnected.'))
    return new Promise((resolve, reject) => {
      const id = String(++this.sequence)
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(Error(`${method} timed out. Result is uncertain; run status before retrying.`))
        ws.close()
      }, timeout)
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
          c.sources.every((s) => typeof s === 'string' && s.length > 0) &&
          Number.isInteger(c.threadCount) &&
          c.threadCount >= 0 &&
          (c.projectId === undefined || typeof c.projectId === 'string'),
      )
    )
      throw Error('Unsupported T3 scan response.')
    return result
  }
  async providerCapabilities(): Promise<AcpProvider[]> {
    const result = (await this.rpc('server.getConfig', {}, 20_000)) as {
      providers?: unknown[]
      settings?: { providerInstances?: Record<string, unknown> }
    }
    if (!Array.isArray(result?.providers)) throw Error('Provider capabilities unavailable.')
    return result.providers.flatMap((value) => {
      if (!value || typeof value !== 'object') return []
      const p = value as Record<string, unknown>
      const driver = typeof p.driver === 'string' ? p.driver : p.driverKind
      if (typeof p.instanceId !== 'string' || typeof driver !== 'string') return []
      const capability =
        p.nativeSessions && typeof p.nativeSessions === 'object'
          ? (p.nativeSessions as Record<string, unknown>)
          : {}
      const instance = result.settings?.providerInstances?.[p.instanceId] as
        | { config?: { agentId?: unknown }; environment?: unknown[] }
        | undefined
      const agentId =
        typeof instance?.config?.agentId === 'string' ? instance.config.agentId : undefined
      // Gemini's official ACP agent supports loadSession but often not session/list.
      // Read only its configured storage home, never credential values.
      let geminiRoot: string | undefined
      if (driver === 'acpRegistry' && (agentId === 'gemini' || agentId === 'gemini-cli')) {
        const environment = Array.isArray(instance?.environment) ? instance.environment : []
        const env = (name: string) => {
          const item = environment.findLast(
            (v) => v && typeof v === 'object' && (v as { name?: unknown }).name === name,
          ) as { value?: unknown } | undefined
          return item ? (typeof item.value === 'string' ? item.value : null) : undefined
        }
        const home =
          env('GEMINI_CLI_HOME') ??
          process.env.GEMINI_CLI_HOME ??
          env(process.platform === 'win32' ? 'USERPROFILE' : 'HOME') ??
          homedir()
        const sandbox = env('SANDBOX') ?? process.env.SANDBOX
        if (
          home &&
          isAbsolute(home) &&
          env('GEMINI_CLI_HOME') !== null &&
          env(process.platform === 'win32' ? 'USERPROFILE' : 'HOME') !== null &&
          env('SANDBOX') !== null
        )
          geminiRoot = join(
            home,
            ...(sandbox === 'sandbox-exec' ? ['.cache', '.gemini'] : ['.gemini']),
          )
      }
      return [
        {
          instanceId: p.instanceId,
          driver,
          name: typeof p.displayName === 'string' ? p.displayName : p.instanceId,
          availability:
            typeof p.availability === 'string'
              ? p.availability
              : typeof p.status === 'string'
                ? p.status
                : 'unknown',
          canList: capability.canList === true,
          canImport: capability.canLoad === true || capability.canResume === true,
          ...(agentId ? { agentId } : {}),
          ...(geminiRoot ? { geminiRoot } : {}),
        },
      ]
    })
  }
  async listAcpSessions(instanceId: string, projectId: string, cursor?: string): Promise<AcpPage> {
    const result = (await this.rpc(
      'server.listAcpRegistrySessions',
      {
        instanceId,
        projectId,
        ...(cursor === undefined ? {} : { cursor }),
      },
      30_000,
    )) as AcpPage
    const nullableString = (value: unknown) => value === null || typeof value === 'string'
    if (
      !result ||
      !Array.isArray(result.sessions) ||
      result.sessions.length > 256 ||
      !nullableString(result.nextCursor) ||
      typeof result.canLoad !== 'boolean' ||
      typeof result.canResume !== 'boolean' ||
      !result.sessions.every(
        (s) =>
          s &&
          typeof s.sessionId === 'string' &&
          s.sessionId.length > 0 &&
          s.sessionId.length <= 1024 &&
          typeof s.cwd === 'string' &&
          s.cwd.length > 0 &&
          s.cwd.length <= 4096 &&
          nullableString(s.title) &&
          nullableString(s.updatedAt) &&
          nullableString(s.importedThreadId) &&
          (s.nativeHistoryPending === undefined || typeof s.nativeHistoryPending === 'boolean'),
      )
    ) {
      throw Error('Unsupported ACP session list response.')
    }
    return result
  }
  async importAcpSession(input: AcpImportInput): Promise<AcpImportResult> {
    const result = (await this.rpc('server.importAcpRegistrySession', input)) as AcpImportResult
    if (
      !result ||
      typeof result.threadId !== 'string' ||
      !result.threadId ||
      typeof result.imported !== 'boolean'
    )
      throw Error('Unsupported ACP import response.')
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
