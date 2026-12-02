import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, test } from 'node:test'
import { Inventory } from '../src/inventory.ts'
import { applyPlan } from '../src/sync.ts'
import type { SyncClient } from '../src/t3-client.ts'
import type { Options, Plan } from '../src/types.ts'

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
