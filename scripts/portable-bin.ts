import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Valid as both a POSIX launcher and JavaScript. An explicit runtime can
// execute the bundle directly; a shell invocation falls back from Node to Bun.
// Deno's installer supplies its own permission-aware launcher.
const header = `#!/bin/sh
':' //; if command -v node >/dev/null 2>&1 && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||a===22&&b>=13?0:1)' >/dev/null 2>&1; then exec node "$0" "$@"; elif command -v bun >/dev/null 2>&1; then exec bun --bun "$0" "$@"; else printf '%s\\n' 't3-sync: install Node.js 22.13+ or Bun 1.4.4+, or use the Deno installer.' >&2; exit 127; fi
`

for (const name of ['cli.js', 'legacy.js']) {
  const path = join('lib', name)
  const source = readFileSync(path, 'utf8')
  if (!source.startsWith('#!/usr/bin/env node\n')) {
    throw Error(`Unexpected executable header in ${name}`)
  }
  writeFileSync(path, header + source.slice(source.indexOf('\n') + 1), { mode: 0o755 })
}
