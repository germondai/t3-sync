import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, test } from 'node:test'
import { discoverAcp } from '../src/acp.ts'
import { Inventory, runtimeOrigin } from '../src/inventory.ts'
import { applyPlan } from '../src/sync.ts'
import type { SyncClient } from '../src/t3-client.ts'
import type { AcpProvider, AcpSession, Options, Plan, Provider } from '../src/types.ts'

const id = '00000000-0000-4000-8000-000000000001'
const tid = `import:codex:${id}`
const options: Options = {
  mode: 'prune',
  projects: [],
  apply: false,
  json: false,
  noColor: true,
  details: false,
}
let root: string,
  codex: DatabaseSync,
  history: DatabaseSync,
  t3: DatabaseSync,
  inv: Inventory,
  source: string,
  project: string
let deletes: string[]
const makePlan = () => inv.plan(options, { candidates: [] })
const client: SyncClient = {
  async importProject() {
    return { importedCount: 0, skippedCount: 0 }
  },
  createProject() {},
  threadStatus() {
    return {
      status: 'idle',
      runCount: 0,
      activeRunId: null,
      pendingRequestCount: 0,
      pendingBackgroundTasks: [],
    }
  },
  async deleteThread(id) {
    deletes.push(id)
    t3.prepare('update orchestration_v2_projection_threads set deleted_at=? where thread_id=?').run(
      'fixture-delete',
      id,
    )
  },
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 't3-sync-test-'))
  const ch = join(root, 'codex'),
    th = join(root, 't3')
  project = join(root, 'project')
  mkdirSync(join(ch, 'sessions'), { recursive: true })
  mkdirSync(join(ch, 'archived_sessions'))
  mkdirSync(join(th, 'userdata'), { recursive: true })
  mkdirSync(project)
  source = join(ch, 'sessions', `rollout-2026-01-01-${id}.jsonl`)
  codex = new DatabaseSync(join(ch, 'state_5.sqlite'))
  codex.exec(
    'create table threads(id text,cwd text,name text,title text,rollout_path text,source text,archived int,agent_path text)',
  )
  history = new DatabaseSync(join(ch, 'thread_history_1.sqlite'))
  history.exec(
    'create table thread_turns(thread_id text);create table thread_items(thread_id text);create table thread_history_projection_state(thread_id text)',
  )
  t3 = new DatabaseSync(join(th, 'userdata', 'statev2.sqlite'))
  t3.exec(`create table orchestration_v2_projection_threads(thread_id text,project_id text,title text,deleted_at text);
    create table orchestration_v2_projection_runs(thread_id text);
    create table orchestration_v2_projection_messages(thread_id text,message_id text,payload_json text);
    create table provider_session_runtime(thread_id text,resume_cursor_json text,runtime_payload_json text,status text,provider_name text);
    create table projection_projects(project_id text,workspace_root text,deleted_at text);`)
  t3.prepare('insert into projection_projects values(?,?,null)').run('p', project)
  t3.prepare('insert into orchestration_v2_projection_threads values(?,?,?,null)').run(
    tid,
    'p',
    'Fixture thread',
  )
  t3.prepare('insert into provider_session_runtime values(?,?,?,?,?)').run(
    tid,
    JSON.stringify({ threadId: id }),
    JSON.stringify({
      importedTranscripts: [
        {
          provider: 'codex',
          providerInstanceId: 'codex',
          providerSessionId: id,
          filePath: source,
          size: 100,
          mtimeMs: 1,
        },
      ],
    }),
    'stopped',
    'codex',
  )
  t3.prepare('insert into orchestration_v2_projection_messages values(?,?,?)').run(
    tid,
    'm',
    '{"text":"synthetic"}',
  )
  inv = new Inventory({ codex: ch, t3: th })
  deletes = []
})
afterEach(() => {
  inv?.close()
  codex?.close()
  history?.close()
  t3?.close()
  rmSync(root, { recursive: true, force: true })
})

test('verified orphan can be pruned through backend only; rerun is a no-op', async () => {
  const plan = makePlan()
  assert.equal(plan.stale.length, 1)
  assert.throws(() => inv.t3.exec('delete from orchestration_v2_projection_threads'))
  inv.t3.exec('PRAGMA query_only=OFF')
  try {
    assert.throws(() => inv.t3.exec('delete from orchestration_v2_projection_threads'))
  } finally {
    inv.t3.exec('PRAGMA query_only=ON')
  }
  const result = await applyPlan(inv, client, plan)
  assert.deepEqual(deletes, [tid])
  assert.deepEqual(result.changes.removed, ['Fixture thread'])
  assert.deepEqual(result.errors, [])
  assert.equal(makePlan().stale.length, 0)
})
test('index, paginated history or a compressed segmented file independently protects original', () => {
  codex
    .prepare('insert into threads values(?,?,?,?,?,?,?,null)')
    .run(id, project, 'Fixture', 'Fixture', source, 'cli', 0)
  assert.equal(makePlan().stale.length, 0)
  codex.exec('delete from threads')
  history.prepare('insert into thread_history_projection_state values(?)').run(id)
  assert.equal(makePlan().stale.length, 0)
  history.exec('delete from thread_history_projection_state')
  writeFileSync(
    join(
      inv.dirs.codex,
      'archived_sessions',
      `rollout-2026-01-01-${id}_00000000-0000-4000-8000-000000000002.jsonl.zst`,
    ),
    'fixture',
  )
  assert.equal(makePlan().stale.length, 0)
})
test('retains local T3 work and incomplete scans', () => {
  t3.prepare('insert into orchestration_v2_projection_runs values(?)').run(tid)
  assert.equal(makePlan().stale.length, 0)
  assert.equal(makePlan().protectedImports.length, 1)
  t3.exec('delete from orchestration_v2_projection_runs')
  assert.equal(inv.plan(options, { candidates: [], truncated: true }).stale.length, 0)
})
test('revalidates original that reappears after preview', async () => {
  const plan = makePlan()
  writeFileSync(source, 'fixture')
  const result = await applyPlan(inv, client, plan)
  assert.equal(deletes.length, 0)
  assert.equal(result.retained.length, 1)
})
test('revalidates live run and never prunes after incomplete import', async () => {
  const plan = makePlan()
  await applyPlan(inv, { ...client, threadStatus: () => ({ status: 'running' }) }, plan)
  assert.equal(deletes.length, 0)
  const failed: Plan = {
    ...plan,
    targets: [
      { path: project, title: 'fixture', projectId: 'p', sources: ['codex'], threadCount: 1 },
    ],
  }
  const result = await applyPlan(
    inv,
    {
      ...client,
      importProject: async () => {
        throw Error('fixture RPC failure')
      },
    },
    failed,
  )
  assert.equal(deletes.length, 0)
  assert.equal(result.errors.length, 1)
})
test('previews only requested project and import-only never plans deletion', () => {
  assert.equal(
    inv.plan({ ...options, projects: [join(root, 'other')] }, { candidates: [] }).stale.length,
    0,
  )
  assert.equal(inv.plan({ ...options, mode: 'import' }, { candidates: [] }).stale.length, 0)
})

const providerId = '00000000-0000-4000-8000-000000000020'
function providerFixture(
  provider: 'claudeAgent' | 'pi',
  exists = true,
  instance: string = provider,
) {
  const base = join(root, provider)
  const dir =
    provider === 'claudeAgent'
      ? join(base, 'projects', 'fixture-project')
      : join(base, 'sessions', 'fixture-project')
  mkdirSync(dir, { recursive: true })
  if (provider === 'claudeAgent') writeFileSync(join(base, 'history.jsonl'), '')
  const file = join(
    dir,
    provider === 'claudeAgent' ? `${providerId}.jsonl` : `2026-12-02_${providerId}.jsonl`,
  )
  const record =
    provider === 'claudeAgent'
      ? {
          type: 'user',
          sessionId: providerId,
          cwd: project,
          message: { role: 'user', content: 'Claude fixture' },
        }
      : { type: 'session', id: providerId, cwd: project }
  if (exists) writeFileSync(file, `${JSON.stringify(record)}\n`)
  if (provider === 'pi' && !exists) {
    // A second valid session confirms this is a populated native store.
    writeFileSync(
      join(dir, 'other.jsonl'),
      `${JSON.stringify({ type: 'session', id: 'another-session', cwd: project })}\n`,
    )
  }
  return { base, file, record, instance }
}
function addProviderImport(
  provider: Provider | string,
  fixture: ReturnType<typeof providerFixture>,
) {
  const threadId = `import:${fixture.instance}:${providerId}`
  const cursor =
    provider === 'claudeAgent'
      ? { threadId, resume: providerId }
      : provider === 'pi'
        ? { threadId: fixture.file }
        : { threadId: providerId }
  let size = 1,
    mtimeMs = 0
  try {
    const info = statSync(fixture.file)
    size = info.size
    mtimeMs = info.mtimeMs
  } catch {}
  t3.prepare('insert into orchestration_v2_projection_threads values(?,?,?,null)').run(
    threadId,
    'p',
    `${provider} imported fixture`,
  )
  t3.prepare('insert into provider_session_runtime values(?,?,?,?,?)').run(
    threadId,
    JSON.stringify(cursor),
    JSON.stringify({
      importedTranscripts: [
        {
          provider,
          providerInstanceId: fixture.instance,
          providerSessionId: providerId,
          filePath: fixture.file,
          size,
          mtimeMs,
        },
      ],
    }),
    'stopped',
    provider,
  )
  t3.prepare('insert into orchestration_v2_projection_messages values(?,?,?)').run(
    threadId,
    'm',
    '{"text":"fixture"}',
  )
  return threadId
}
function switchProviders(
  claude: ReturnType<typeof providerFixture>,
  pi: ReturnType<typeof providerFixture>,
  noCodex = false,
) {
  const dirs = {
    ...inv.dirs,
    codex: noCodex ? join(root, 'missing-codex') : inv.dirs.codex,
    claude: claude.base,
    pi: join(pi.base, 'sessions'),
  }
  inv.close()
  inv = new Inventory(dirs)
}
const multiScan = () => ({
  candidates: [
    {
      path: project,
      title: 'fixture',
      projectId: 'p',
      sources: ['codex', 'claudeAgent', 'pi'],
      threadCount: 3,
    },
  ],
})

test('imports all T3-supported sources in mixed projects, including without a Codex installation', async () => {
  const claude = providerFixture('claudeAgent'),
    pi = providerFixture('pi')
  switchProviders(claude, pi, true)
  const plan = inv.plan({ ...options, mode: 'import' }, multiScan())
  assert.equal(plan.targets.length, 1)
  assert.equal(plan.mixedProjects.length, 1)
  assert.deepEqual(
    plan.sessions.map((s) => [s.provider, s.classification]),
    [
      ['claudeAgent', 'new'],
      ['pi', 'new'],
    ],
  )
  const result = await applyPlan(
    inv,
    {
      ...client,
      async importProject(projectId, path) {
        assert.equal(projectId, 'p')
        assert.equal(path, project)
        addProviderImport('claudeAgent', claude)
        addProviderImport('pi', pi)
        return { importedCount: 2, skippedCount: 0 }
      },
    },
    plan,
  )
  assert.equal(result.changes.new.length, 2)
  assert.equal(result.reportedImports, 2)
  assert.equal(deletes.length, 0)
  const next = inv.plan({ ...options, mode: 'full' }, multiScan())
  // Native UUIDs may collide across providers; each must retain its own identity.
  assert.deepEqual(
    next.sessions.map((s) => [s.provider, s.classification]),
    [
      ['claudeAgent', 'unchanged'],
      ['pi', 'unchanged'],
    ],
  )
  assert.equal(next.stale.length, 0)
  assert.equal(next.protectedImports.length, 1) // missing Codex index
  assert.equal(inv.snapshot().size, 3)
})

test('Claude and Pi orphan evidence is provider-specific; source recovery prevents deletion', async () => {
  const claude = providerFixture('claudeAgent', false),
    pi = providerFixture('pi', false)
  const cid = addProviderImport('claudeAgent', claude),
    pid = addProviderImport('pi', pi)
  switchProviders(claude, pi)
  const plan = makePlan()
  assert.deepEqual(plan.stale.map((t) => t.threadId).sort(), [cid, pid, tid].sort())
  // Claude's independent history still contains the ID; Pi has a renamed file.
  writeFileSync(
    join(claude.base, 'history.jsonl'),
    `${JSON.stringify({ sessionId: providerId })}\n`,
  )
  writeFileSync(join(pi.base, 'sessions', 'renamed.jsonl'), `${JSON.stringify(pi.record)}\n`)
  const result = await applyPlan(inv, client, plan)
  assert.deepEqual(deletes, [tid])
  assert.equal(result.retained.length, 2)
})

test('missing or unverified storage, custom instances, unknown providers and incomplete metadata fail closed', () => {
  const claude = providerFixture('claudeAgent', false),
    pi = providerFixture('pi', false)
  const cid = addProviderImport('claudeAgent', claude),
    pid = addProviderImport('pi', pi)
  const custom = addProviderImport('claudeAgent', { ...claude, instance: 'custom-claude' })
  const unknown = addProviderImport('futureProvider', { ...pi, instance: 'future' })
  // A malformed nonempty Pi transcript prevents establishing absence in that root.
  writeFileSync(join(pi.base, 'sessions', 'unknown.jsonl'), 'unreadable fixture metadata')
  rmSync(join(claude.base, 'history.jsonl'))
  switchProviders(claude, pi)
  const plan = makePlan()
  assert.deepEqual(
    plan.stale.map((t) => t.threadId),
    [tid],
  )
  assert.deepEqual(
    plan.protectedImports.map((t) => t.thread.threadId).sort(),
    [cid, pid, custom, unknown].sort(),
  )
})

test('configured custom provider instances are previewed and not pruned', () => {
  const claude = providerFixture('claudeAgent', false, 'custom-claude'),
    pi = providerFixture('pi')
  const cid = addProviderImport('claudeAgent', claude)
  writeFileSync(
    join(inv.dirs.t3, 'userdata', 'settings.json'),
    JSON.stringify({
      providerInstances: {
        claudeAgent: { driver: 'claudeAgent', enabled: false },
        'custom-claude': { driver: 'claudeAgent', config: { homePath: claude.base } },
      },
    }),
  )
  switchProviders(claude, pi)
  assert.equal(inv.imports().find((t) => t.threadId === cid)?.nativeId, providerId)
  assert.ok(makePlan().protectedImports.some((t) => t.thread.threadId === cid))
  writeFileSync(claude.file, `${JSON.stringify(claude.record)}\n`)
  const plan = inv.plan({ ...options, mode: 'import' }, multiScan())
  assert.ok(
    plan.sessions.some(
      (s) => s.providerInstanceId === 'custom-claude' && s.classification === 'refresh',
    ),
  )
})

test('future provider imports are delegated to T3 even without a local catalog', () => {
  const plan = inv.plan(
    { ...options, mode: 'import' },
    {
      candidates: [
        {
          path: project,
          title: 'fixture',
          projectId: 'p',
          sources: ['futureProvider'],
          threadCount: 2,
        },
      ],
    },
  )
  assert.equal(plan.targets.length, 1)
  assert.ok(plan.providerNotes?.some((note) => note.includes('futureProvider')))
})

test('verified Claude and Pi orphans are removed only via the mock T3 backend', async () => {
  const claude = providerFixture('claudeAgent', false),
    pi = providerFixture('pi', false)
  const cid = addProviderImport('claudeAgent', claude),
    pid = addProviderImport('pi', pi)
  switchProviders(claude, pi)
  const result = await applyPlan(inv, client, makePlan())
  assert.deepEqual(deletes.sort(), [tid, cid, pid].sort())
  assert.equal(result.changes.removed.length, 3)
  assert.equal(result.errors.length, 0)
  assert.equal(makePlan().stale.length, 0)
})

test('runtime provider-instance mismatch and a changed provider root cannot become prune candidates', async () => {
  const claude = providerFixture('claudeAgent', false),
    pi = providerFixture('pi', false)
  const cid = addProviderImport('claudeAgent', claude),
    pid = addProviderImport('pi', pi)
  t3.exec('alter table provider_session_runtime add column provider_instance_id text')
  t3.prepare('update provider_session_runtime set provider_instance_id=? where thread_id=?').run(
    'wrong-instance',
    cid,
  )
  t3.prepare('update provider_session_runtime set provider_instance_id=? where thread_id=?').run(
    'pi',
    pid,
  )
  switchProviders(claude, pi)
  const plan = makePlan()
  assert.ok(plan.protectedImports.some((t) => t.thread.threadId === cid))
  assert.ok(plan.stale.some((t) => t.threadId === pid))
  writeFileSync(
    join(inv.dirs.t3, 'userdata', 'settings.json'),
    JSON.stringify({
      providerInstances: {
        pi: {
          driver: 'pi',
          environment: [{ name: 'PI_CODING_AGENT_SESSION_DIR', value: join(root, 'changed-root') }],
        },
      },
    }),
  )
  const result = await applyPlan(inv, client, plan)
  assert.ok(!deletes.includes(pid))
  assert.ok(result.retained.some((r) => r.includes('pi imported fixture')))
})

test('empty Pi storage and a changed storage device protect an imported thread', () => {
  const claude = providerFixture('claudeAgent', false),
    pi = providerFixture('pi', false)
  const cid = addProviderImport('claudeAgent', claude),
    pid = addProviderImport('pi', pi)
  rmSync(join(pi.base, 'sessions', 'fixture-project', 'other.jsonl'))
  const payload = JSON.parse(
    t3
      .prepare('select runtime_payload_json from provider_session_runtime where thread_id=?')
      .get(cid)?.runtime_payload_json as string,
  )
  payload.importedTranscripts[0].device = statSync(claude.base).dev + 1
  t3.prepare('update provider_session_runtime set runtime_payload_json=? where thread_id=?').run(
    JSON.stringify(payload),
    cid,
  )
  switchProviders(claude, pi)
  assert.deepEqual(
    makePlan().stale.map((t) => t.threadId),
    [tid],
  )
  assert.deepEqual(
    makePlan()
      .protectedImports.map((t) => t.thread.threadId)
      .sort(),
    [cid, pid].sort(),
  )
})

const copilot: AcpProvider = {
  instanceId: 'acpRegistry_github_copilot',
  driver: 'acpRegistry',
  name: 'GitHub Copilot',
  availability: 'ready',
  canList: true,
  canImport: true,
}
const gemini: AcpProvider = {
  instanceId: 'acpRegistry_gemini',
  driver: 'acpRegistry',
  name: 'Gemini CLI',
  availability: 'ready',
  canList: true,
  canImport: true,
}
function acpSession(
  sessionId: string,
  cwd = project,
  importedThreadId: string | null = null,
  nativeHistoryPending = false,
): AcpSession {
  return {
    sessionId,
    cwd,
    title: sessionId,
    updatedAt: null,
    importedThreadId,
    nativeHistoryPending,
  }
}
function acpPage(sessions: AcpSession[], nextCursor: string | null = null, canLoad = true) {
  return { sessions, nextCursor, canLoad, canResume: false }
}
test('ACP discovery uses reported capabilities, paginates, matches exact project roots, and isolates instances', async () => {
  const projects = inv.existingProjects()
  const calls: string[] = []
  const result = await discoverAcp(
    {
      async listAcpSessions(instanceId, projectId, cursor) {
        calls.push(`${instanceId}:${projectId}:${cursor || '-'}`)
        if (instanceId === copilot.instanceId)
          return cursor === undefined
            ? acpPage([acpSession('same'), acpSession('outside', join(root, 'outside'))], 'page-2')
            : acpPage([acpSession('next')])
        return acpPage([acpSession('same')], null, false)
      },
    },
    [
      copilot,
      gemini,
      { ...gemini, instanceId: 'disabled', availability: 'disabled' },
      { ...gemini, instanceId: 'opencode', driver: 'opencode', canList: false },
    ],
    projects,
    (id) => inv.threadProject(id),
  )
  assert.equal(calls.length, 3)
  assert.equal(result.outside, 1)
  assert.equal(result.incomplete, false)
  assert.equal(result.sessions.length, 3)
  assert.equal(result.sessions.filter((s) => s.classification === 'new').length, 2)
  assert.equal(
    result.sessions.find((s) => s.instanceId === gemini.instanceId)?.classification,
    'blocked',
  )
  assert.ok(result.providers.some((p) => p.instanceId === 'opencode' && !p.canList))
})

test('ACP imports and pending repairs are reported using exact T3 thread IDs; already linked history is not modified', async () => {
  const pending = 'thread:provider:pending',
    linked = 'thread:provider:existing',
    created = 'thread:provider:new'
  for (const id of [pending, linked]) {
    t3.prepare('insert into orchestration_v2_projection_threads values(?,?,?,null)').run(
      id,
      'p',
      id,
    )
    t3.prepare('insert into orchestration_v2_projection_messages values(?,?,?)').run(
      id,
      'm',
      '{"text":"before"}',
    )
  }
  const sessions = [
    acpSession('new'),
    acpSession('repair', project, pending, true),
    acpSession('linked', project, linked),
  ]
  const imported: string[] = []
  const acpClient: SyncClient = {
    ...client,
    async listAcpSessions() {
      return acpPage(sessions)
    },
    async importAcpSession(input) {
      imported.push(input.sessionId)
      if (input.sessionId === 'new') {
        t3.prepare('insert into orchestration_v2_projection_threads values(?,?,?,null)').run(
          created,
          'p',
          'ACP new',
        )
        t3.prepare('insert into orchestration_v2_projection_messages values(?,?,?)').run(
          created,
          'm',
          '{"text":"new"}',
        )
        return { threadId: created, imported: true }
      }
      assert.equal(input.sessionId, 'repair')
      t3.prepare(
        'update orchestration_v2_projection_messages set payload_json=? where thread_id=?',
      ).run('{"text":"recovered"}', pending)
      return { threadId: pending, imported: true }
    },
  }
  const discovery = await discoverAcp(
    { listAcpSessions: async () => acpPage(sessions) },
    [copilot],
    inv.existingProjects(),
    (id) => inv.threadProject(id),
  )
  const plan = inv.plan({ ...options, mode: 'import' }, { candidates: [] }, discovery)
  const result = await applyPlan(inv, acpClient, plan)
  assert.deepEqual(imported, ['new', 'repair'])
  assert.deepEqual(result.changes.new, ['ACP new'])
  assert.deepEqual(result.changes.updated, [pending])
  assert.equal(result.reportedImports, 2)
  assert.equal(deletes.length, 0)
  assert.equal(
    inv.imports().some((t) => t.threadId === created),
    false,
  ) // ACP links are never cleanup candidates
})

test('ACP source movement, concurrent adoption and incomplete pagination never cause unplanned writes or pruning', async () => {
  const discovery = await discoverAcp(
    { listAcpSessions: async () => acpPage([acpSession('moved'), acpSession('race')]) },
    [copilot],
    inv.existingProjects(),
    () => undefined,
  )
  const plan = inv.plan({ ...options, mode: 'import' }, { candidates: [] }, discovery)
  const imported: string[] = []
  const result = await applyPlan(
    inv,
    {
      ...client,
      async listAcpSessions() {
        return acpPage([
          acpSession('moved', join(root, 'other')),
          acpSession('race', project, 'thread:race'),
        ])
      },
      async importAcpSession(input) {
        imported.push(input.sessionId)
        return { threadId: 'unexpected', imported: true }
      },
    },
    plan,
  )
  assert.deepEqual(imported, [])
  assert.equal(result.retained.length, 1)
  assert.equal(result.skipped, 1)
  const incomplete = await discoverAcp(
    {
      async listAcpSessions() {
        return acpPage([], 'repeat')
      },
    },
    [copilot],
    inv.existingProjects(),
    () => undefined,
  )
  assert.equal(incomplete.incomplete, true)
  const full = inv.plan({ ...options, mode: 'full' }, { candidates: [] }, incomplete)
  assert.equal(full.scanTruncated, true)
  assert.equal(full.stale.length, 0)
  assert.equal(full.protectedImports.length, 1)
})

test('ACP project root is revalidated before import and incomplete application retains native cleanup candidates', async () => {
  const discovery = await discoverAcp(
    { listAcpSessions: async () => acpPage([acpSession('new')]) },
    [copilot],
    inv.existingProjects(),
    () => undefined,
  )
  const plan = inv.plan({ ...options, mode: 'full' }, { candidates: [] }, discovery)
  t3.prepare('update projection_projects set workspace_root=? where project_id=?').run(
    join(root, 'moved-project'),
    'p',
  )
  let calls = 0
  const result = await applyPlan(
    inv,
    {
      ...client,
      async listAcpSessions() {
        calls++
        return acpPage([])
      },
      async importAcpSession() {
        calls++
        return { threadId: 'unexpected', imported: true }
      },
    },
    plan,
  )
  assert.equal(calls, 0)
  assert.equal(result.errors.length, 1)
  assert.equal(deletes.length, 0)
})

test('Gemini load-only ACP uses bounded native metadata, project ownership, and the supported import RPC', async () => {
  const home = join(root, 'gemini')
  const chats = join(home, 'tmp', 'fixture', 'chats')
  mkdirSync(chats, { recursive: true })
  writeFileSync(join(home, 'projects.json'), JSON.stringify({ projects: { [project]: 'fixture' } }))
  writeFileSync(join(home, 'tmp', 'fixture', '.project_root'), project)
  const projectHash = createHash('sha256').update(project).digest('hex')
  writeFileSync(
    join(chats, 'session-new.jsonl'),
    `${JSON.stringify({ sessionId: 'gemini-new', projectHash, summary: 'Gemini fixture', kind: 'main' })}\n`,
  )
  // Legacy recordings can be large. Only the metadata prefix is needed.
  writeFileSync(
    join(chats, 'session-legacy.json'),
    JSON.stringify({
      sessionId: 'gemini-legacy',
      projectHash,
      summary: 'Legacy fixture',
      messages: [{ text: 'x'.repeat(300 * 1024) }],
    }),
  )
  t3.exec(
    'alter table orchestration_v2_projection_threads add column payload_json text;alter table orchestration_v2_projection_threads add column updated_at text;create table orchestration_v2_projection_provider_threads(thread_id text,driver text,provider_instance_id text,payload_json text)',
  )
  const linked = 'thread:provider:gemini-linked'
  t3.prepare(
    'insert into orchestration_v2_projection_threads(thread_id,project_id,title,deleted_at,payload_json,updated_at) values(?,?,?,null,?,?)',
  ).run(linked, 'p', 'Legacy fixture', '{"historyOrigin":"v1_import"}', '2026-12-02')
  const provider = { ...gemini, agentId: 'gemini', geminiRoot: home, canList: false }
  t3.prepare('insert into orchestration_v2_projection_provider_threads values(?,?,?,?)').run(
    linked,
    provider.driver,
    provider.instanceId,
    JSON.stringify({ nativeThreadRef: { nativeId: 'gemini-legacy' } }),
  )
  const noList = async () => {
    throw Error('Gemini has no ACP session/list')
  }
  const discovery = await discoverAcp(
    { listAcpSessions: noList },
    [provider],
    inv.existingProjects(),
    (id) => inv.threadProject(id),
    () => {},
    (instance, driver, id) => inv.acpOwner(instance, driver, id),
  )
  assert.equal(discovery.incomplete, false)
  assert.deepEqual(discovery.sessions.map((s) => [s.sessionId, s.classification]).sort(), [
    ['gemini-legacy', 'linked'],
    ['gemini-new', 'new'],
  ])
  const plan = inv.plan({ ...options, mode: 'import' }, { candidates: [] }, discovery)
  const result = await applyPlan(
    inv,
    {
      ...client,
      providerCapabilities: async () => [provider],
      listAcpSessions: noList,
      async importAcpSession(input) {
        assert.equal(input.sessionId, 'gemini-new')
        assert.equal(input.instanceId, provider.instanceId)
        t3.prepare(
          'insert into orchestration_v2_projection_threads(thread_id,project_id,title,deleted_at) values(?,?,?,null)',
        ).run('thread:provider:gemini-new', 'p', 'Gemini fixture')
        return { threadId: 'thread:provider:gemini-new', imported: true }
      },
    },
    plan,
  )
  assert.deepEqual(result.changes.new, ['Gemini fixture'])
  assert.equal(result.errors.length, 0)
  assert.equal(deletes.length, 0)
  // Wrong project metadata must not turn into an import candidate.
  writeFileSync(
    join(chats, 'session-foreign.jsonl'),
    `${JSON.stringify({ sessionId: 'foreign', projectHash: 'other-project' })}\n`,
  )
  const incomplete = await discoverAcp(
    { listAcpSessions: noList },
    [provider],
    inv.existingProjects(),
    (id) => inv.threadProject(id),
    () => {},
    (instance, driver, id) => inv.acpOwner(instance, driver, id),
  )
  assert.equal(incomplete.incomplete, true)
  assert.equal(incomplete.sessions.length, 0)
})

test('all requested list-capable ACP agents use the same generic adoption plan', async () => {
  const providers = ['GitHub Copilot', 'Antigravity', 'OpenCode', 'Cursor'].map((name) => ({
    ...copilot,
    instanceId: `acp-${name}`,
    name,
  }))
  const result = await discoverAcp(
    {
      async listAcpSessions(instance) {
        return acpPage([acpSession(`${instance}-session`)])
      },
    },
    providers,
    inv.existingProjects(),
    () => undefined,
  )
  assert.equal(result.sessions.length, 4)
  assert.ok(result.sessions.every((s) => s.classification === 'new'))
  assert.equal(result.incomplete, false)
  assert.equal(
    result.providers.every((p) => p.projectsScanned === 1),
    true,
  )
})

test('runtime metadata rejects invalid origins with a compatibility error', () => {
  const home = join(root, 't3')
  const file = join(home, 'userdata', 'server-runtime.json')
  for (const data of [null, { origin: 123 }, { origin: 'https://example.com' }]) {
    writeFileSync(file, JSON.stringify(data))
    assert.throws(() => runtimeOrigin(home), /local loopback address/)
  }
  writeFileSync(file, JSON.stringify({ origin: 'http://127.0.0.1:1234' }))
  assert.equal(runtimeOrigin(home), 'http://127.0.0.1:1234')
})
