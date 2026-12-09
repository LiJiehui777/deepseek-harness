/** Real DH WebServer acceptance for signed starts, wait receipts, and the local operator surface. */
import { createHmac, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { brandString } from '@deepseek-ai/dsh-brand'
import { expect, it, vi } from 'vitest'
import { launchWebScaffold, watchConsole, webSnapshotMode } from '../../../../apps/web/tests/scaffold.ts'
import { createTemplate, serializeDraft } from '../src/shared/draft.ts'
import type { ProcessId } from '../src/shared/runtime.ts'
import { workflowOverlay } from './workflow-web-overlay.ts'

const MODE = webSnapshotMode()
const secret = 'isolated-workflow-webhook-fixture'
const ref = 'DH_FIXTURE_WORKFLOW_HOOK'
const hookPrefix = '/api/business-workflows/hooks'

function signature(path: string, timestamp: string, delivery: string, body: string): string {
  return 'sha256=' + createHmac('sha256', secret).update([timestamp, delivery, path, body].join('.')).digest('hex')
}

it.skipIf(MODE === 'record')('accepts only signed replay-safe starts and wait data, and approves a scheduled write from Inbox', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-native-automation-'))
  const patch = await workflowOverlay(dir, 'dh-hooks-' + randomUUID().slice(0, 12), 'typescript', 'hook-fixture')
  await writeFile(patch[0]!, (await readFile(patch[0]!, 'utf8')).replace('enableHttpWebhooks: false', 'enableHttpWebhooks: true'))
  const scaffold = await launchWebScaffold({ extraOverlayPath: patch })
  const browser = await chromium.launch()
  try {
    const { businessWorkflows: workflows, credentials, workflowActions } = scaffold.ctx
    vi.spyOn(credentials, 'resolve').mockResolvedValue({ source: 'env', value: secret })
    expect(await workflows.health()).toMatchObject({ engine: 'typescript', connected: true, webhooksEnabled: true })
    const send = (path: string, delivery: string, body: string, override?: { time?: string; signedPath?: string; signature?: string }) => {
      const time = override?.time ?? String(Math.floor(Date.now() / 1_000))
      return fetch(new URL(path, scaffold.authenticatedUrl), {
        method: 'POST', body, headers: { 'content-type': 'application/json', 'X-DH-Timestamp': time, 'X-DH-Delivery': delivery,
          'X-DH-Signature': override?.signature ?? signature(override?.signedPath ?? path, time, delivery, body) },
      })
    }
    const publish = async (draft: ReturnType<typeof createTemplate>) => {
      const saved = await workflows.saveTemplate({ id: draft.id, draftJson: serializeDraft(draft), expectedRevision: 0 })
      await workflows.publishTemplate(draft.id, saved.revision)
    }
    const draft = createTemplate('signed-hook', '签名回调演示', '验证签名请求和外部回执', [
      { kind: 'start', name: '开始' }, { kind: 'wait', name: '外部系统已回执', role: '本机操作人' },
      { kind: 'action', name: '读取回执数据', action: 'core.echo' }, { kind: 'end', name: '结束' },
    ])
    draft.inputs = [{ name: 'order', type: 'string', required: true, description: '' }]
    draft.nodes[1]!.callbackCredentialRef = ref
    draft.nodes[2]!.bindingsJson = '{"order":"{{inputs.order}}","status":"{{nodes.signed-hook-1.event.status}}"}'
    await publish(draft)
    const config = { workflowId: draft.id, name: '已签名入库回调', expectedRevision: 0, enabled: true,
      kind: 'webhook', inputsJson: '{"order":"test-manual"}',
      webhook: { secretCredentialRef: ref, inputMappingJson: '{"order":"{{inputs.inbound.id}}"}' } } as const
    const primary = await workflows.saveTrigger(config)
    const other = await workflows.saveTrigger({ ...config, name: '另一个回调' })
    const body = '{"inbound":{"id":"fixture-A"}}'
    expect(primary.webhookPath).toMatch(/^\/api\/business-workflows\/hooks\/trigger\/[a-f0-9]{64}$/u)
    expect(primary.webhookPath).not.toContain(draft.id)
    expect(JSON.stringify(await workflows.triggers())).not.toContain(secret)
    expect((await send(primary.webhookPath, 'bad', body, { signature: 'sha256=' + '1'.repeat(64) })).status).toBe(401)
    expect((await send(primary.webhookPath, 'expired', body, { time: String(Math.floor(Date.now() / 1_000) - 301) })).status).toBe(401)
    expect((await send(other.webhookPath, 'path-reuse', body, { signedPath: primary.webhookPath })).status).toBe(401)
    expect((await send(primary.webhookPath, 'oversized', JSON.stringify({ note: 'a'.repeat(65_537) }))).status).toBe(413)
    expect((await send(primary.webhookPath, 'private', '{"password":"fixture"}')).status).toBe(400)
    const accepted = await send(primary.webhookPath, 'order-first', body)
    expect(accepted.status).toBe(200)
    const { runId } = await accepted.json() as { runId: string }
    const id = brandString<ProcessId>(runId)
    const repeat = await send(primary.webhookPath, 'order-first', body)
    expect(repeat.status).toBe(200)
    expect(await repeat.json()).toEqual({ runId, duplicate: true })
    expect((await send(primary.webhookPath, 'order-first', '{"inbound":{"id":"changed"}}')).status).toBe(409)
    expect((await send(primary.webhookPath, 'another-delivery', body)).status).toBe(429)
    expect((await workflows.detail(id)).source).toBe('webhook')
    await expect.poll(async () => (await workflows.detail(id)).items[0]?.kind).toBe('wait')
    const wait = (await workflows.detail(id)).items[0]!
    const waitPath = hookPrefix + '/wait/' + runId + '/' + wait.id
    expect((await send(hookPrefix + '/wait/' + runId + '/' + '0'.repeat(64), 'unknown-wait', '{}')).status).toBe(403)
    const event = '{"status":"arrived"}'
    expect((await send(waitPath, 'order-received', event)).status).toBe(200)
    const callbackDuplicate = await send(waitPath, 'order-received', event)
    expect(await callbackDuplicate.json()).toEqual({ runId, duplicate: true })
    expect((await send(waitPath, 'order-received', '{"status":"changed"}')).status).toBe(409)
    await expect.poll(async () => (await workflows.detail(id)).status).toBe('completed')
    expect((await workflows.detail(id)).results).toContainEqual({
      nodeId: draft.nodes[2]!.id, json: '{"result":{"order":"fixture-A","status":"arrived"}}',
    })
    const manual = createTemplate('manual-wait', '手动确认', '', [
      { kind: 'start', name: '开始' }, { kind: 'wait', name: '仅人工回执', role: '本机操作人' }, { kind: 'end', name: '结束' },
    ])
    const localRun = await workflows.start({ draftJson: serializeDraft(manual), inputJson: '{}', requestId: randomUUID() })
    await expect.poll(async () => (await workflows.detail(localRun.id)).items[0]?.kind).toBe('wait')
    const current = (await workflows.detail(localRun.id)).items[0]!
    expect((await send(hookPrefix + '/wait/' + localRun.id + '/' + current.id, 'manual-only', '{}')).status).toBe(403)
    await workflows.arrive(localRun.id, current.id)

    const write = vi.fn(() => Promise.resolve({ receipt: 'fixture-write' }))
    workflowActions.register({ id: 'fixture.automation.write', provider: 'fixture', category: 'connector',
      title: { en: 'Automation fixture', zh: '自动化夹具' }, description: { en: 'Write a fixture result', zh: '写入夹具' },
      sideEffect: 'write', replayOnRestart: false, inputSchema: { type: 'object' }, outputSchema: { type: 'object' }, execute: write })
    const writing = createTemplate('scheduled-write', '定时写入演示', '验证人工审批', [
      { kind: 'start', name: '开始' }, { kind: 'human', name: '确认定时写入', role: '本机操作人' },
      { kind: 'action', name: '测试写入', action: 'fixture.automation.write' }, { kind: 'end', name: '结束' },
    ])
    await publish(writing)

    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN' })
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl)
    await page.getByRole('button', { name: '工作流', exact: true }).click()
    await page.getByRole('tab', { name: '自动化触发', exact: true }).click()
    const panel = page.locator('[data-workflow-triggers]')
    await panel.getByText('已签名入库回调', { exact: true }).waitFor()
    await panel.getByRole('button', { name: '新建触发器', exact: true }).click()
    await panel.getByLabel('已发布工作流', { exact: true }).selectOption(writing.id)
    await panel.getByLabel('触发器名称', { exact: true }).fill('定稿测试')
    await panel.getByRole('button', { name: '保存触发器', exact: true }).click()
    const card = panel.getByRole('article').filter({ hasText: '定稿测试' })
    await card.getByText('计划下次运行', { exact: true }).waitFor()
    await card.getByRole('button', { name: '立即运行一次', exact: true }).click()
    await page.getByRole('tab', { name: /^待我审批/u }).click()
    await page.getByRole('heading', { name: '确认定时写入', exact: true }).waitFor({ timeout: 15_000 })
    expect(write).not.toHaveBeenCalled()
    await page.getByRole('button', { name: '审核通过并继续', exact: true }).click()
    await expect.poll(() => write.mock.calls.length).toBe(1)
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    await browser.close()
    await scaffold.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 75_000)
