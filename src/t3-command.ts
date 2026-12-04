import { readFileSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { stat } from './storage.ts'

/** Resolve the standalone Windows launcher without passing arguments through cmd.exe. */
export function t3Command(): string | undefined {
  if (process.platform !== 'win32') return 't3'
  for (const directory of (process.env.PATH || '').split(delimiter)) {
    const root = directory.replace(/^"|"$/g, '')
    if (!isAbsolute(root)) continue
    const shim = join(root, 't3.cmd')
    const info = stat(shim)
    if (info?.isFile() && info.size <= 4096) {
      const target = /^@echo off\r?\n"([^"]+)" %\*\s*$/.exec(readFileSync(shim, 'utf8'))?.[1]
      if (target && isAbsolute(target) && /\.exe$/i.test(target) && stat(target)?.isFile())
        return target
    }
    const executable = join(root, 't3.exe')
    if (stat(executable)?.isFile()) return executable
  }
}
