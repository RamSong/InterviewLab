import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const STAMP_FILE = 'apps/server/dist/.build-stamp'
export const OUTPUT_FILES = ['apps/server/dist/server.mjs', 'apps/web/dist/index.html']
const inputs = [
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.base.json',
  'scripts/build.mjs', 'scripts/build-stamp.mjs', 'packages/shared',
  'apps/server/src', 'apps/server/package.json', 'apps/server/tsconfig.json',
  'apps/web/src', 'apps/web/public', 'apps/web/index.html', 'apps/web/vite.config.ts',
  'apps/web/package.json', 'apps/web/tsconfig.json',
]

function collect(path, files) {
  if (!statSync(path).isDirectory()) {
    files.push(path)
    return
  }
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (['dist', 'node_modules'].includes(entry.name) || entry.name.endsWith('.tsbuildinfo')) continue
    collect(`${path}/${entry.name}`, files)
  }
}

export function computeBuildStamp() {
  const files = []
  // Include emitted assets so missing or partially replaced bundles also trigger a rebuild.
  for (const path of [...inputs, OUTPUT_FILES[0], 'apps/web/dist']) {
    if (existsSync(path)) collect(path, files)
  }
  const hash = createHash('sha256')
  hash.update(JSON.stringify([process.version, process.platform, process.arch]))
  for (const path of files.sort()) {
    const bytes = readFileSync(path)
    hash.update(JSON.stringify([path, bytes.length])).update(bytes)
  }
  return hash.digest('hex')
}

export function isBuildFresh() {
  try {
    return OUTPUT_FILES.every(existsSync) && existsSync(STAMP_FILE) &&
      readFileSync(STAMP_FILE, 'utf8').trim() === computeBuildStamp()
  } catch {
    return false
  }
}

export function writeBuildStamp() {
  if (!OUTPUT_FILES.every(existsSync)) throw new Error('构建产物不完整')
  mkdirSync(dirname(STAMP_FILE), { recursive: true })
  writeFileSync(STAMP_FILE, computeBuildStamp() + '\n')
}
