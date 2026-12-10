/** Real generated workflow package fixtures and ZIP verification. */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crc32 } from 'node:zlib'
import type { Context, Plugin } from '@deepseek-ai/cordis'
import { expect } from 'vitest'
import { parseDraft } from '../src/shared/draft.ts'
import { buildWorkflowPlugin, workflowPluginExportDefaults } from '../src/shared/workflow-plugin-export.ts'

/** Directory of the checked-in content plugin. */
export const exampleDirectory = fileURLToPath(new URL('../../examples/wf-wecom-triage', import.meta.url))
/** Registry identity of the sample workflow. */
export const exampleId = 'ztt.wecom-triage'

function pluginModule(value: unknown): value is Plugin.Object {
  return !!value && typeof value === 'object' && 'apply' in value && typeof value.apply === 'function'
    && 'inject' in value && Array.isArray(value.inject) && value.inject.includes('workflowPackages')
}

/**
 * Mount the actual ESM module using its declared Cordis injection.
 * @param ctx - Host context with the workbench installed.
 * @param directory - generated plugin directory.
 * @returns its disposable fiber.
 */
export async function mountWorkflowExample(ctx: Context, directory = exampleDirectory) {
  const module: unknown = await import(pathToFileURL(join(directory, 'index.js')).href)
  if (!pluginModule(module)) throw new Error('Expected a workflow package entry')
  const fiber = ctx.plugin(module)
  await fiber.await()
  return fiber
}

/**
 * Generate a new release with a visible graph change.
 * @param directory - isolated path to write.
 */
export async function writeWorkflowExampleUpgrade(directory: string): Promise<void> {
  const draft = parseDraft(await readFile(join(exampleDirectory, 'workflow.json'), 'utf8'))
  draft.nodes.find(node => node.kind === 'human')!.name = '人工审批跟进建议（新版）'
  const bundle = buildWorkflowPlugin(draft, { ...workflowPluginExportDefaults(draft), id: exampleId,
    packageName: '@ztt/wf-wecom-triage', directory: 'wf-wecom-triage', version: '1.1.0' })
  await mkdir(directory)
  await Promise.all(Object.entries(bundle.files).map(([file, contents]) => writeFile(join(directory, file), contents)))
}

/**
 * Decode the STORE archive and independently validate every CRC with zlib.
 * @param bytes - downloaded or generated ZIP.
 * @returns the extracted UTF-8 files.
 */
export function readWorkflowZip(bytes: Uint8Array): Record<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const word = (offset: number) => view.getUint16(offset, true)
  const dword = (offset: number) => view.getUint32(offset, true)
  const decoder = new TextDecoder()
  const end = bytes.length - 22
  expect(dword(end)).toBe(0x06054b50)
  const count = word(end + 10)
  expect(count).toBe(6)
  let cursor = dword(end + 16)
  expect(cursor + dword(end + 12)).toBe(end)
  const files: [string, string][] = []
  for (let index = 0; index < count; index++) {
    expect(dword(cursor)).toBe(0x02014b50)
    expect(word(cursor + 10)).toBe(0)
    const filename = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + word(cursor + 28)))
    const local = dword(cursor + 42)
    expect(dword(local)).toBe(0x04034b50)
    expect(word(local + 8)).toBe(0)
    expect(decoder.decode(bytes.subarray(local + 30, local + 30 + word(local + 26)))).toBe(filename)
    expect(dword(local + 22)).toBe(dword(cursor + 24))
    const start = local + 30 + word(local + 26) + word(local + 28)
    const payload = bytes.subarray(start, start + dword(cursor + 24))
    expect(crc32(payload)).toBe(dword(cursor + 16))
    files.push([filename, decoder.decode(payload)])
    cursor += 46 + word(cursor + 28) + word(cursor + 30) + word(cursor + 32)
  }
  expect(cursor).toBe(end)
  return Object.fromEntries(files)
}
