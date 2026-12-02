import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const run = (...args: string[]) =>
  Bun.spawnSync([process.execPath, 'src/cli.ts', ...args], { stdout: 'pipe', stderr: 'pipe' })
test('help and version do not need T3 to be running', () => {
  const help = run('--help')
  expect(help.exitCode).toBe(0)
  expect(help.stdout.toString()).toContain('Never deletes Codex sessions')
  const version = run('--version')
  expect(version.stdout.toString().trim()).toBe('0.1.0')
})
test('invalid destructive option fails with JSON usage error', () => {
  const result = run('status', '--apply', '--json')
  expect(result.exitCode).toBe(2)
  expect(JSON.parse(result.stdout.toString()).kind).toBe('error')
})
test('closed backend fails cleanly without stack trace', () => {
  const dir = mkdtempSync(join(tmpdir(), 't3-sync-offline-test-'))
  try {
    const result = Bun.spawnSync([process.execPath, 'src/cli.ts', 'status', '--json'], {
      env: { ...process.env, T3CODE_HOME: dir },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stdout.toString()).kind).toBe('error')
    expect(result.stdout.toString()).not.toContain('stack')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
