import { readFileSync } from 'node:fs'
import { delimiter, isAbsolute, join, win32 } from 'node:path'
import { stat } from './storage.ts'

export interface T3CommandSpec {
  command: string
  args: string[]
  env?: Record<string, string>
}

function defaultIsFile(path: string): boolean {
  return stat(path)?.isFile() === true
}

function isSafeScriptPath(script: string, isFile: (path: string) => boolean): boolean {
  if (!win32.isAbsolute(script) || !/\.(?:mjs|cjs|js)$/i.test(script)) return false
  if (script.split(/[\\/]/).includes('..')) return false
  if (isFile(script)) return true
  const asar = /^(.+\.asar)[\\/].+$/i.exec(script)?.[1]
  return !!asar && isFile(asar)
}

/** Parse a Windows t3.cmd launcher without invoking cmd.exe. */
export function parseWindowsShim(
  content: string,
  shimPath: string,
  isFile: (path: string) => boolean = defaultIsFile,
): T3CommandSpec | undefined {
  const simple = /^@echo off\r?\n"([^"]+)" %\*\s*$/.exec(content)?.[1]
  if (simple) {
    if (win32.isAbsolute(simple) && /\.exe$/i.test(simple) && isFile(simple))
      return { command: simple, args: [] }
    return undefined
  }
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines[0]?.toLowerCase() !== '@echo off') return undefined
  const electronAsNode = lines.some((line) => /^set\s+"ELECTRON_RUN_AS_NODE=1"$/i.test(line))
  if (!electronAsNode) return undefined
  const launchPattern = /^"([^"]+)"\s+"([^"]+)"\s+%\*$/
  const launchLines = lines.filter((line) => launchPattern.test(line))
  if (launchLines.length !== 1) return undefined
  const match = launchPattern.exec(launchLines[0] ?? '')
  if (!match) return undefined
  const [, executable, script] = match
  if (!executable || !script) return undefined
  if (!win32.isAbsolute(executable) || !/\.exe$/i.test(executable) || !isFile(executable))
    return undefined
  if (!isSafeScriptPath(script, isFile)) return undefined
  const env: Record<string, string> = {
    ELECTRON_RUN_AS_NODE: '1',
    T3CODE_CLI_PATH: shimPath,
  }
  if (lines.some((line) => /^set\s+"T3CODE_DESKTOP_CLI_LAUNCHER=1"$/i.test(line)))
    env.T3CODE_DESKTOP_CLI_LAUNCHER = '1'
  return { command: executable, args: [script], env }
}

/** Resolve the Windows T3 CLI launcher without passing arguments through cmd.exe. */
export function t3Command(): T3CommandSpec | undefined {
  if (process.platform !== 'win32') return { command: 't3', args: [] }
  for (const directory of (process.env.PATH || '').split(delimiter)) {
    const root = directory.replace(/^"|"$/g, '')
    if (!isAbsolute(root)) continue
    const shim = join(root, 't3.cmd')
    const info = stat(shim)
    if (info?.isFile() && info.size <= 4096) {
      const parsed = parseWindowsShim(readFileSync(shim, 'utf8'), shim)
      if (parsed) return parsed
    }
    const executable = join(root, 't3.exe')
    if (stat(executable)?.isFile()) return { command: executable, args: [] }
  }
}
