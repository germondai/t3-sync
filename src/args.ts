import type { Options } from './types.ts'

export const HELP = `Usage: t3-sync [status | sync | doctor] [options]

Without arguments: interactive menu (TTY only).
  status            Preview changes without modifying sessions
  sync              Plan or apply a synchronization
  doctor            Check local compatibility and backend availability

Options:
  --apply           Apply changes (default: dry run)
  --dry-run         Explicit read-only preview
  --project PATH    Exact T3 project root; repeat to select multiple projects
  --import-only     Import/refresh, never delete T3 threads
  --prune-only      Remove verified unused stale imports only
  --details         Show skipped and unchanged session details
  --skip-acp        Skip live ACP session listing (native importer only)
  --json            Machine-readable output; no interactive prompts
  --no-color        Disable colors
  --help            Show help
  --version         Show version

Direction: Agent sessions → T3 Code (native + capable ACP providers). Never deletes original sessions.
T3's native importer limits still apply.`

export interface ParsedArgs {
  command: 'menu' | 'status' | 'sync' | 'doctor' | 'help' | 'version'
  options: Options
}
export function parseArgs(args: string[], legacy = false): ParsedArgs {
  const options: Options = {
    mode: 'full',
    projects: [],
    apply: false,
    json: false,
    noColor: false,
    details: false,
  }
  let command: ParsedArgs['command'] = args.length || legacy ? 'sync' : 'menu'
  let dry = false
  let explicitMode = false
  if (args[0] === 'status' || args[0] === 'sync' || args[0] === 'doctor')
    command = args.shift() as ParsedArgs['command']
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    switch (arg) {
      case '--help':
      case '-h':
        return { command: 'help', options }
      case '--version':
      case '-v':
        return { command: 'version', options }
      case '--apply':
        options.apply = true
        break
      case '--dry-run':
        dry = true
        break
      case '--json':
        options.json = true
        break
      case '--skip-acp':
        options.skipAcp = true
        break
      case '--no-color':
        options.noColor = true
        break
      case '--details':
        options.details = true
        break
      case '--project': {
        const path = args[++i]
        if (!path || path.startsWith('--')) throw Error('--project requires a project path.')
        options.projects.push(path)
        break
      }
      case '--import-only':
      case '--prune-only': {
        const mode = arg === '--import-only' ? 'import' : 'prune'
        if (explicitMode && options.mode !== mode)
          throw Error('Choose --import-only or --prune-only, not both.')
        options.mode = mode
        explicitMode = true
        break
      }
      default:
        throw Error(`Unknown option: ${arg}`)
    }
  }
  if (options.apply && (dry || command === 'status' || command === 'doctor'))
    throw Error('This mode is read-only; remove --apply.')
  return { command, options }
}
