/** Validation and lookup for separately persisted workflow outputs. */
import { z } from 'zod'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'

/** UTF-8 size ceiling for one node or item output. */
export const maximumOutputBytes = 256 * 1024
const maximumRunOutputBytes = 8 * 1024 * 1024
const maximumHistory = 512

/** Stored result of one committed node visit or foreach item. */
export const stepOutputSchema = z.object({
  runId: z.string().regex(/^ts-[a-f0-9]{64}$/u), tenantId: z.string(), nodeId: z.string().min(1).max(128),
  visit: z.number().int().positive(), itemIndex: z.number().int().nonnegative().optional(),
  branchId: z.string().min(1).max(64).optional(), json: z.string().max(maximumOutputBytes), createdAt: z.string(),
}).strict()

/** Parsed and tenant-scoped output row stored separately from the run. */
export type StepOutput = z.infer<typeof stepOutputSchema>

interface OutputIndex {
  id: string
  tenantId: string
  results: Array<{ nodeId: string; json: string }>
  outputRefs?: Record<string, string> | undefined
  outputHistory?: string[] | undefined
  totalOutputBytes?: number | undefined
}

/** The identity and value to reference from an admitted checkpoint. */
export interface OutputWrite {
  nodeId: string
  value: unknown
  visit?: number | undefined
  itemIndex?: number | undefined
  branchId?: string | undefined
  active?: boolean | undefined
}

/** A result that cannot be serialized within the run's output quota. */
export class StepOutputError extends Error {}

/**
 * Build the deterministic output address of one node visit or loop item.
 * @param runId - owning native run.
 * @param nodeId - step that produced the result.
 * @param visit - positive visit number.
 * @param itemIndex - optional zero-based loop item.
 * @returns storage key shared by writing and recovery.
 */
export function stepOutputKey(runId: string, nodeId: string, visit: number, itemIndex?: number): string {
  return itemIndex === undefined ? `${runId}:n:${nodeId}:v${visit}` : `${runId}:f:${nodeId}:v${visit}:i${itemIndex}`
}

/** The output table stays invisible to callers until a run references the new row. */
export class StepOutputs {
  constructor(private readonly rows: KvTable<string, StepOutput>) {}

  /**
   * Read a current output including inline output from a V1 checkpoint.
   * @param run - owned checkpoint.
   * @param nodeId - requested upstream node.
   * @returns saved JSON for the current visit, if any.
   */
  get(run: OutputIndex, nodeId: string): string | undefined {
    const ref = run.outputRefs && Object.hasOwn(run.outputRefs, nodeId) ? run.outputRefs[nodeId] : undefined
    return ref === undefined ? run.results.find(result => result.nodeId === nodeId)?.json : this.read(run, ref).json
  }

  /**
   * Read an output referenced by an owned checkpoint.
   * @param run - run and tenant to validate.
   * @param key - previously committed output reference.
   * @returns the validated output row.
   */
  read(run: OutputIndex, key: string): StepOutput {
    const row = this.rows.get(key)
    if (!row || row.runId !== run.id || row.tenantId !== run.tenantId) throw new Error('WORKFLOW_OUTPUT_MISSING')
    return row
  }

  /**
   * Rebuild the detail result list across both storage versions.
   * @param run - owned checkpoint.
   * @returns inline V1 results and the current V2 results in commit order.
   */
  results(run: OutputIndex): OutputIndex['results'] {
    const results = [...run.results]
    const active = new Set(Object.values(run.outputRefs ?? {}))
    for (const ref of run.outputHistory ?? []) {
      if (!active.has(ref)) continue
      const row = this.read(run, ref)
      results.push({ nodeId: row.nodeId, json: row.json })
    }
    return results
  }

  /**
   * Persist one output and return its new index. The caller serializes this with the run update.
   * @param run - last committed output index.
   * @param write - output value and visit identity.
   * @returns the row key and the index to include in the next checkpoint.
   */
  async put(run: OutputIndex, write: OutputWrite): Promise<{ key: string; index: { totalOutputBytes: number; outputHistory: string[] } }> {
    const visit = write.visit ?? 1
    const key = stepOutputKey(run.id, write.nodeId, visit, write.itemIndex)
    const history = run.outputHistory ?? []
    let json: string | undefined
    try { json = JSON.stringify(write.value) }
    catch { throw new StepOutputError('WORKFLOW_OUTPUT_TOO_LARGE') }
    const bytes = typeof json === 'string' ? Buffer.byteLength(json, 'utf8') : Infinity
    const total = (run.totalOutputBytes ?? run.results.reduce((sum, row) => sum + Buffer.byteLength(row.json, 'utf8'), 0)) + bytes
    if (typeof json !== 'string' || bytes > maximumOutputBytes || total > maximumRunOutputBytes || history.length >= maximumHistory) {
      throw new StepOutputError('WORKFLOW_OUTPUT_TOO_LARGE')
    }
    if (history.includes(key)) throw new StepOutputError('WORKFLOW_OUTPUT_ALREADY_COMMITTED')
    await this.rows.put(key, { runId: run.id, tenantId: run.tenantId, nodeId: write.nodeId, visit,
      itemIndex: write.itemIndex, branchId: write.branchId, json, createdAt: new Date().toISOString() })
    return { key, index: { totalOutputBytes: total, outputHistory: [...history, key] } }
  }
}
