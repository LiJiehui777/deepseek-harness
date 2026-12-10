/** Exercise the exported platform against an independently built official checkout. */
import { execFile } from 'node:child_process'
import { glob, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { exampleDirectory } from './workflow-package-fixtures.ts'

const run = promisify(execFile)
const repository = resolve(import.meta.dirname, '../../../..')
const official = process.env.DSH_OFFICIAL_WORKSPACE
const platform = '@ztt/dsh-business-workflow'

async function prepareOfficialPeerLinks(checkout: string, directory: string): Promise<void> {
  const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')) as {
    name: string
    peerDependencies: Record<string, string>
  }
  expect(manifest.name).toBe(platform)
  const names = new Set(Object.keys(manifest.peerDependencies))
  // The official scaffold models file: dependencies with symlinks. Supply Node
  // with the same peer links a package manager places beside a published bundle.
  for await (const path of glob(['apps/*/package.json', 'vendor/*/package.json', 'packages/*/*/package.json'], { cwd: checkout })) {
    const absolute = join(checkout, path)
    const { name } = JSON.parse(await readFile(absolute, 'utf8')) as { name?: string }
    if (!name || !names.delete(name)) continue
    const link = join(directory, 'node_modules', name)
    await mkdir(dirname(link), { recursive: true })
    await symlink(dirname(absolute), link, 'junction')
  }
  const officialRequire = createRequire(join(checkout, 'package.json'))
  for (const name of names) {
    const manifestPath = officialRequire.resolve(name + '/package.json')
    const link = join(directory, 'node_modules', name)
    await mkdir(dirname(link), { recursive: true })
    await symlink(dirname(manifestPath), link, 'junction')
  }
}

async function verifyPublishedTypes(checkout: string, output: string): Promise<void> {
  const consumer = join(output, 'type-consumer.mts')
  await writeFile(consumer, [
    "import type { Context } from '@deepseek-ai/cordis'",
    "import type { WorkflowPackageRegistration, WorkflowActionDefinition } from '@ztt/dsh-business-workflow/types'",
    "import type { TYPERT_REMOTE } from '@ztt/dsh-business-workflow/remote'",
    'declare const context: Context',
    'declare const definition: WorkflowActionDefinition',
    'declare const draft: WorkflowPackageRegistration',
    'declare const descriptor: typeof TYPERT_REMOTE',
    'context.workflowPackages.register(draft)',
    'context.workflowActions.register(definition)',
    'const pkg: string = descriptor.package',
    'void pkg',
    '',
  ].join('\n'))
  await run('pnpm', ['exec', 'tsc', '--ignoreConfig', '--noEmit', '--strict', '--module', 'nodenext', '--target', 'esnext',
    '--typeRoots', join(checkout, 'node_modules/@types'), '--types', 'node', consumer], { cwd: checkout, maxBuffer: 2 * 1024 * 1024 })
}

it.runIf(official !== undefined)('packages and runs the stand-alone platform in official DH alpha.3', async () => {
  if (!official) throw new Error('DSH_OFFICIAL_WORKSPACE must point to a built, clean official alpha.3 checkout')
  const checkout = resolve(official)
  const [manifest, officialRemotes] = await Promise.all([
    readFile(join(checkout, 'apps/cli/package.json'), 'utf8'),
    readFile(join(checkout, 'packages/api/remotes/src/client/index.ts'), 'utf8'),
  ])
  const host = JSON.parse(manifest) as { version?: string }
  expect(host.version).toBe('0.2.3-alpha.3')
  expect(officialRemotes).not.toContain('businessWorkflowsRemote')

  const scratch = await mkdtemp(join(tmpdir(), 'dsh-official-workflows-'))
  const output = join(scratch, 'platform')
  const name = 'external-workflow-platform-' + randomUUID() + '.e2e.ts'
  const testPath = join(checkout, 'apps/web/tests', name)
  try {
    await run('pnpm', ['run', 'pack:workflow-plugin', '--out', output, '--version', '1.0.1',
      '--repo-url', 'https://example.invalid/intranet/ds-plugin.git'], { cwd: repository, maxBuffer: 2 * 1024 * 1024 })
    const packageJson = JSON.parse(await readFile(join(output, 'package.json'), 'utf8')) as {
      version: string
      repository: { url: string }
      exports: Record<string, string | Record<string, string>>
    }
    expect(packageJson.version).toBe('1.0.1')
    expect(packageJson.repository.url).toBe('https://example.invalid/intranet/ds-plugin.git')
    expect(Object.keys(packageJson.exports).sort())
      .toEqual(['.', './client', './cordis.patch.yml', './package.json', './remote', './typert', './types'])
    for (const target of Object.values(packageJson.exports)) {
      for (const path of typeof target === 'string' ? [target] : Object.values(target)) {
        expect((await readFile(join(output, path))).byteLength).toBeGreaterThan(0)
      }
    }
    await prepareOfficialPeerLinks(checkout, output)
    await verifyPublishedTypes(checkout, output)
    const fixture = await readFile(join(import.meta.dirname, 'fixtures/standalone-platform-web.fixture.ts'), 'utf8')
    await writeFile(testPath, fixture.replaceAll('../../../../../apps/web/tests/scaffold.ts', './scaffold.ts'), { flag: 'wx' })
    const result = await run('pnpm', ['run', 'test:web:built', name], {
      cwd: checkout, timeout: 150_000, maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, DSH_SNAPSHOT: 'replay', DSH_WORKFLOW_PLATFORM_FIXTURE: output, DSH_WORKFLOW_SAMPLE_FIXTURE: exampleDirectory },
    })
    expect(result.stdout).toContain('1 passed')
    process.stdout.write(result.stdout)
  } catch (error) {
    if (error && typeof error === 'object' && 'stderr' in error) {
      throw new Error('Official workflow platform acceptance failed\n' + String(error.stderr)
        + ('stdout' in error ? '\n' + String(error.stdout) : ''), { cause: error })
    }
    throw error
  } finally {
    await rm(testPath, { force: true })
    await rm(scratch, { recursive: true, force: true })
  }
}, 240_000)
