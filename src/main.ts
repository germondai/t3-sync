import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import * as prompts from '@clack/prompts'
import pkg from '../package.json' with { type: 'json' }
import { acpReady, acpTargets, discoverAcp } from './acp.ts'
import { HELP, parseArgs } from './args.ts'
import { type Homes, homes, Inventory, normalizePath, runtimeOrigin, stat } from './inventory.ts'
import { printPlan, printResult, safeText } from './output.ts'
import { runtimeRequirement, supportedRuntime } from './runtime.ts'
import { applyPlan } from './sync.ts'
import { T3Client } from './t3-client.ts'
import { t3Command } from './t3-command.ts'
import type { AcpDiscovery, AcpProvider, Options, ScanResult } from './types.ts'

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
  const spec = command === 't3' ? t3Command() : { command, args: [] }
  if (!spec) return undefined
  const result = spawnSync(spec.command, [...spec.args, '--version'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: spec.env ? { ...process.env, ...spec.env } : process.env,
  })
  return result.status === 0 ? result.stdout.trim() : undefined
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
    const result = spawnSync('open', [app], { stdio: 'ignore' })
    if (result.status !== 0) throw Error('Could not open T3 Code.')
    const spinner = prompts.spinner()
    spinner.start('Waiting for T3 Code')
    for (let i = 0; i < 30; i++) {
      try {
        runtimeOrigin(dirs.t3)
        await sleep(750)
        spinner.stop('T3 backend is ready')
        return true
      } catch {
        await sleep(1000)
      }
    }
    spinner.stop('T3 startup did not complete')
    throw Error('Finish opening T3 Code, then retry.')
  }
}
function doctor(options: Options): number {
  const dirs = homes(),
    checks: { name: string; ok: boolean; detail: string; optional?: boolean }[] = []
  for (const name of ['t3']) {
    const v = version(name)
    checks.push({ name, ok: !!v, detail: v || 'Not installed or unavailable' })
  }
  try {
    const inv = new Inventory(dirs)
    let providers: ReturnType<Inventory['providerChecks']>
    try {
      providers = inv.providerChecks()
    } finally {
      inv.close()
    }
    checks.push({
      name: 'Read-only database compatibility',
      ok: true,
      detail: 'Required T3 schemas found',
    })
    for (const provider of providers)
      checks.push({
        name: provider.name,
        optional: true,
        ok: provider.available,
        detail: `${provider.detail} (optional local inventory)`,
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
    console.log(`t3-sync ${pkg.version}: doctor`)
    for (const c of checks)
      console.log(`${c.ok ? 'OK' : '!'} ${safeText(c.name)}: ${safeText(c.detail)}`)
  }
  return checks.every((c) => c.ok || c.optional) ? 0 : 1
}
async function execute(
  options: Options,
  interactive = false,
  selectProjects = false,
): Promise<number> {
  const dirs = homes()
  if (!version('t3')) throw Error('T3 CLI is not on PATH. Install it from T3 Code settings first.')
  if (interactive && !(await ensureBackend(dirs))) return cancelled()
  runtimeOrigin(dirs.t3)
  const inv = new Inventory(dirs),
    client = new T3Client(dirs.t3)
  try {
    let scan: ScanResult = { candidates: [] }
    let acp: AcpDiscovery | undefined
    if (options.mode !== 'prune') {
      const indicator = interactive ? prompts.spinner() : undefined
      indicator?.start('Scanning provider projects')
      try {
        await client.open(false)
        scan = await client.scan()
      } catch (error) {
        indicator?.stop('Scan failed')
        throw error
      }
      let providers: AcpProvider[] = []
      if (!options.skipAcp) {
        try {
          providers = await client.providerCapabilities()
        } catch {
          acp = {
            providers: [],
            sessions: [],
            incomplete: true,
            outside: 0,
            notes: ['T3 provider capabilities unavailable; ACP discovery skipped.'],
          }
        }
      }
      indicator?.stop(`Found ${scan.candidates.length} native import project(s)`)
      if (selectProjects) {
        const candidates = new Map(
          scan.candidates
            .filter((c) => c.sources.length > 0 && stat(c.path)?.isDirectory())
            .map((c) => [normalizePath(c.path), { ...c, acp: false }]),
        )
        if (providers.some(acpReady)) {
          for (const p of inv.existingProjects()) {
            const key = normalizePath(p.path)
            const old = candidates.get(key)
            if (old) old.acp = true
            else
              candidates.set(key, {
                path: p.path,
                title: basename(p.path),
                projectId: p.projectId,
                sources: [],
                threadCount: 0,
                acp: true,
              })
          }
        }
        if (!candidates.size) {
          prompts.log.info('No eligible provider projects found.')
          return 0
        }
        const selection = await prompts.multiselect({
          message: 'Choose projects to refresh',
          options: [...candidates.values()].map((c) => ({
            value: c.path,
            label: safeText(c.title),
            hint: `${safeText(c.path.replace(homedir(), '~'))}, ${c.threadCount} native${c.acp ? ' + ACP scan' : ''}`,
          })),
          required: true,
        })
        if (prompts.isCancel(selection)) return cancelled()
        options = { ...options, projects: selection }
      }
      if (!options.skipAcp && !acp) {
        const spinner =
          interactive || (process.stdout.isTTY && !options.json && !options.noColor)
            ? prompts.spinner()
            : undefined
        if (providers.some(acpReady)) spinner?.start('Scanning ACP sessions (read-only)')
        acp = await discoverAcp(
          client,
          providers,
          inv.existingProjects(options.projects),
          (id) => inv.threadProject(id),
          (message) => spinner?.message(safeText(message)),
          (instance, driver, id) => inv.acpOwner(instance, driver, id),
        )
        if (providers.some(acpReady))
          spinner?.stop(
            `ACP scan: ${acp.sessions.length} matching sessions${acp.incomplete ? ' (partial)' : ''}`,
          )
      }
      client.close()
    }
    const plan = inv.plan(options, scan, acp)
    if (!options.json) printPlan(plan, options.details, colorEnabled(options))
    if (!options.apply) {
      if (options.json) emitJson({ kind: 'preview', plan })
      else if (interactive) prompts.outro('Preview complete. No changes made.')
      else console.log('\nDry run. Use sync --apply to make changes.')
      return 0
    }
    if (interactive) {
      const prompt = plan.stale.length
        ? `Apply this plan and remove ${plan.stale.length} confirmed stale T3 import(s)?`
        : 'Apply this plan? Original provider history will not be modified.'
      const yes = await prompts.confirm({ message: prompt, initialValue: false })
      if (prompts.isCancel(yes) || !yes) return cancelled()
    }
    if (!plan.targets.length && !plan.stale.length && !acpTargets(plan.acp).length) {
      if (options.json)
        emitJson({
          kind: 'result',
          plan,
          result: await applyPlan(inv, client, plan),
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
      if (interactive && !result.errors.length) prompts.outro('Done. Original sessions unchanged.')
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
  prompts.intro(`t3-sync v${pkg.version}: Sync agent sessions to T3 Code`)
  prompts.log.info(
    'Local-only synchronization. No direct database writes. Original sessions are never deleted.',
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
    if (!supportedRuntime(process.versions))
      throw Error(`Update your runtime. Required: ${runtimeRequirement}.`)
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
