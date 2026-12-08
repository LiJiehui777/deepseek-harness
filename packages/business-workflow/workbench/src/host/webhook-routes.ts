/** Raw, bounded signed HTTP deliveries for workflow starts and wait receipts. */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { assertWorkflowDataFields } from '../shared/action-params.ts'
import { triggerBodyDefault, triggerClockSkewDefault, workflowHookPrefix } from './trigger-fields.ts'
import type { WorkflowTriggers } from './trigger-scheduler.ts'

interface WaitHook {
  credentialRef: string
  completed(deliveryId: string): boolean
  isCurrent(): boolean
  arrive(deliveryId: string, event: Record<string, unknown>): Promise<void>
}

interface HookOptions {
  triggers: WorkflowTriggers
  now(): number
  secret(ref: string): Promise<string | undefined>
  wait(runId: string, receipt: string): WaitHook | undefined
}

const triggerPath = /^\/trigger\/([a-f0-9]{64})$/u
const waitPath = /^\/wait\/(ts-[a-f0-9]{64})\/([a-f0-9]{64})$/u
const deliveryPattern = /^[A-Za-z0-9._-]{1,128}$/u
const signaturePattern = /^sha256=([a-f0-9]{64})$/iu
const authError = 'WORKFLOW_HOOK_SIGNATURE_REQUIRED'

class HookRejection extends Error {
  constructor(readonly status: number, code: string) { super(code) }
}

function header(req: IncomingMessage, name: string): string {
  const value = req.headers[name]
  return typeof value === 'string' ? value : ''
}

async function body(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = header(req, 'content-length')
  if (declared && Number(declared) > limit) throw new HookRejection(413, 'WORKFLOW_HOOK_BODY_TOO_LARGE')
  const reader = req.iterator({ destroyOnReturn: false }) as AsyncIterableIterator<Buffer>
  let size = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const chunks: Buffer[] = []
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { reject(new HookRejection(408, 'WORKFLOW_HOOK_BODY_TIMEOUT')) }, 10_000)
    timer.unref()
  })
  try {
    for (;;) {
      const part = await Promise.race([reader.next(), deadline])
      if (part.done) return Buffer.concat(chunks, size)
      size += part.value.byteLength
      if (size > limit) throw new HookRejection(413, 'WORKFLOW_HOOK_BODY_TOO_LARGE')
      chunks.push(part.value)
    }
  } finally {
    clearTimeout(timer)
    if (reader.return) void reader.return().catch(() => {})
  }
}

function payload(raw: Buffer): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
    assertWorkflowDataFields(value)
  } catch {
    throw new HookRejection(400, 'WORKFLOW_TRIGGER_INPUT_INVALID')
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new HookRejection(400, 'WORKFLOW_TRIGGER_INPUT_INVALID')
  return Object.fromEntries(Object.entries(value))
}

async function verify(req: IncomingMessage, path: string, secretRef: string, skew: number, limit: number, options: HookOptions) {
  const timestamp = header(req, 'x-dh-timestamp')
  const seconds = Number(timestamp)
  const signature = signaturePattern.exec(header(req, 'x-dh-signature'))?.[1]
  if (!/^[0-9]{1,12}$/u.test(timestamp) || !Number.isSafeInteger(seconds)
    || Math.abs(Math.floor(options.now() / 1_000) - seconds) > skew || signature === undefined) {
    throw new HookRejection(401, authError)
  }
  const delivery = header(req, 'x-dh-delivery')
  if (!deliveryPattern.test(delivery)) throw new HookRejection(400, 'WORKFLOW_HOOK_DELIVERY_INVALID')
  const secret = await options.secret(secretRef)
  if (!secret) throw new HookRejection(401, authError)
  const raw = await body(req, limit)
  const mac = createHmac('sha256', secret).update(timestamp + '.' + delivery + '.' + path + '.').update(raw).digest()
  if (!timingSafeEqual(mac, Buffer.from(signature, 'hex'))) throw new HookRejection(401, authError)
  // Long requests must still be inside the acceptance window when they reach the journal.
  if (Math.abs(Math.floor(options.now() / 1_000) - seconds) > skew) throw new HookRejection(401, authError)
  return { delivery, hash: createHash('sha256').update(raw).digest('hex'), value: payload(raw) }
}

function failure(error: unknown): { status: number; code: string } {
  if (error instanceof HookRejection) return { status: error.status, code: error.message }
  const code = error instanceof Error ? error.message : ''
  switch (code) {
    case 'WORKFLOW_TRIGGER_DELIVERY_CONFLICT':
    case 'WORKFLOW_DELIVERY_CONFLICT':
    case 'WORKFLOW_TRIGGER_CHANGED':
    case 'CURRENT_WAIT_REQUIRED':
    case 'WORKFLOW_PUBLICATION_NOT_CURRENT': return { status: 409, code }
    case 'WORKFLOW_SUBPLUGIN_DISABLED':
    case 'WORKFLOW_TRIGGER_DISABLED': return { status: 403, code }
    case 'WORKFLOW_TRIGGER_COOLDOWN':
    case 'WORKFLOW_TRIGGER_CONCURRENCY_LIMIT':
    case 'WORKFLOW_TRIGGER_QUEUE_FULL': return { status: 429, code }
    case 'WORKFLOW_TRIGGER_INPUT_INVALID':
    case 'WORKFLOW_CREDENTIAL_FIELD_FORBIDDEN':
    case 'WORKFLOW_BINDING_VALUE_MISSING':
    case 'WORKFLOW_BINDING_VALUE_TOO_LARGE':
    case 'WORKFLOW_INPUT_INVALID':
    case 'INVALID_WORKFLOW_INPUTS': return { status: 400, code }
    case 'WORKFLOW_SUBPLUGIN_DEPENDENCIES_UNAVAILABLE':
    case 'WORKFLOW_RUNTIME_UNAVAILABLE': return { status: 503, code }
    default: return { status: 503, code: 'WORKFLOW_TRIGGER_UNAVAILABLE' }
  }
}

function reply(res: ServerResponse, status: number, value: object): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    ...((status === 408 || status === 413) && { Connection: 'close' }),
    ...(status === 405 && { Allow: 'POST' }) })
  res.end(JSON.stringify(value))
}

async function handle(req: IncomingMessage, res: ServerResponse, options: HookOptions): Promise<void> {
  try {
    if (req.method !== 'POST') throw new HookRejection(405, 'WORKFLOW_HOOK_POST_REQUIRED')
    const path = req.url ?? ''
    // The signed path is the literal origin-form request target. Query strings and aliases are excluded.
    if (!path.startsWith(workflowHookPrefix + '/')) throw new HookRejection(404, 'WORKFLOW_HOOK_NOT_FOUND')
    const name = path.slice(workflowHookPrefix.length)
    const token = triggerPath.exec(name)?.[1]
    const wait = waitPath.exec(name)
    if (token !== undefined) {
      const record = options.triggers.hook(token), rule = record?.webhook
      if (!record || !rule) throw new HookRejection(401, authError)
      const event = await verify(req, path, rule.secretCredentialRef, rule.timestampSkewSeconds, rule.maxBodyBytes, options)
      reply(res, 200, await options.triggers.receiveHook(record, event.delivery, event.hash, event.value))
    } else if (wait?.[1] && wait[2]) {
      const [, runId, receipt] = wait
      const target = options.wait(runId, receipt)
      if (!target) throw new HookRejection(403, 'WORKFLOW_WAIT_HOOK_NOT_CONFIGURED')
      const event = await verify(req, path, target.credentialRef, triggerClockSkewDefault, triggerBodyDefault, options)
      reply(res, 200, await options.triggers.receiveWait(runId, receipt, event.delivery, event.hash,
        () => target.completed(event.delivery), () => target.isCurrent(), () => target.arrive(event.delivery, event.value)))
    } else throw new HookRejection(404, 'WORKFLOW_HOOK_NOT_FOUND')
  } catch (error) {
    const rejected = failure(error)
    if (!res.destroyed && !res.headersSent) reply(res, rejected.status, { error: rejected.code })
  } finally {
    if (!req.complete) req.resume()
  }
}

/**
 * Mount anonymous HTTP admission limited to the signed workflow route.
 * @param ctx - owning scope. The route disappears when the Web Server or workbench unloads.
 * @param options - current trigger identity and Host credential resolution.
 */
export function registerWorkflowHooks(ctx: Context, options: HookOptions): void {
  ctx.inject(['webServer'], (scope) => {
    scope.effect(() => scope.webServer.register({ kind: 'prefix', path: workflowHookPrefix, auth: 'anonymous',
      handler: (req, res) => handle(req, res, options) }))
  })
}
