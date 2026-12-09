/** Exercise confirmed workflow deletion against an isolated DH Host and browser. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode } from '../../../../apps/web/tests/scaffold.ts'
import { createTemplate, serializeDraft } from '../src/shared/draft.ts'
import { workflowOverlay } from './workflow-web-overlay.ts'

const MODE = webSnapshotMode()

it.skipIf(MODE === 'record')('deletes only confirmed, eligible workflows and keeps the example and run history', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-workflow-delete-browser-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const overlay = await workflowOverlay(dir, 'dh-delete-' + randomUUID().slice(0, 12), 'typescript', 'unused')
  const scaffold = await launchWebScaffold({ extraOverlayPath: overlay })
  const browser = await chromium.launch()
  try {
    const { businessWorkflows: service } = scaffold.ctx
    const draft = createTemplate('engine-check', '删除验收流程', '验证下线和删除前置条件', [
      { kind: 'start', name: '开始' }, { kind: 'action', name: '读取测试数据', action: 'core.echo' }, { kind: 'end', name: '结束' },
    ])
    const saved = await service.saveTemplate({ id: draft.id, draftJson: serializeDraft(draft), expectedRevision: 0 })
    await service.publishTemplate(draft.id, saved.revision)
    await service.saveTrigger({ workflowId: draft.id, name: '已停用的定时规则', expectedRevision: 0, enabled: false,
      kind: 'schedule', inputsJson: '{}', schedule: { kind: 'every', timezone: 'UTC', intervalSeconds: 3600 } })
    const run = await service.startPublished({ id: draft.id, version: 1, inputJson: '{}', requestId: randomUUID() })
    await expect.poll(async () => (await service.detail(run.id)).status).toBe('completed')

    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN', reducedMotion: 'reduce' })
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl)
    await page.getByRole('button', { name: '工作流', exact: true }).click()
    const panel = page.locator('[data-business-workflow-view]')
    const selector = '[data-saved-workflow="engine-check"]'
    const card = panel.locator(selector)
    await card.waitFor()
    const remove = card.getByRole('button', { name: '删除流程', exact: true })
    const confirm = card.getByRole('button', { name: '确认删除', exact: true })
    expect(await remove.isDisabled()).toBe(true)
    await card.getByText('请先点击「下线流程」，再删除', { exact: true }).waitFor()
    await card.getByRole('button', { name: '编辑流程', exact: true }).click()
    await panel.getByRole('button', { name: '返回', exact: true }).click()
    await card.getByRole('button', { name: '下线流程', exact: true }).click()
    await remove.click()
    await card.getByRole('button', { name: '取消', exact: true }).click()
    await confirm.waitFor({ state: 'hidden' })
    expect(await service.templates()).toHaveLength(1)

    await remove.click()
    await compareOrRefreshGolden(fileURLToPath(new URL('./expected/delete-flow.expected.md', import.meta.url)),
      await captureStableAria(page, selector, scaffold.workspaceCwd), MODE)
    await confirm.click()
    await panel.getByRole('alert').getByText('请先在「自动化触发」删除此流程关联的所有触发器，包括已停用的触发器', { exact: true }).waitFor()
    expect(await service.templates()).toHaveLength(1)

    await panel.getByRole('tab', { name: '自动化触发', exact: true }).click()
    const rule = page.locator('[data-workflow-triggers]').getByRole('article').filter({ hasText: '已停用的定时规则' })
    await rule.getByRole('button', { name: '删除触发器', exact: true }).click()
    await rule.getByRole('button', { name: '确认删除', exact: true }).click()
    await rule.waitFor({ state: 'detached' })
    await panel.getByRole('tab', { name: '我的流程', exact: true }).click()
    await remove.click()
    await confirm.click()
    await card.waitFor({ state: 'detached' })
    const example = panel.getByRole('article').filter({ has: page.getByRole('heading', { name: '引擎接入验证', exact: true }) })
    await example.waitFor()
    expect(await example.getByRole('button', { name: '删除流程', exact: true }).count()).toBe(0)
    expect(await service.templates()).toEqual([])
    expect(await service.detail(run.id)).toMatchObject({ name: draft.name, status: 'completed', workflowVersion: 1 })

    await panel.getByRole('button', { name: '新建空白流程', exact: true }).click()
    await panel.getByRole('textbox', { name: '流程名称', exact: true }).fill('未保存的流程')
    await panel.getByRole('button', { name: '返回', exact: true }).click()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(true)
    const local = panel.getByRole('article').filter({ has: page.getByRole('heading', { name: '未保存的流程', exact: true }) })
    await local.getByRole('button', { name: '删除流程', exact: true }).click()
    expect(await local.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await local.getByRole('button', { name: '确认删除', exact: true }).click()
    await local.waitFor({ state: 'detached' })
    expect(await panel.getByRole('article').count()).toBe(5)
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    await browser.close()
    await scaffold.close()
  }
}, 75_000)
