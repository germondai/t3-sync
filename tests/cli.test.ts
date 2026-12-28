import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import pkg from '../package.json' with { type: 'json' }
import { supportedRuntime } from '../src/runtime.ts'
import { parseWindowsShim } from '../src/t3-command.ts'

const runtimeArgs = process.versions.deno ? ['run', '-A'] : []
const entry = process.env.T3_SYNC_TEST_ENTRY || 'src/cli.ts'
const run = (...args: string[]) =>
  spawnSync(process.execPath, [...runtimeArgs, entry, ...args], { encoding: 'utf8' })
test('help and version do not need T3 to be running', () => {
  const help = run('--help')
  assert.equal(help.status, 0)
  assert.match(help.stdout, /Never deletes original sessions/)
  const version = run('--version')
  assert.equal(version.stdout.trim(), pkg.version)
})
test('invalid destructive option fails with JSON usage error', () => {
  const result = run('status', '--apply', '--json')
  assert.equal(result.status, 2)
  assert.equal(JSON.parse(result.stdout.toString()).kind, 'error')
})
test('closed backend fails cleanly without stack trace', () => {
  const dir = mkdtempSync(join(tmpdir(), 't3-sync-offline-test-'))
  try {
    if (process.platform === 'win32')
      writeFileSync(join(dir, 't3.cmd'), `@echo off\r\n"${process.execPath}" %*`)
    else writeFileSync(join(dir, 't3'), '#!/bin/sh\necho fixture-t3\n', { mode: 0o755 })
    const result = spawnSync(process.execPath, [...runtimeArgs, entry, 'status', '--json'], {
      env: { ...process.env, T3CODE_HOME: dir, PATH: dir },
      encoding: 'utf8',
    })
    assert.equal(result.status, 1)
    assert.deepEqual(JSON.parse(result.stdout.toString()), {
      kind: 'error',
      error: 'T3 Code is not running. Open T3 Code and retry.',
    })
    assert.doesNotMatch(result.stdout, /stack/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('npm executable runs directly with Node on PATH', {
  skip:
    !process.env.T3_SYNC_TEST_ENTRY ||
    !!process.versions.deno ||
    !!process.versions.bun ||
    process.platform === 'win32',
}, () => {
  const dir = mkdtempSync(join(tmpdir(), 't3-sync-portable-bin-'))
  try {
    symlinkSync(process.execPath, join(dir, 'node'))
    symlinkSync(resolve(entry), join(dir, 't3-sync'))
    const launch = () =>
      spawnSync('t3-sync', ['--version'], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
      })
    const result = launch()
    assert.equal(result.status, 0)
    assert.equal(result.stdout.trim(), pkg.version)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runtime floors accept patched versions and reject older releases', () => {
  for (const node of ['22.23.5', '24.22.3', '26.13.1', '26.14.0'])
    assert.equal(supportedRuntime({ node }), true)
  for (const node of ['22.23.4', '24.22.2', '26.13.0', '23.99.0'])
    assert.equal(supportedRuntime({ node }), false)
  assert.equal(supportedRuntime({ node: '22.0.0', bun: '1.4.5' }), true)
  assert.equal(supportedRuntime({ node: '26.14.0', bun: '1.4.4' }), false)
  assert.equal(supportedRuntime({ node: '22.0.0', deno: '2.9.8' }), true)
  assert.equal(supportedRuntime({ node: '26.14.0', deno: '2.9.7' }), false)
})

test('parseWindowsShim supports standalone and T3 Desktop launchers safely', () => {
  const shimPath = 'C:\\Users\\fixture\\.t3\\bin\\t3.cmd'
  const exe = 'C:\\Users\\fixture\\AppData\\Local\\Programs\\t3code\\T3 Code (Beta).exe'
  const asar = 'C:\\Users\\fixture\\AppData\\Local\\Programs\\t3code\\resources\\server.asar'
  const asarBin = `${asar}\\apps\\server\\dist\\bin.mjs`
  const unpackedBin = 'C:\\Users\\fixture\\AppData\\Local\\Programs\\t3code\\bin.mjs'
  const existing = new Set([exe, asar, unpackedBin])
  const isFile = (path: string) => existing.has(path)

  assert.deepEqual(parseWindowsShim(`@echo off\r\n"${exe}" %*\r\n`, shimPath, isFile), {
    command: exe,
    args: [],
  })

  const desktopShim = [
    '@echo off',
    'rem Written by T3 Code: runs the desktop app bundled t3 CLI.',
    'setlocal EnableExtensions DisableDelayedExpansion',
    `set "T3CODE_CLI_PATH=${shimPath}"`,
    'if not defined T3CODE_HOME set "T3CODE_HOME=C:\\Users\\fixture\\.t3"',
    'set "ELECTRON_RUN_AS_NODE=1"',
    'set "T3CODE_DESKTOP_CLI_LAUNCHER=1"',
    `if exist "${exe}" goto run`,
    'exit /b 127',
    ':run',
    `"${exe}" "${asarBin}" %*`,
    'set "t3_exit=%ERRORLEVEL%"',
    'exit /b %t3_exit%',
  ].join('\r\n')

  assert.deepEqual(parseWindowsShim(desktopShim, shimPath, isFile), {
    command: exe,
    args: [asarBin],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      T3CODE_CLI_PATH: shimPath,
      T3CODE_DESKTOP_CLI_LAUNCHER: '1',
    },
  })

  const unpackedShim = [
    '@echo off',
    'set "ELECTRON_RUN_AS_NODE=1"',
    `"${exe}" "${unpackedBin}" %*`,
  ].join('\r\n')

  assert.deepEqual(parseWindowsShim(unpackedShim, shimPath, isFile), {
    command: exe,
    args: [unpackedBin],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      T3CODE_CLI_PATH: shimPath,
    },
  })

  // Missing ELECTRON_RUN_AS_NODE, missing executable or archive, or unsafe script paths are rejected.
  assert.equal(
    parseWindowsShim(`@echo off\r\n"${exe}" "${asarBin}" %*\r\n`, shimPath, isFile),
    undefined,
  )
  assert.equal(
    parseWindowsShim(desktopShim, shimPath, (path) => path === exe),
    undefined,
  )
  assert.equal(
    parseWindowsShim(desktopShim, shimPath, (path) => path === asar),
    undefined,
  )
  assert.equal(
    parseWindowsShim(
      `@echo off\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"${exe}" "${asar}\\..\\bin.mjs" %*\r\n`,
      shimPath,
      isFile,
    ),
    undefined,
  )
  assert.equal(
    parseWindowsShim(
      `@echo off\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"${exe}" "C:\\Users\\fixture\\bad.cmd" %*\r\n`,
      shimPath,
      () => true,
    ),
    undefined,
  )
  assert.equal(
    parseWindowsShim(
      `@echo off\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"${exe}" "${unpackedBin}" %*\r\n"${exe}" "${unpackedBin}" %*\r\n`,
      shimPath,
      isFile,
    ),
    undefined,
  )
})

test('Windows desktop t3.cmd launcher works in doctor without cmd.exe', {
  skip: process.platform !== 'win32' || !!process.versions.deno,
}, () => {
  const dir = mkdtempSync(join(tmpdir(), 't3-sync-win-desktop-shim-'))
  try {
    const script = join(dir, 'fake-t3.mjs')
    writeFileSync(
      script,
      'if (process.env.ELECTRON_RUN_AS_NODE !== "1") process.exit(2)\nif (process.argv.includes("--version")) console.log("t3 v0.1.13-fixture")\n',
    )
    const shim = join(dir, 't3.cmd')
    writeFileSync(
      shim,
      [
        '@echo off',
        'setlocal EnableExtensions DisableDelayedExpansion',
        `set "T3CODE_CLI_PATH=${shim}"`,
        'set "ELECTRON_RUN_AS_NODE=1"',
        'set "T3CODE_DESKTOP_CLI_LAUNCHER=1"',
        `"${process.execPath}" "${script}" %*`,
      ].join('\r\n'),
    )
    const result = spawnSync(process.execPath, [...runtimeArgs, entry, 'doctor', '--json'], {
      env: { ...process.env, T3CODE_HOME: dir, PATH: dir },
      encoding: 'utf8',
    })
    const payload = JSON.parse(result.stdout.toString())
    const t3Check = payload.checks.find((item: { name: string }) => item.name === 't3')
    assert.deepEqual(t3Check, { name: 't3', ok: true, detail: 't3 v0.1.13-fixture' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
