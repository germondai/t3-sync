import { describe, expect, test } from 'bun:test'
import { parseArgs } from '../src/args.ts'
import {
  canPrune,
  classify,
  diffSnapshots,
  liveCanPrune,
  originIdentity,
  rolloutId,
} from '../src/reconcile.ts'
import type { ImportedThread, NativeSession } from '../src/types.ts'

const id = '00000000-0000-4000-8000-000000000001'
const segment = '00000000-0000-4000-8000-000000000002'
const home = '/fixture/codex'
const file = `${home}/sessions/rollout-2026-01-01-${id}.jsonl`
const thread: ImportedThread = {
  provider: 'codex',
  providerInstanceId: 'codex',
  threadId: `import:codex:${id}`,
  projectId: 'p',
  cwd: '/fixture/project',
  title: 'Synthetic session',
  nativeId: id,
  runs: 0,
  status: 'stopped',
  sources: [
    {
      provider: 'codex',
      providerInstanceId: 'codex',
      providerSessionId: id,
      filePath: file,
      size: 100,
      mtimeMs: 1000,
    },
  ],
}
const now = Date.now()
const session: NativeSession = {
  provider: 'codex',
  providerInstanceId: 'codex',
  id,
  title: 'Synthetic session',
  cwd: thread.cwd,
  file,
  size: 100,
  mtimeMs: now,
}

describe('safe source identity', () => {
  test('ordinary, compressed and segmented rollouts preserve parent ID', () => {
    expect(rolloutId(file)).toBe(id)
    expect(rolloutId(`${file}.zst`)).toBe(id)
    expect(rolloutId(file.replace('.jsonl', `_${segment}.jsonl`))).toBe(id)
    expect(rolloutId(`unrelated-${id}.txt`)).toBeUndefined()
  })
  test('never deletes unknown provider or another CODEX_HOME', () => {
    expect(originIdentity(thread, home)).toBe(id)
    expect(originIdentity({ ...thread, nativeId: segment }, home)).toBeUndefined()
    expect(
      originIdentity(
        { ...thread, sources: [{ ...thread.sources[0], providerInstanceId: 'custom' }] },
        home,
      ),
    ).toBeUndefined()
    expect(
      originIdentity(
        {
          ...thread,
          sources: [{ ...thread.sources[0], filePath: `${home}-other/sessions/${id}.jsonl` }],
        },
        home,
      ),
    ).toBeUndefined()
    expect(originIdentity({ ...thread, sources: [] }, home)).toBeUndefined()
  })
  test('preserves active, used and unknown runtime states', () => {
    expect(canPrune(thread)).toBeTrue()
    expect(canPrune({ ...thread, runs: 1 })).toBeFalse()
    expect(canPrune({ ...thread, status: 'running' })).toBeFalse()
    const idle = {
      status: 'idle',
      runCount: 0,
      activeRunId: null,
      pendingRequestCount: 0,
      pendingBackgroundTasks: [],
    }
    expect(liveCanPrune(idle)).toBeTrue()
    expect(liveCanPrune({ ...idle, activeRunId: 'busy' })).toBeFalse()
    expect(liveCanPrune({ ...idle, pendingBackgroundTasks: [{}] })).toBeFalse()
    expect(liveCanPrune({ status: 'idle' })).toBeFalse()
  })
})

describe('preview estimates', () => {
  test('distinguishes new, refresh, unchanged, protected and excluded', () => {
    expect(classify(session, undefined, true, now).classification).toBe('new')
    expect(classify(session, thread, true, now).classification).toBe('refresh')
    expect(classify({ ...session, mtimeMs: 1000 }, thread, true, now).classification).toBe(
      'unchanged',
    )
    expect(classify(session, { ...thread, runs: 1 }, true, now).classification).toBe('protected')
    expect(classify({ ...session, size: 5 * 1024 ** 3 }, undefined, true, now).classification).toBe(
      'limited',
    )
    expect(
      classify({ ...session, mtimeMs: now - 31 * 86400000 }, undefined, true, now).classification,
    ).toBe('limited')
    expect(
      classify({ ...session, transcriptCwd: '/old/project' }, undefined, true, now).classification,
    ).toBe('relocated')
    expect(classify(session, undefined, false, now).classification).toBe('outside')
    expect(classify({ ...session, homeCwd: true }, undefined, false, now).classification).toBe(
      'unassigned',
    )
  })
})

test('verified diff distinguishes real message changes and metadata refresh', () => {
  const before = new Map([
    ['a', { title: 'a', history: 'old', source: 'same' }],
    ['b', { title: 'b', history: 'same', source: 'old' }],
    ['d', { title: 'd', history: 'same', source: 'same' }],
  ])
  const after = new Map([
    ['a', { title: 'a', history: 'new', source: 'same' }],
    ['b', { title: 'b', history: 'same', source: 'new' }],
    ['c', { title: 'c', history: 'same', source: 'same' }],
  ])
  expect(diffSnapshots(before, after)).toEqual({
    new: ['c'],
    updated: ['a'],
    metadata: ['b'],
    removed: ['d'],
  })
  expect(diffSnapshots(after, after)).toEqual({ new: [], updated: [], metadata: [], removed: [] })
})

test('CLI requires explicit apply and refuses conflicting flags', () => {
  expect(parseArgs([]).command).toBe('menu')
  expect(parseArgs([], true).options.apply).toBeFalse()
  expect(
    parseArgs(['sync', '--import-only', '--apply', '--project', 'one', '--project', 'two']).options,
  ).toMatchObject({ mode: 'import', apply: true, projects: ['one', 'two'] })
  expect(() => parseArgs(['status', '--apply'])).toThrow()
  expect(() => parseArgs(['sync', '--dry-run', '--apply'])).toThrow()
  expect(() => parseArgs(['--project'])).toThrow()
  expect(() => parseArgs(['--import-only', '--prune-only'])).toThrow()
})
