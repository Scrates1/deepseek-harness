import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'

const packageRequire = createRequire(new URL('../package.json', import.meta.url))
const entryPackageName = 'node-addon-require-builtin'
const customLoaderName = 'node-addon-native-custom-loader'
const entryManifest = packageRequire.resolve(`${entryPackageName}/package.json`)
const entryRequire = createRequire(entryManifest)
const customLoader = entryRequire(customLoaderName) as {
  optionalPackageName(packagePrefix: string): string
}
const platformPackageName = customLoader.optionalPackageName(entryPackageName)
const packageManifests = {
  entry: entryManifest,
  customLoader: entryRequire.resolve(`${customLoaderName}/package.json`),
  platform: entryRequire.resolve(`${platformPackageName}/package.json`),
}
const internalSource = fileURLToPath(new URL('../../../vendor/loader/src/internal.ts', import.meta.url))

function copyPackage(manifest: string, destination: string): void {
  const source = dirname(manifest)
  mkdirSync(destination, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue
    cpSync(join(source, entry.name), join(destination, entry.name), { recursive: true })
  }
}

function linkPackage(target: string, link: string): void {
  mkdirSync(dirname(link), { recursive: true })
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
}

const tempRoots: string[] = []

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function createFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-native-loader-layout-'))
  tempRoots.push(root)
  const loaderDir = join(root, 'loader')
  const entryDir = join(root, 'store', 'entry', 'node_modules', entryPackageName)
  const customLoaderDir = join(root, 'store', 'custom-loader', 'node_modules', customLoaderName)
  const platformDir = join(root, 'store', 'platform', 'node_modules', platformPackageName)

  // Separate real package roots reproduce pnpm's global virtual store: the
  // entry package owns both dependency links, while the custom loader's
  // ancestor search paths contain no platform package.
  copyPackage(packageManifests.entry, entryDir)
  copyPackage(packageManifests.customLoader, customLoaderDir)
  copyPackage(packageManifests.platform, platformDir)
  linkPackage(entryDir, join(loaderDir, 'node_modules', entryPackageName))
  linkPackage(customLoaderDir, join(entryDir, 'node_modules', customLoaderName))
  linkPackage(platformDir, join(entryDir, 'node_modules', platformPackageName))
  linkPackage(customLoaderDir, join(platformDir, 'node_modules', customLoaderName))
  const internalJavaScript = ts.transpileModule(readFileSync(internalSource, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2024 },
  }).outputText
  writeFileSync(join(loaderDir, 'internal.mjs'), internalJavaScript)
  writeFileSync(join(loaderDir, 'probe.mjs'), [
    'import { createRequire } from \'node:module\'',
    'import { ModuleLoader } from \'./internal.mjs\'',
    'const require = createRequire(import.meta.url)',
    'let directError',
    `try { require(${JSON.stringify(entryPackageName)}) } catch (error) { directError = error }`,
    'if (!String(directError?.message).includes(\'No usable native binding\')) {',
    '  throw new Error(`fixture did not reproduce the isolated native binding failure: ${String(directError?.stack)}`)',
    '}',
    'const loader = ModuleLoader.fromInternal()',
    'process.stdout.write(`${loader?.version ?? \'unavailable\'}\\n`)',
    '',
  ].join('\n'))
  return loaderDir
}

async function runProbe(loaderDir: string, overrides: Record<string, string> = {}) {
  const env = { ...process.env }
  delete env.NODE_OPTIONS
  delete env.NODE_PATH
  delete env.NARB_BACKEND
  delete env.NARB_DISABLE_LOCAL_BUILD
  delete env.NARB_DISABLE_NATIVE_CACHE
  delete env.NARB_DISABLE_OPTIONAL_PACKAGE
  delete env.NARB_NATIVE_CACHE_DIR
  env.NARB_DISABLE_NATIVE_CACHE = '1'
  Object.assign(env, overrides)
  return execa(process.execPath, [join(loaderDir, 'probe.mjs')], {
    cwd: loaderDir,
    env,
    extendEnv: false,
    reject: false,
  })
}

describe('Node internal loader native bridge', () => {
  it('loads the platform package when pnpm keeps it outside the custom loader search path', async () => {
    const result = await runProbe(createFixture())

    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.stdout).toMatch(/^v[12]$/u)
    expect(result.stderr).toBe('')
  })

  it('respects the native loader optional-package opt-out', async () => {
    const result = await runProbe(createFixture(), {
      NARB_DISABLE_LOCAL_BUILD: '1',
      NARB_DISABLE_OPTIONAL_PACKAGE: '1',
    })

    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.stdout).toBe('unavailable')
    expect(result.stderr).toBe('')
  })
})
