import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const runtimeArgs = process.versions.deno ? ['run', '-A'] : []
const entry = process.env.T3_SYNC_TEST_ENTRY || 'src/cli.ts'
const run = (...args: string[]) =>
  spawnSync(process.execPath, [...runtimeArgs, entry, ...args], { encoding: 'utf8' })
test('help and version do not need T3 to be running', () => {
  const help = run('--help')
  assert.equal(help.status, 0)
  assert.match(help.stdout, /Never deletes original sessions/)
  const version = run('--version')
  assert.equal(version.stdout.trim(), '0.1.0')
})
test('invalid destructive option fails with JSON usage error', () => {
  const result = run('status', '--apply', '--json')
  assert.equal(result.status, 2)
  assert.equal(JSON.parse(result.stdout.toString()).kind, 'error')
})
test('closed backend fails cleanly without stack trace', () => {
  const dir = mkdtempSync(join(tmpdir(), 't3-sync-offline-test-'))
  try {
    const result = spawnSync(process.execPath, [...runtimeArgs, entry, 'status', '--json'], {
      env: { ...process.env, T3CODE_HOME: dir },
      encoding: 'utf8',
    })
    assert.equal(result.status, 1)
    assert.equal(JSON.parse(result.stdout.toString()).kind, 'error')
    assert.doesNotMatch(result.stdout, /stack/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('packaged global launcher works with only the selected JS runtime on PATH', {
  skip: !process.env.T3_SYNC_TEST_ENTRY || !!process.versions.deno || process.platform === 'win32',
}, () => {
  const dir = mkdtempSync(join(tmpdir(), 't3-sync-portable-bin-'))
  try {
    const name = process.versions.bun ? 'bun' : 'node'
    symlinkSync(process.execPath, join(dir, name))
    symlinkSync(resolve(entry), join(dir, 't3-sync'))
    const launch = () =>
      spawnSync('t3-sync', ['--version'], {
        encoding: 'utf8',
        env: { ...process.env, PATH: dir },
      })
    const result = launch()
    assert.equal(result.status, 0)
    assert.equal(result.stdout.trim(), '0.1.0')
    if (name === 'bun') {
      // An outdated Node on PATH must not prevent supported Bun from running.
      writeFileSync(join(dir, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
      const fallback = launch()
      assert.equal(fallback.status, 0)
      assert.equal(fallback.stdout.trim(), '0.1.0')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
