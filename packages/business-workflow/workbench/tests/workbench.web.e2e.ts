/** Built DH composition and keyless recorded-turn acceptance for the business editor. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { workflowRuntimeDomain } from '@deepseek-ai/dsh-business-workflow-runtime-sqlite'
import { chromium } from 'playwright'
import { describe, expect, it } from 'vitest'
import {
  captureStableAria, compareOrRefreshGolden, fixtureUserPrompts,
  launchWebScaffold, watchConsole, webSnapshotMode,
} from '../../../../apps/web/tests/scaffold.ts'
import { REPO_ROOT } from '../../../../apps/web/tests/support.ts'
import { triggerDomain } from '../src/host/trigger-fields.ts'

const MODE = webSnapshotMode()
const EXPECTED = fileURLToPath(new URL('./expected/', import.meta.url))
const ZTT_OVERLAY = join(REPO_ROOT, 'apps/cli/config/examples/ztt/cordis.yml')

// UI expectations belong here; the borrowed recording remains read-only and is
// not a business-execution fixture. No workflow preview may issue a model call.
describe.skipIf(MODE === 'record')('business-workflow: built ZTT composition', () => {
  it('starts with ZTT branding and SQLite workflow routes while leaving the built-in workbench disabled', async () => {
    const scaffold = await launchWebScaffold({ extraOverlayPath: ZTT_OVERLAY })
    try {
      expect(scaffold.ctx.get('businessWorkflows')).toBeUndefined()
      const storage = scaffold.ctx.storageDomain
      await (await storage.open(workflowRuntimeDomain)).close()
      await (await storage.open(triggerDomain)).close()
      using db = new DatabaseSync(join(scaffold.harnessHome, 'business-workflows.sqlite'), { readOnly: true })
      const units = db.prepare('SELECT name FROM units').all().map(row => row.name)
      expect(units).toEqual(expect.arrayContaining([workflowRuntimeDomain.name, triggerDomain.name]))

      const browser = await chromium.launch()
      try {
        const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
        await page.goto(scaffold.authenticatedUrl)
        await page.getByText('中天科技 · 质量工作台', { exact: true }).waitFor()
        await page.getByRole('navigation', { name: '全局面板' }).waitFor()
        expect(await page.getByRole('button', { name: '工作流', exact: true }).count()).toBe(0)
      } finally {
        await browser.close()
      }
    } finally {
      await scaffold.close()
    }
  }, 60_000)

  it('retains chat, edits and exchanges drafts, and keeps the narrow canvas usable', async () => {
    const fixture = join(REPO_ROOT, 'snapshots/session/text-turn/session.v1.jsonl')
    const prompts = fixtureUserPrompts(await readFile(fixture, 'utf8'))
    expect(prompts).toHaveLength(1)
    const folder = await mkdtemp(join(tmpdir(), 'dh-workflow-preview-'))
    const overlayPath = join(folder, 'cordis.yml')
    await writeFile(overlayPath, (await readFile(join(REPO_ROOT, 'apps/cli/config/examples/ztt-flowable-legacy/cordis.yml'), 'utf8'))
      .replace('passwordEnv: DH_FLOWABLE_PASSWORD', 'passwordEnv: DSH_UNUSED_PREVIEW_CREDENTIAL'))
    const scaffold = await launchWebScaffold({
      extraOverlayPath: [ZTT_OVERLAY, overlayPath],
      replayFixture: fixture, compareReplaySession: false,
    })
    const browser = await chromium.launch()
    let failure: unknown
    try {
      const page = await browser.newPage({ viewport: { width: 1680, height: 1100 }, locale: 'zh-CN', reducedMotion: 'reduce' })
      const tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      const assertBrandUnclipped = async (): Promise<void> => {
        const subtitle = page.getByText('中天科技 · 质量工作台', { exact: true })
        await subtitle.waitFor()
        expect(await subtitle.evaluate((element) => {
          const text = element.getBoundingClientRect()
          for (let parent = element.parentElement; parent; parent = parent.parentElement) {
            const style = getComputedStyle(parent)
            if (!['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowY)) continue
            const box = parent.getBoundingClientRect()
            if (text.top < box.top - 1 || text.bottom > box.bottom + 1) return false
          }
          return true
        })).toBe(true)
      }
      await assertBrandUnclipped()
      const workspace = join(scaffold.workspaceCwd, 'workspace')
      await mkdir(workspace, { recursive: true })
      await page.getByRole('textbox', { name: '选择工作区' }).click()
      const picker = page.getByRole('dialog', { name: '选择工作区目录' })
      await picker.getByRole('button', { name: '编辑路径' }).click()
      const pathInput = picker.getByRole('textbox', { name: '编辑路径' })
      await pathInput.fill(workspace)
      await pathInput.press('Enter')
      await picker.getByRole('button', { name: '打开', exact: true }).click()
      await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor()
      const settled = scaffold.whenTurnSettled()
      const composer = page.locator('[data-composer-input]').first()
      await composer.fill(prompts[0]!)
      await composer.press('Enter')
      await settled

      await page.getByRole('button', { name: '工作流', exact: true }).click()
      const panel = page.locator('[data-business-workflow-view]')
      await panel.getByRole('heading', { name: '工作流', exact: true }).waitFor()
      await mkdir(EXPECTED, { recursive: true })
      const capture = async (name: string): Promise<void> => {
        await compareOrRefreshGolden(join(EXPECTED, `${name}.expected.md`),
          await captureStableAria(page, '[data-business-workflow-view]', scaffold.workspaceCwd), MODE)
      }
      const screenshot = async (name: string): Promise<void> => {
        const directory = process.env['DSH_WORKFLOW_SCREENSHOT_DIR']
        if (!directory) return
        await mkdir(directory, { recursive: true })
        await page.screenshot({ path: join(directory, `${name}.png`), fullPage: true })
      }
      const tabs = panel.getByRole('tablist', { name: '工作流' })
      expect(await tabs.getByRole('tab').allTextContents()).toEqual(['我的流程', '运行记录', '待我审批', '自动化触发'])
      await tabs.getByRole('tab', { name: '我的流程' }).press('End')
      expect(await tabs.getByRole('tab', { name: '自动化触发' }).getAttribute('aria-selected')).toBe('true')
      await panel.getByRole('tabpanel', { name: '自动化触发' }).waitFor()
      await tabs.getByRole('tab', { name: '自动化触发' }).press('Home')
      await panel.getByRole('tabpanel', { name: '我的流程' }).waitFor()
      await capture('flows')
      await screenshot('工作流_流程列表')
      await panel.getByRole('button', { name: '编辑流程', exact: true }).first().click()
      const canvas = panel.locator('[data-workflow-canvas]')
      expect(await panel.getByRole('tablist').count()).toBe(0)
      expect((await canvas.boundingBox())?.height).toBeGreaterThan(650)
      const inputSettings = page.getByRole('dialog', { name: '入参设置' })
      await panel.getByRole('button', { name: '入参设置', exact: true }).click()
      await inputSettings.getByRole('button', { name: '添加参数', exact: true }).click()
      await inputSettings.getByLabel('字段名（英文）', { exact: true }).fill('orderId')
      await inputSettings.getByRole('button', { name: '应用', exact: true }).click()
      await panel.getByRole('button', { name: '入参设置', exact: true }).click()
      expect(await inputSettings.getByLabel('字段名（英文）', { exact: true }).inputValue()).toBe('orderId')
      await inputSettings.getByRole('button', { name: '移除参数', exact: true }).click()
      await inputSettings.getByRole('button', { name: '应用', exact: true }).click()
      await panel.getByLabel('流程名称', { exact: true }).fill('订单 A 入库核对')
      await panel.getByRole('button', { name: '添加DH 分析节点', exact: true }).click()
      await panel.getByLabel('节点名称', { exact: true }).fill('补充分析')
      await panel.getByRole('button', { name: '删除节点', exact: true }).click()
      await panel.getByRole('button', { name: '撤销', exact: true }).click()
      await canvas.getByRole('button', { name: /补充分析/u }).waitFor({ state: 'attached' })
      await panel.getByRole('button', { name: '重做', exact: true }).click()
      expect(await canvas.getByRole('button', { name: /补充分析/u }).count()).toBe(0)
      const editorMenu = async (name: string): Promise<void> => {
        await panel.getByRole('button', { name: '更多流程操作', exact: true }).click()
        await page.getByRole('menuitem', { name, exact: true }).click()
      }
      await editorMenu('检查草稿')
      const issues = page.getByRole('dialog', { name: '检查草稿' })
      await issues.getByText('草稿结构检查通过。发布时会进一步检查节点和权限。', { exact: true }).waitFor()
      await issues.getByRole('button', { name: '关闭', exact: true }).click()
      await canvas.getByLabel(/开始 到 读取 MES 入库数据/u).waitFor({ state: 'attached' })
      await capture('editor')
      await screenshot('工作流_节点编排')

      await editorMenu('复制流程')
      await canvas.getByRole('button', { name: '适应画布', exact: true }).click()
      await canvas.getByRole('button', { name: /DH 分析数据差异/u }).click()
      const inspector = panel.locator('[data-node-inspector]')
      const task = inspector.getByRole('textbox', { name: /任务说明/ })
      await task.fill('核对输入资料，并给出有依据的建议。')
      expect(await task.inputValue()).toBe('核对输入资料，并给出有依据的建议。')
      const inspectorAria = await captureStableAria(page, '[data-node-inspector]', scaffold.workspaceCwd)
      await compareOrRefreshGolden(join(EXPECTED, 'inspector.expected.md'), inspectorAria, MODE)
      const deleteNode = inspector.getByRole('button', { name: '删除节点', exact: true })
      const beforeScroll = await deleteNode.boundingBox()
      await inspector.locator('[data-inspector-body]').evaluate((element) => { element.scrollTop = element.scrollHeight })
      expect((await deleteNode.boundingBox())?.y).toBe(beforeScroll?.y)
      await deleteNode.click()
      expect(await canvas.getByRole('button', { name: /DH 分析数据差异/u }).count()).toBe(0)

      await panel.getByRole('button', { name: '返回', exact: true }).click()
      await panel.getByRole('article').filter({ has: page.getByRole('heading', { name: '订单 A 入库核对', exact: true }) })
        .getByRole('button', { name: '编辑流程', exact: true }).click()
      const downloadEvent = page.waitForEvent('download')
      await editorMenu('导出草稿')
      const downloadedPath = await (await downloadEvent).path()
      if (!downloadedPath) throw new Error('draft export has no downloaded file')
      const draftBytes = await readFile(downloadedPath)
      expect(JSON.parse(draftBytes.toString())).toMatchObject({ draft: { name: '订单 A 入库核对' } })
      await panel.getByRole('button', { name: '返回', exact: true }).click()
      await panel.getByLabel('选择工作流草稿文件', { exact: true }).setInputFiles({
        name: 'workflow-draft.json', mimeType: 'application/json', buffer: draftBytes,
      })
      await panel.getByText('草稿已导入，可继续编辑并检查。', { exact: true }).waitFor()

      await page.setViewportSize({ width: 390, height: 844 })
      await page.locator('[data-sidebar-drawer]').waitFor()
      const openSidebar = page.locator('[data-sidebar-opener]')
      if (await openSidebar.isVisible()) await openSidebar.click()
      await assertBrandUnclipped()
      await page.getByRole('button', { name: '收起侧边栏', exact: true }).click()
      const controls = [
        panel.getByLabel('流程名称', { exact: true }),
        ...['保存草稿', '保存并发布', '入参设置', '运行', '更多流程操作']
          .map(name => panel.getByRole('button', { name, exact: true })),
      ]
      for (const control of controls) {
        const box = await control.boundingBox()
        expect(box).not.toBeNull()
        expect(box!.x).toBeGreaterThanOrEqual(0)
        expect(box!.x + box!.width).toBeLessThanOrEqual(390)
      }
      expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      expect(await inspector.isVisible()).toBe(false)
      expect((await canvas.boundingBox())?.height).toBeGreaterThan(380)
      await panel.getByRole('button', { name: '节点设置', exact: true }).click()
      expect(await inspector.isVisible()).toBe(true)
      await panel.getByRole('button', { name: '收起设置', exact: true }).click()
      await page.emulateMedia({ colorScheme: 'dark' })
      await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(true)
      await screenshot('工作流_编排_深色窄屏')
      await panel.getByRole('button', { name: '运行', exact: true }).click()
      const run = page.getByRole('dialog', { name: '运行', exact: true })
      await run.getByText('此流程无需填写启动参数。').waitFor()
      expect(await run.getByRole('button', { name: '启动运行' }).isDisabled()).toBe(true)
      await screenshot('工作流_运行弹窗_窄屏')
      expect(tripwire.pageErrors).toEqual([])
    } catch (error) {
      failure = error
    } finally {
      await browser.close()
      const cleanup = await Promise.allSettled([scaffold.close()])
      await rm(folder, { recursive: true, force: true })
      const failures = [
        ...(failure === undefined ? [] : [failure]),
        ...cleanup.flatMap(result => result.status === 'rejected' ? [result.reason as unknown] : []),
      ]
      if (failures.length) throw new AggregateError(failures, 'business-workflow acceptance failed')
    }
  }, 120_000)
})
