#!/usr/bin/env bun
import { homedir } from 'node:os'
import { join } from 'node:path'
import * as prompts from '@clack/prompts'
import pkg from '../package.json'
import { HELP, parseArgs } from './args.ts'
import { type Homes, homes, Inventory, runtimeOrigin, stat } from './inventory.ts'
import { printPlan, printResult, safeText } from './output.ts'
import { applyPlan } from './sync.ts'
import { T3Client } from './t3-client.ts'
import type { Options, ScanResult } from './types.ts'

function colorEnabled(options: Options) {
  return !!process.stdout.isTTY && !options.noColor && !process.env.NO_COLOR
}
function emitJson(value: unknown) {
  console.log(JSON.stringify(value, null, 2))
}
function cancelled() {
  prompts.cancel('Cancelled. No changes made.')
  return 0
}
function version(command: string): string | undefined {
  if (!Bun.which(command)) return
  const result = Bun.spawnSync([command, '--version'], { stdout: 'pipe', stderr: 'pipe' })
  return result.exitCode === 0 ? result.stdout.toString().trim() : undefined
}
async function ensureBackend(dirs: Homes): Promise<boolean> {
  try {
    runtimeOrigin(dirs.t3)
    return true
  } catch (error) {
    if (stat(join(dirs.t3, 'userdata', 'server-runtime.json'))) throw error
    if (process.platform !== 'darwin' || dirs.t3 !== join(homedir(), '.t3'))
      throw Error('Start the configured T3 Code backend and retry.')
    const app = ['/Applications/T3 Code (Nightly).app', '/Applications/T3 Code.app'].find((p) =>
      stat(p)?.isDirectory(),
    )
    if (!app) throw Error('T3 Code is not running. Open it and retry.')
    const start = await prompts.confirm({
      message: 'T3 Code is not running. Start it now?',
      initialValue: false,
    })
    if (prompts.isCancel(start) || !start) return false
    const result = Bun.spawnSync(['open', app], { stdout: 'pipe', stderr: 'pipe' })
    if (result.exitCode !== 0) throw Error('Could not open T3 Code.')
    const spinner = prompts.spinner()
    spinner.start('Waiting for T3 Code')
    for (let i = 0; i < 30; i++) {
      try {
        runtimeOrigin(dirs.t3)
        await Bun.sleep(750)
        spinner.stop('T3 backend is ready')
        return true
      } catch {
        await Bun.sleep(1000)
      }
    }
    spinner.stop('T3 startup did not complete')
    throw Error('Finish opening T3 Code, then retry.')
  }
}
function doctor(options: Options): number {
  const dirs = homes(),
    checks: { name: string; ok: boolean; detail: string }[] = []
  for (const name of ['codex', 't3']) {
    const v = version(name)
    checks.push({ name, ok: !!v, detail: v || 'Not installed or unavailable' })
  }
  try {
    const inv = new Inventory(dirs)
    inv.close()
    checks.push({
      name: 'Read-only database compatibility',
      ok: true,
      detail: 'Required schemas found',
    })
  } catch (error) {
    checks.push({
      name: 'Read-only database compatibility',
      ok: false,
      detail: (error as Error).message,
    })
  }
  try {
    runtimeOrigin(dirs.t3)
    checks.push({ name: 'T3 runtime metadata', ok: true, detail: 'Loopback endpoint available' })
  } catch (error) {
    checks.push({ name: 'T3 runtime metadata', ok: false, detail: (error as Error).message })
  }
  if (options.json) emitJson({ version: pkg.version, checks })
  else {
    console.log(`t3-sync ${pkg.version} • doctor`)
    for (const c of checks) console.log(`${c.ok ? '✓' : '!'} ${c.name}: ${safeText(c.detail)}`)
  }
  return checks.every((c) => c.ok) ? 0 : 1
}
async function execute(
  options: Options,
  interactive = false,
  selectProjects = false,
): Promise<number> {
  const dirs = homes()
  if (!Bun.which('t3'))
    throw Error('T3 CLI is not on PATH. Install it from T3 Code settings first.')
  if (interactive && !(await ensureBackend(dirs))) return cancelled()
  runtimeOrigin(dirs.t3)
  const inv = new Inventory(dirs),
    client = new T3Client(dirs.t3)
  try {
    let scan: ScanResult = { candidates: [] }
    if (options.mode !== 'prune') {
      const indicator = interactive ? prompts.spinner() : undefined
      indicator?.start('Scanning Codex projects')
      try {
        await client.open(false)
        scan = await client.scan()
        indicator?.stop(
          `Found ${scan.candidates.filter((c) => c.sources.includes('codex')).length} Codex projects`,
        )
      } catch (error) {
        indicator?.stop('Scan failed')
        throw error
      } finally {
        client.close()
      }
    }
    if (selectProjects) {
      const candidates = scan.candidates.filter(
        (c) => c.sources.length === 1 && c.sources[0] === 'codex' && stat(c.path)?.isDirectory(),
      )
      if (!candidates.length) {
        prompts.log.info('No eligible Codex projects found.')
        return 0
      }
      const selection = await prompts.multiselect({
        message: 'Choose projects to refresh',
        options: candidates.map((c) => ({
          value: c.path,
          label: safeText(c.title),
          hint: `${safeText(c.path.replace(homedir(), '~'))} · ${c.threadCount} scanned`,
        })),
        required: true,
      })
      if (prompts.isCancel(selection)) return cancelled()
      options = { ...options, projects: selection }
    }
    const plan = inv.plan(options, scan)
    if (!options.json) printPlan(plan, options.details, colorEnabled(options))
    if (!options.apply) {
      if (options.json) emitJson({ kind: 'preview', plan })
      else if (interactive) prompts.outro('Preview complete · No changes made')
      else console.log('\nDry run. Use sync --apply to make changes.')
      return 0
    }
    if (interactive) {
      const prompt = plan.stale.length
        ? `Apply this plan and remove ${plan.stale.length} confirmed stale T3 import(s)?`
        : 'Apply this plan? Codex history will not be modified.'
      const yes = await prompts.confirm({ message: prompt, initialValue: false })
      if (prompts.isCancel(yes) || !yes) return cancelled()
    }
    if (!plan.targets.length && !plan.stale.length) {
      if (options.json)
        emitJson({
          kind: 'result',
          plan,
          result: {
            changes: { new: [], updated: [], metadata: [], removed: [] },
            before: inv.snapshot().size,
            after: inv.snapshot().size,
            reportedImports: 0,
            skipped: 0,
            errors: [],
            retained: [],
          },
        })
      else {
        console.log('\nNothing to apply.')
        if (interactive) prompts.outro('No changes made')
      }
      return 0
    }
    await client.open(true)
    const indicator = interactive ? prompts.spinner() : undefined
    indicator?.start('Applying selected plan')
    try {
      const result = await applyPlan(inv, client, plan, (message) => {
        if (indicator) indicator.message(safeText(message))
        else if (!options.json) console.log(safeText(message))
      })
      indicator?.stop(result.errors.length ? 'Finished with errors' : 'Synchronization finished')
      if (options.json) emitJson({ kind: 'result', plan, result })
      else printResult(result, colorEnabled(options))
      if (interactive && !result.errors.length) prompts.outro('Done · Codex is unchanged')
      return result.errors.length ? 1 : 0
    } catch (error) {
      indicator?.stop('Synchronization failed')
      throw error
    }
  } finally {
    client.close()
    inv.close()
  }
}
async function menu(options: Options): Promise<number> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.log(HELP)
    return 0
  }
  prompts.intro(`t3-sync  v${pkg.version}  ·  Codex → T3 Code`)
  prompts.log.info(
    'Local-only synchronization. No direct database writes. Codex sessions are never deleted.',
  )
  prompts.log.info(
    'T3 import limits apply: 30 days, 4 GiB and up to 200 messages. Used T3 threads are protected.',
  )
  const choice = await prompts.select({
    message: 'Choose an action',
    options: [
      { value: 'preview', label: 'Preview all changes', hint: 'read-only' },
      { value: 'import', label: 'Import & refresh all projects', hint: 'no deletions' },
      { value: 'projects', label: 'Select projects to refresh', hint: 'no deletions' },
      { value: 'prune', label: 'Clean up stale imports', hint: 'T3 only' },
      { value: 'full', label: 'Full sync', hint: 'preview + explicit confirmation' },
      { value: 'doctor', label: 'Check compatibility' },
      { value: 'quit', label: 'Exit' },
    ],
  })
  if (prompts.isCancel(choice) || choice === 'quit') return cancelled()
  if (choice === 'doctor') return doctor(options)
  return await execute(
    {
      ...options,
      mode:
        choice === 'import' || choice === 'projects'
          ? 'import'
          : choice === 'prune'
            ? 'prune'
            : 'full',
      apply: choice !== 'preview',
    },
    true,
    choice === 'projects',
  )
}
export async function main(args: string[], legacy = false): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>
  try {
    parsed = parseArgs([...args], legacy)
  } catch (error) {
    const msg = (error as Error).message
    if (args.includes('--json')) emitJson({ kind: 'error', error: msg })
    else console.error(`${msg}\nRun t3-sync --help.`)
    return 2
  }
  const { command, options } = parsed
  try {
    if (command === 'help') {
      console.log(HELP)
      return 0
    }
    if (command === 'version') {
      console.log(pkg.version)
      return 0
    }
    if (command === 'doctor') return doctor(options)
    if (command === 'menu') return await menu(options)
    return await execute(options)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected error'
    if (options.json) emitJson({ kind: 'error', error: message })
    else console.error(`t3-sync: ${safeText(message)}`)
    return 1
  }
}
if (import.meta.main) process.exitCode = await main(process.argv.slice(2))
