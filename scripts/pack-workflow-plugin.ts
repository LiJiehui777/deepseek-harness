/** Export a workflow draft as a directory installable by the DH plugin loader. */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { parseDraft } from '../packages/business-workflow/workbench/src/shared/draft.ts'
import { buildWorkflowPlugin, workflowPluginExportDefaults } from '../packages/business-workflow/workbench/src/shared/workflow-plugin-export.ts'

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  out: { type: 'string' }, pkg: { type: 'string' }, id: { type: 'string' }, version: { type: 'string' },
  dir: { type: 'string' }, commit: { type: 'string' }, 'repo-url': { type: 'string' },
} })
const source = positionals[0]
if (positionals.length !== 1 || !source || !values.out) {
  throw new Error('Usage: workflow:pack-plugin <draft.json> --out <directory> [--pkg @ztt/wf-example]'
    + ' [--id ztt.example] [--version 1.0.0] [--dir wf-example] [--commit <sha>] [--repo-url <url>]')
}
const draft = parseDraft(await readFile(source, 'utf8'))
const defaults = workflowPluginExportDefaults(draft)
const repositoryUrl = values['repo-url']
const bundle = buildWorkflowPlugin(draft, { ...defaults,
  packageName: values.pkg ?? defaults.packageName, id: values.id ?? defaults.id, version: values.version ?? defaults.version,
  directory: values.dir ?? values.pkg?.split('/').at(-1) ?? defaults.directory, ...(values.commit ? { commit: values.commit } : {}),
  ...repositoryUrl === undefined ? {} : { repositoryUrl },
})
const output = resolve(values.out)
await mkdir(output, { recursive: true })
const directory = join(output, bundle.directory)
await mkdir(directory)
try {
  for (const [file, contents] of Object.entries(bundle.files)) await writeFile(join(directory, file), contents, { flag: 'wx' })
} catch (error) {
  await rm(directory, { recursive: true, force: true })
  throw error
}
process.stdout.write(directory + '\n')
