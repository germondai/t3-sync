// Security patch floors for supported release lines. Keep docs and CI in sync.
export const nodeMinimums = { 22: '22.23.5', 24: '24.22.3', 26: '26.13.1' }
const bunMinimum = '1.4.5'
const denoMinimum = '2.9.8'
export const runtimeRequirement = `Node.js ${Object.values(nodeMinimums)
  .map((v) => `${v}+`)
  .join(', ')} (supported LTS lines), Bun ${bunMinimum}+, or Deno ${denoMinimum}+`

function atLeast(version: string, minimum: string): boolean {
  const parts = version.split('.').map(Number)
  const required = minimum.split('.').map(Number)
  for (let i = 0; i < required.length; i++) {
    if (!Number.isInteger(parts[i])) return false
    if (parts[i] !== required[i]) return parts[i] > required[i]
  }
  return true
}

export function supportedRuntime(versions: Partial<NodeJS.ProcessVersions>): boolean {
  if (versions.deno) return atLeast(versions.deno, denoMinimum)
  if (versions.bun) return atLeast(versions.bun, bunMinimum)
  if (!versions.node) return false
  const major = Number(versions.node.split('.')[0]) as keyof typeof nodeMinimums
  const minimum = nodeMinimums[major]
  return !!minimum && atLeast(versions.node, minimum)
}
