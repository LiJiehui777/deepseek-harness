/** Assembles the stand-alone workflow platform from the Workbench sources. */
import { execFileSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { valid as validVersion } from 'semver'
import { build, Rolldown } from 'tsdown'
import ts from 'typescript'
import { clientDistribution, coversRequest } from '../packages/client/tsdown.client.ts'
import { PLATFORM_MODULES } from '../packages/client/web/src/platform.ts'
import { WORKFLOW_PLATFORM_PACKAGE, WORKFLOW_PLUGIN_REPOSITORY } from '../packages/business-workflow/workbench/src/shared/workflow-plugin-export.ts'
import { runPnpmCommand } from './compile-referenced-projects.ts'

const root = resolve(import.meta.dirname, '..')
const workflows = join(root, 'packages/business-workflow')
const workbench = join(workflows, 'workbench')
const sourcePackage = '@deepseek-ai/dsh-business-workflow-workbench'
const platformDirectory = 'dsh-business-workflow'
const harnessRange = '>=0.2.3-alpha.3'
const nodeRange = '>=24.22.3'
const engines = { node: nodeRange, dsh: harnessRange }

// These identities are provided by the official alpha.3 host. Everything
// else on the Host face, including codecs, is bundled by the packer.
const hostPeers = {
  '@deepseek-ai/cordis': '>=4.2.0-alpha.2',
  '@deepseek-ai/schemastery': '>=3.20.0-alpha.2',
  '@deepseek-ai/dsh-brand': harnessRange,
  '@deepseek-ai/dsh-credentials': harnessRange,
  '@deepseek-ai/dsh-llm': harnessRange,
  '@deepseek-ai/dsh-schedule': harnessRange,
  '@deepseek-ai/dsh-timeout': harnessRange,
  '@deepseek-ai/dsh-tools': harnessRange,
  '@deepseek-ai/dsh-typert-protocol': harnessRange,
}
const clientInject = [
  '@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-ui-renderer', '@deepseek-ai/dsh-client-ui-sidebar',
  '@deepseek-ai/dsh-client-ui-layout', '@deepseek-ai/dsh-api-remotes', '@deepseek-ai/dsh-client-ui-conversation',
  '@deepseek-ai/dsh-client-ui-session',
]
const typePeers = [
  '@deepseek-ai/dsh-agent', '@deepseek-ai/dsh-session', '@deepseek-ai/dsh-scope',
  '@deepseek-ai/dsh-storage-domain', '@deepseek-ai/dsh-client-ui-slots', ...clientInject,
]
const typePeerRanges = { ...Object.fromEntries(typePeers.map(name => [name, harnessRange])), zod: '^4.4.3' }
const hostExternals = new Set(Object.keys(hostPeers))
const browserExternals = new Set<string>(PLATFORM_MODULES.filter(name => name !== 'zod'))
const codeEntrypoints = ['index', 'typert.host', 'typert.remote-client']
const declarations = ['core', 'runtime-sqlite', 'workbench'] as const
const internalSources = new Map([
  ['@deepseek-ai/dsh-business-workflow-core', join(workflows, 'core/lib/types/index.js')],
  ['@deepseek-ai/dsh-business-workflow-core/control-wire', join(workflows, 'core/lib/types/control-wire.js')],
  ['@deepseek-ai/dsh-business-workflow-runtime-sqlite', join(workflows, 'runtime-sqlite/lib/types/index.js')],
])

function hostExternal(id: string): boolean {
  return isBuiltin(id) || coversRequest(hostExternals, id) || hostExternals.has(id.split('/').slice(0, 2).join('/'))
}

function distributionSource(): Rolldown.Plugin {
  return {
    name: 'workflow-platform-distribution',
    resolveId(source) { return internalSources.get(source) ?? null },
    transform(code, id) {
      if (!id.startsWith(workbench + sep) || !code.includes(sourcePackage)) return null
      if (/[/\\]typert\.(?:host|remote-client)\.js$/u.test(id)) {
        return code.replaceAll(sourcePackage, WORKFLOW_PLATFORM_PACKAGE)
      }
      const literal = /(['"])@deepseek-ai\/dsh-business-workflow-workbench\1/gu
      return code.replaceAll(literal, JSON.stringify(WORKFLOW_PLATFORM_PACKAGE))
    },
  }
}

function manifest(version: string, repository: string) {
  const namedExport = (types: string, target: string) => ({ types: './lib/' + types, default: './lib/' + target })
  return {
    name: WORKFLOW_PLATFORM_PACKAGE, version, type: 'module', license: 'MIT',
    description: 'Business workflow workbench, approval and durable execution for DeepSeek Harness',
    engines,
    repository: { type: 'git', url: repository, directory: platformDirectory },
    main: './lib/index.js',
    types: './lib/types/index.d.ts',
    exports: {
      '.': namedExport('types/index.d.ts', 'index.js'),
      './client': namedExport('types/client/index.d.ts', 'client.js'),
      './typert': namedExport('typert.host.d.ts', 'typert.host.js'),
      './remote': namedExport('typert.remote-client.d.ts', 'typert.remote-client.js'),
      './types': namedExport('types/public.d.ts', 'types.js'),
      './cordis.patch.yml': './cordis.patch.yml',
      './package.json': './package.json',
    },
    dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web', inject: clientInject } },
    peerDependencies: { ...hostPeers, ...typePeerRanges },
    peerDependenciesMeta: Object.fromEntries(Object.keys(typePeerRanges).map(name => [name, { optional: true }])),
  }
}

async function emitHost(library: string): Promise<void> {
  const entries = {
    index: join(workbench, 'lib/types/index.js'),
    'typert.host': join(workbench, 'lib/typert.host.js'),
    'typert.remote-client': join(workbench, 'lib/typert.remote-client.js'),
  }
  for (const [name, input] of Object.entries(entries)) {
    const bundle = await Rolldown.rolldown({ input, platform: 'node', external: hostExternal, plugins: [distributionSource()] })
    try {
      await bundle.write({ format: 'esm', file: join(library, name + '.js'), codeSplitting: false })
    } finally {
      await bundle.close()
    }
  }
}

async function emitClient(library: string): Promise<void> {
  const browser = clientDistribution(workbench, WORKFLOW_PLATFORM_PACKAGE, ['zod'])
  await build({
    ...browser, config: false, cwd: workbench, outDir: library, sourcemap: false,
    plugins: [distributionSource(), browser.plugins],
  })
}

function declarationSource(text: string, file: string, types: string): string {
  const modules = /(['"])(@deepseek-ai\/dsh-business-workflow-(?:core|runtime-sqlite))(\/control-wire)?\1/gu
  const published = text.replaceAll(sourcePackage, WORKFLOW_PLATFORM_PACKAGE)
  return published.replace(modules, (_match, _quote: string, name: string, subpath: string | undefined) => {
    const target = join(types, 'internal', name.replace('@deepseek-ai/dsh-business-workflow-', ''),
      subpath === '/control-wire' ? 'control-wire.js' : 'index.js')
    const specifier = relative(dirname(file), target).split(sep).join('/')
    return JSON.stringify(specifier.startsWith('.') ? specifier : './' + specifier)
  }).replace(/^\/\/# sourceMappingURL=.*$\n?/gmu, '').trimEnd() + '\n'
}

async function emitTypes(library: string): Promise<void> {
  const types = join(library, 'types')
  for (const name of declarations) {
    const source = join(workflows, name, 'lib/types')
    const target = name === 'workbench' ? types : join(types, 'internal', name)
    for (const entry of await readdir(source, { recursive: true })) {
      if (!entry.endsWith('.d.ts')) continue
      const file = join(target, entry)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, declarationSource(await readFile(join(source, entry), 'utf8'), file, types))
    }
  }
  for (const name of ['typert.host', 'typert.remote-client']) {
    const file = join(library, name + '.d.ts')
    await writeFile(file, declarationSource(await readFile(join(workbench, 'lib', name + '.d.ts'), 'utf8'), file, types))
  }
  await writeFile(join(types, 'public.d.ts'), "export type * from './shared/runtime.js'\n"
    + "export type { WorkflowActionDefinition, WorkflowActionExecution, WorkflowActionRegistry } from './host/action-registry.js'\n"
    + "export type { WorkflowPackageRegistry } from './host/workflow-package-registry.js'\n")
  await writeFile(join(library, 'types.js'), 'export {}\n')
}

function moduleReferences(source: string, file: string, browser: boolean): void {
  const code = ts.createSourceFile(file, source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS)
  const registrations = new Set<string>()
  const check = (name: string): void => {
    const allowed = browser ? coversRequest(browserExternals, name) : hostExternal(name)
    if (!allowed) throw new Error(file + ' references unavailable module ' + name)
  }
  const visit = (node: ts.Node): void => {
    const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier : undefined
    if (specifier && ts.isStringLiteralLike(specifier)) check(specifier.text)
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(code)
      if (callee === 'window.__ModuleLoader__.load' && browser) {
        const registration = node.arguments[0]
        if (registration && ts.isObjectLiteralExpression(registration)) {
          for (const property of registration.properties) {
            if (ts.isPropertyAssignment(property) && property.name.getText(code) === 'id' && ts.isStringLiteralLike(property.initializer)) {
              registrations.add(property.initializer.text)
            }
          }
        }
      }
      if (callee === 'require' || callee === 'require.async' || callee === 'import') {
        const argument = node.arguments[0]
        if (!argument || !ts.isStringLiteralLike(argument)) throw new Error(file + ' has a dynamic module reference')
        check(argument.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(code)
  if (browser && !registrations.has(WORKFLOW_PLATFORM_PACKAGE)) {
    throw new Error('The browser factory does not register ' + WORKFLOW_PLATFORM_PACKAGE)
  }
  if (source.includes('workspace:*')) throw new Error(file + ' retains a workspace dependency')
  if (source.includes(sourcePackage)) throw new Error(file + ' retains its workspace identity')
}

async function verifyOutput(directory: string, metadata: ReturnType<typeof manifest>): Promise<void> {
  for (const target of Object.values(metadata.exports)) {
    for (const path of typeof target === 'string' ? [target] : [target.types, target.default]) {
      if (!(await lstat(join(directory, path))).isFile()) throw new Error('Missing export ' + path)
    }
  }
  for (const name of [...codeEntrypoints, 'client']) {
    const file = 'lib/' + name + '.js'
    const absolute = join(directory, file)
    execFileSync(process.execPath, ['--check', absolute], { stdio: 'inherit' })
    moduleReferences(await readFile(absolute, 'utf8'), file, name === 'client')
  }
}

const patch = [
  '- insert:', '    - id: business-workflow', '      name: ' + JSON.stringify(WORKFLOW_PLATFORM_PACKAGE),
  '      config:', '        engine: typescript', '        tenantId: dh-business',
  '        requestTimeoutMs: 15000', '        pollIntervalMs: 1000', '        analysisTimeoutMs: 180000',
  '        lockDurationMs: 300000', '        maxTemplates: 32', '',
].join('\n')

async function emitMetadata(directory: string, metadata: ReturnType<typeof manifest>): Promise<void> {
  const { version, repository } = metadata
  const title = { en: 'Business workflow platform', 'zh-cn': '业务工作流平台' }
  const description = {
    en: 'Design, publish and run business workflows with approval and durable checkpoints.',
    'zh-cn': '编排、发布和运行带审批和持久检查点的业务工作流',
  }
  const market = {
    name: WORKFLOW_PLATFORM_PACKAGE, title, description, repository: { url: repository.url, directory: platformDirectory },
    metadata: { category: 'workflow', keywords: ['workflow', 'approval'], labels: [] },
    versions: [{ version, publishTimestamp: 0, source: {
      type: 'git', url: repository.url, path: platformDirectory, commit: '0'.repeat(40),
    }, engines }],
  }
  const files = {
    'package.json': JSON.stringify(metadata, null, 2) + '\n',
    'cordis.patch.yml': patch,
    'index-entry.json': JSON.stringify(market, null, 2) + '\n',
    'README.md': [
      '# Business workflow platform', '', description.en, '',
      'Install and enable ' + WORKFLOW_PLATFORM_PACKAGE + ' in a DeepSeek Harness Web profile with DH '
        + harnessRange + ' and Node.js ' + nodeRange + '. Open **Workflows** to create a workflow or enable content packages.', '',
      'The platform uses the profile’s routed storage domains. Official profiles use their atomic JSON store by default. '
        + 'Enhanced profiles can reuse their existing SQLite route and tenant data.', '',
      'The public types for content and action providers are available from ' + WORKFLOW_PLATFORM_PACKAGE + '/types.', '',
      'To list this release in the intranet market, add the directory to the plugin repository, set the commit and publication time '
        + 'in index-entry.json, then copy the entry into the market index.', '',
    ].join('\n'),
    'README.zh.md': [
      '# 业务工作流平台', '', description['zh-cn'], '',
      '在 DH ' + harnessRange + '、Node.js ' + nodeRange + ' 的 Web 配置中安装并启用 ' + WORKFLOW_PLATFORM_PACKAGE
        + '。在「工作流」中编排流程或启用内容插件。', '',
      '平台使用宿主的存储域路由。官方配置默认使用原子写入的 JSON 存储，增强版可继续使用已有 SQLite 路由和租户数据。', '',
      '内容插件与动作插件的类型声明位于 ' + WORKFLOW_PLATFORM_PACKAGE + '/types。', '',
      '上架时将本目录放入内网插件仓库，填写 index-entry.json 中的实际提交号和发布时间，再把条目加入市场索引。', '',
    ].join('\n'),
  }
  await Promise.all(Object.entries(files).map(([name, value]) => writeFile(join(directory, name), value)))
}

async function replaceOutput(directory: string, staged: string, scratch: string): Promise<void> {
  const previous = await readFile(join(directory, 'package.json'), 'utf8').catch((error: unknown) => {
    if (!(error instanceof Error) || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  })
  if (previous === undefined) {
    await rename(staged, directory)
    return
  }
  const prior = JSON.parse(previous) as { name?: string }
  if (prior.name !== WORKFLOW_PLATFORM_PACKAGE) throw new Error('Output directory belongs to a different package')
  const backup = join(scratch, 'previous')
  await rename(directory, backup)
  try {
    await rename(staged, directory)
  } catch (error) {
    await rename(backup, directory)
    throw error
  }
}

const { values } = parseArgs({ options: { out: { type: 'string' }, version: { type: 'string' }, 'repo-url': { type: 'string' } } })
const version = values.version ?? '1.0.0'
const repository = new URL(values['repo-url'] ?? WORKFLOW_PLUGIN_REPOSITORY)
if (validVersion(version) !== version) throw new Error('--version must be a semantic version')
if (!['http:', 'https:', 'ssh:'].includes(repository.protocol) || repository.password || repository.search || repository.hash) {
  throw new Error('--repo-url must identify a Git repository without a password, query, or fragment')
}
const output = resolve(values.out ?? join(root, '.local/dist', platformDirectory))
const metadata = manifest(version, repository.href)

runPnpmCommand(root, ['exec', 'tsx', 'scripts/generate-typert.ts'])
runPnpmCommand(root, ['exec', 'tsc', '-b', relative(root, workbench)])
await mkdir(dirname(output), { recursive: true })
const scratch = await mkdtemp(join(dirname(output), '.workflow-platform-'))
const staged = join(scratch, platformDirectory)
const library = join(staged, 'lib')
try {
  await mkdir(library, { recursive: true })
  await emitHost(library)
  await emitClient(library)
  await emitTypes(library)
  await emitMetadata(staged, metadata)
  await verifyOutput(staged, metadata)
  await replaceOutput(output, staged, scratch)
  const files = await readdir(output, { recursive: true, withFileTypes: true })
  let bytes = 0
  for (const file of files) {
    if (file.isFile()) bytes += (await lstat(join(file.parentPath, file.name))).size
  }
  process.stdout.write(WORKFLOW_PLATFORM_PACKAGE + ' ' + version + ' · ' + String(bytes) + ' bytes · ' + output + '\n')
} finally {
  await rm(scratch, { recursive: true, force: true })
}
