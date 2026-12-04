import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

test.skipIf(process.env.T3_SYNC_LIVE_TEST !== '1' || process.platform === 'win32')(
  'isolated T3 backend imports synthetic Codex sessions without changing originals',
  async () => {
    const t3 = Bun.which('t3')
    if (!t3) throw Error('Install the T3 CLI before running the integration test.')
    const root = realpathSync(mkdtempSync(join(tmpdir(), 't3-sync-integration-')))
    const home = join(root, 'home')
    const t3Home = join(root, 't3')
    const codex = join(home, '.codex')
    const project = join(root, 'project')
    const now = new Date().toISOString()
    const sessions = join(codex, 'sessions', ...now.slice(0, 10).split('-'))
    const claude = join(home, '.claude')
    const pi = join(home, '.pi', 'agent', 'sessions')
    for (const dir of [sessions, t3Home, project, claude, pi, join(codex, 'archived_sessions')])
      mkdirSync(dir, { recursive: true })
    const env = {
      PATH: [dirname(t3), '/usr/bin', '/bin'].join(':'),
      HOME: home,
      TMPDIR: root,
      T3CODE_HOME: t3Home,
      CODEX_HOME: codex,
      CLAUDE_CONFIG_DIR: claude,
      PI_CODING_AGENT_SESSION_DIR: pi,
    }
    const source = join(sessions, 'rollout-00000000-0000-4000-8000-000000000001.jsonl')
    const id = '00000000-0000-4000-8000-000000000001'
    const records = [
      { type: 'session_meta', timestamp: now, payload: { id, cwd: project, source: 'cli' } },
      {
        type: 'event_msg',
        timestamp: now,
        payload: { type: 'user_message', message: 'Fixture prompt' },
      },
      {
        type: 'response_item',
        timestamp: now,
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Fixture answer' }],
        },
      },
    ]
    const homeId = '00000000-0000-4000-8000-000000000002'
    const homeSource = join(sessions, `rollout-${homeId}.jsonl`)
    const homeTranscript = `${[
      { ...records[0], payload: { id: homeId, cwd: home, source: 'cli' } },
      ...records.slice(1),
    ]
      .map((record) => JSON.stringify(record))
      .join('\n')}\n`
    writeFileSync(homeSource, homeTranscript)
    const transcript = `${records.map((record) => JSON.stringify(record)).join('\n')}\n`
    writeFileSync(source, transcript)
    const db = new DatabaseSync(join(codex, 'state_5.sqlite'))
    db.exec(
      'create table threads(id text,cwd text,name text,title text,rollout_path text,source text,archived int,agent_path text)',
    )
    db.prepare('insert into threads values(?,?,?,?,?,?,?,?)').run(
      id,
      project,
      '',
      'Fixture session',
      source,
      'cli',
      0,
      null,
    )
    db.prepare('insert into threads values(?,?,?,?,?,?,?,?)').run(
      homeId,
      home,
      '',
      'Home fixture',
      homeSource,
      'cli',
      0,
      null,
    )
    db.close()
    const history = new DatabaseSync(join(codex, 'thread_history_1.sqlite'))
    history.exec(
      'create table thread_turns(thread_id text);create table thread_items(thread_id text);create table thread_history_projection_state(thread_id text)',
    )
    history.close()
    const indexPath = join(codex, 'state_5.sqlite')
    const initialIndex = readFileSync(indexPath)
    const listener = createServer()
    const port = await new Promise<number>((resolve, reject) => {
      listener.once('error', reject)
      listener.listen(0, '127.0.0.1', () => {
        const address = listener.address()
        if (!address || typeof address === 'string') return reject(Error('No loopback port.'))
        listener.close((error) => (error ? reject(error) : resolve(address.port)))
      })
    })
    const cli = resolve('src/cli.ts')
    const server = Bun.spawn(
      [
        t3,
        'serve',
        '--mode',
        'desktop',
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--base-dir',
        t3Home,
        '--no-browser',
      ],
      {
        cwd: project,
        env,
        stdout: 'ignore',
        stderr: 'ignore',
      },
    )
    try {
      const runtime = join(t3Home, 'userdata', 'server-runtime.json')
      for (let i = 0; i < 80 && !(await Bun.file(runtime).exists()); i++) {
        if (server.exitCode !== null) throw Error('Isolated T3 backend exited.')
        await Bun.sleep(250)
      }
      expect(JSON.parse(readFileSync(runtime, 'utf8')).origin).toBe(`http://127.0.0.1:${port}`)
      const run = (...args: string[]) => {
        const result = Bun.spawnSync([process.execPath, cli, ...args, '--skip-acp', '--json'], {
          cwd: project,
          env,
          timeout: 60_000,
        })
        const data = JSON.parse(result.stdout.toString())
        if (result.exitCode !== 0) throw Error(data.error || 'Fixture CLI failed.')
        return data
      }
      const preview = run('status')
      expect(preview.kind).toBe('preview')
      expect(preview.plan.targets).toHaveLength(1)
      expect(
        preview.plan.sessions.find((session: { id: string }) => session.id === id).classification,
      ).toBe('new')
      expect(
        preview.plan.sessions.find((session: { id: string }) => session.id === homeId)
          .classification,
      ).toBe('unassigned')
      const imported = run('sync', '--project', project, '--import-only', '--apply')
      expect(imported.result.changes.new).toHaveLength(1)
      expect(run('status', '--project', project).plan.sessions[0].classification).toBe('unchanged')
      expect(
        run('sync', '--project', project, '--import-only', '--apply').result.changes.new,
      ).toHaveLength(0)
      expect(readFileSync(source, 'utf8')).toBe(transcript)
      const latest = `${transcript}${JSON.stringify({
        type: 'event_msg',
        timestamp: new Date().toISOString(),
        payload: { type: 'user_message', message: 'Fixture follow-up' },
      })}\n`
      writeFileSync(source, latest)
      expect(run('status', '--project', project).plan.sessions[0].classification).toBe('refresh')
      const refreshed = run('sync', '--project', project, '--import-only', '--apply')
      expect(refreshed.result.changes.updated).toHaveLength(1)
      expect(readFileSync(source, 'utf8')).toBe(latest)
      expect(readFileSync(homeSource, 'utf8')).toBe(homeTranscript)
      expect(readFileSync(indexPath)).toEqual(initialIndex)
      // Remove only the synthetic original to verify the real server's orphan cleanup.
      const index = new DatabaseSync(indexPath)
      index.prepare('delete from threads where id=?').run(id)
      index.close()
      rmSync(source)
      const prune = run('sync', '--project', project, '--prune-only')
      expect(prune.plan.stale).toHaveLength(1)
      const removed = run('sync', '--project', project, '--prune-only', '--apply')
      expect(removed.result.changes.removed).toHaveLength(1)
      expect(run('sync', '--project', project, '--prune-only').plan.stale).toHaveLength(0)
      expect(readFileSync(homeSource, 'utf8')).toBe(homeTranscript)
    } finally {
      server.kill()
      await server.exited
      rmSync(root, { recursive: true, force: true })
    }
  },
  180_000,
)
