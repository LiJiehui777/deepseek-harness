/** Built DH composition and keyless recorded-turn acceptance for the business editor. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { describe, expect, it } from 'vitest'
import {
  captureStableAria, compareOrRefreshGolden, fixtureUserPrompts,
  launchWebScaffold, watchConsole, webSnapshotMode,
} from '../../../../apps/web/tests/scaffold.ts'
import { REPO_ROOT } from '../../../../apps/web/tests/support.ts'

const MODE = webSnapshotMode()
const EXPECTED = fileURLToPath(new URL('./expected/', import.meta.url))

// UI expectations belong here; the borrowed recording remains read-only and is
// not a business-execution fixture. No workflow preview may issue a model call.
describe.skipIf(MODE === 'record')('business-workflow: built ZTT composition', () => {
  it('retains chat, edits and exchanges a draft, and previews human and wait gates', async () => {
    const fixture = join(REPO_ROOT, 'snapshots/session/text-turn/session.v1.jsonl')
    const prompts = fixtureUserPrompts(await readFile(fixture, 'utf8'))
    expect(prompts).toHaveLength(1)
    const folder = await mkdtemp(join(tmpdir(), 'dh-workflow-preview-'))
    const overlayPath = join(folder, 'cordis.yml')
    const baseOverlay = join(REPO_ROOT, 'apps/cli/config/examples/ztt/cordis.yml')
    await writeFile(overlayPath, (await readFile(join(REPO_ROOT, 'apps/cli/config/examples/ztt-flowable-legacy/cordis.yml'), 'utf8'))
      .replace('passwordEnv: DH_FLOWABLE_PASSWORD', 'passwordEnv: DSH_UNUSED_PREVIEW_CREDENTIAL'))
    const scaffold = await launchWebScaffold({
      extraOverlayPath: [baseOverlay, overlayPath],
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
      await capture('flows')
      await screenshot('DH工作流_流程列表')
      await panel.getByRole('button', { name: '编辑流程', exact: true }).first().click()
      const nameBox = await panel.getByLabel('流程名称', { exact: true }).locator('..').boundingBox()
      const descriptionBox = await panel.getByLabel('流程说明', { exact: true }).locator('..').boundingBox()
      const saveBox = await panel.getByRole('button', { name: '保存到服务端', exact: true }).boundingBox()
      expect(nameBox).not.toBeNull()
      expect(descriptionBox).not.toBeNull()
      expect(saveBox).not.toBeNull()
      expect(Math.abs(nameBox!.y + nameBox!.height - saveBox!.y - saveBox!.height)).toBeLessThanOrEqual(1)
      expect(Math.abs(descriptionBox!.y + descriptionBox!.height - saveBox!.y - saveBox!.height)).toBeLessThanOrEqual(1)
      expect(await panel.getByRole('button', { name: '添加参数', exact: true }).isVisible()).toBe(false)
      expect(await panel.getByRole('textbox', { name: '启动参数（JSON 对象）', exact: true }).isVisible()).toBe(false)
      expect(await panel.getByRole('button', { name: '启动 Flowable 执行', exact: true }).isVisible()).toBe(false)
      await panel.getByText('高级设置', { exact: true }).click()
      await panel.getByRole('button', { name: '添加参数', exact: true }).click()
      await panel.getByLabel('字段名（英文）', { exact: true }).fill('orderId')
      await panel.getByText('高级设置', { exact: true }).click()
      await panel.getByText('高级设置', { exact: true }).click()
      expect(await panel.getByLabel('字段名（英文）', { exact: true }).inputValue()).toBe('orderId')
      await panel.getByRole('button', { name: '移除参数', exact: true }).click()
      await panel.getByText('高级设置', { exact: true }).click()
      await screenshot('DH工作流_品牌与编辑栏_宽屏')
      await panel.getByLabel('流程名称', { exact: true }).fill('订单 A 入库核对')
      await panel.getByRole('button', { name: '添加DH 分析节点', exact: true }).click()
      await panel.getByLabel('节点名称', { exact: true }).fill('补充分析')
      await panel.getByRole('button', { name: '删除节点', exact: true }).click()
      await panel.getByRole('button', { name: '检查草稿', exact: true }).click()
      await panel.getByText('草稿结构检查通过。实际节点与业务权限由服务端执行检查。', { exact: true }).waitFor()
      await panel.locator('[data-workflow-canvas]').getByLabel(/开始 到 读取 MES 入库数据/u).waitFor({ state: 'attached' })
      await capture('editor')
      await screenshot('DH工作流_节点编排')

      // Delete only from a copy so the recorded preview keeps its original graph.
      await panel.getByRole('button', { name: '复制流程', exact: true }).click()
      await panel.getByRole('button', { name: '适应画布', exact: true }).click()
      await panel.getByRole('group', { name: '流程节点画布' }).getByRole('button').filter({ hasText: 'DH 分析数据差异' }).click()
      const inspector = panel.locator('[data-node-inspector]')
      const task = inspector.getByRole('textbox', { name: /任务说明/ })
      await task.fill('核对输入资料，并给出有依据的建议。')
      expect(await task.inputValue()).toBe('核对输入资料，并给出有依据的建议。')
      const inspectorAria = await captureStableAria(page, '[data-node-inspector]', scaffold.workspaceCwd)
      await compareOrRefreshGolden(join(EXPECTED, 'inspector.expected.md'), inspectorAria, MODE)
      const deleteNode = inspector.getByRole('button', { name: '删除节点', exact: true })
      await inspector.scrollIntoViewIfNeeded()
      const beforeScroll = await deleteNode.boundingBox()
      await inspector.locator('[data-inspector-body]').evaluate((element) => { element.scrollTop = element.scrollHeight })
      const afterScroll = await deleteNode.boundingBox()
      expect(afterScroll?.y).toBe(beforeScroll?.y)
      expect(await deleteNode.isEnabled()).toBe(true)
      await deleteNode.click()
      expect(await panel.getByRole('group', { name: '流程节点画布' }).getByRole('button').filter({ hasText: 'DH 分析数据差异' }).count()).toBe(0)
      expect(await panel.locator('[data-node-inspector]').getByRole('button', { name: '删除节点', exact: true }).isDisabled()).toBe(true)
      await panel.getByRole('button', { name: '我的流程', exact: true }).click()
      await panel.getByRole('article').filter({ has: page.getByRole('heading', { name: '订单 A 入库核对', exact: true }) })
        .getByRole('button', { name: '编辑流程', exact: true }).click()

      const downloadEvent = page.waitForEvent('download')
      await panel.getByRole('button', { name: '导出草稿', exact: true }).click()
      const download = await downloadEvent
      const downloadedPath = await download.path()
      if (!downloadedPath) throw new Error('draft export has no downloaded file')
      const draftBytes = await readFile(downloadedPath)
      expect(JSON.parse(draftBytes.toString())).toMatchObject({ draft: { name: '订单 A 入库核对' } })
      await panel.getByLabel('选择工作流草稿文件', { exact: true }).setInputFiles({
        name: 'workflow-draft.json', mimeType: 'application/json', buffer: draftBytes,
      })
      await panel.getByText('草稿已导入，可继续编辑并检查。', { exact: true }).waitFor()
      await panel.getByText('开发调试', { exact: true }).click()
      expect(await panel.getByRole('textbox', { name: '启动参数（JSON 对象）', exact: true }).inputValue()).toBe('{}')
      await screenshot('DH工作流_开发调试_展开')
      await panel.getByRole('button', { name: '新建模拟预览', exact: true }).click()
      for (let index = 0; index < 4; index++) {
        await panel.getByRole('button', { name: '模拟执行当前节点', exact: true }).click()
      }
      await panel.getByRole('button', { name: '模拟通过', exact: true }).waitFor()
      expect(await panel.getByRole('button', { name: '模拟执行当前节点', exact: true }).count()).toBe(0)
      await capture('human')
      await screenshot('DH工作流_模拟审核')
      await panel.getByRole('button', { name: '模拟待办 (1)', exact: true }).click()
      await panel.getByRole('button', { name: '查看预览', exact: true }).click()
      await panel.getByRole('button', { name: '模拟通过', exact: true }).click()
      await panel.getByRole('button', { name: '模拟执行当前节点', exact: true }).click()
      await panel.getByRole('button', { name: '模拟数据已到达', exact: true }).waitFor()
      expect(await panel.getByRole('button', { name: '模拟执行当前节点', exact: true }).count()).toBe(0)
      await panel.getByRole('button', { name: '模拟数据已到达', exact: true }).click()
      for (let index = 0; index < 3; index++) {
        await panel.getByRole('button', { name: '模拟执行当前节点', exact: true }).click()
      }
      await panel.getByText('预览完成', { exact: true }).first().waitFor()
      await capture('completed')
      expect(await panel.getByRole('button', { name: '模拟执行当前节点', exact: true }).count()).toBe(0)

      await panel.getByRole('button', { name: '流程编排', exact: true }).click()
      await page.setViewportSize({ width: 1024, height: 900 })
      const fits = await panel.evaluate(element => element.scrollWidth <= element.clientWidth)
      expect(fits).toBe(true)
      await page.setViewportSize({ width: 390, height: 844 })
      await page.locator('[data-sidebar-drawer]').waitFor()
      const openSidebar = page.locator('[data-sidebar-opener]')
      if (await openSidebar.isVisible()) await openSidebar.click()
      await assertBrandUnclipped()
      await screenshot('DH工作流_品牌_窄屏')
      await page.getByRole('button', { name: '收起侧边栏', exact: true }).click()
      const controls = [
        panel.getByLabel('流程名称', { exact: true }), panel.getByLabel('流程说明', { exact: true }),
        ...['保存到服务端', '发布给 DH 使用', '复制流程', '导出草稿', '检查草稿']
          .map(name => panel.getByRole('button', { name, exact: true })),
      ]
      for (const control of controls) {
        const box = await control.boundingBox()
        expect(box).not.toBeNull()
        expect(box!.x).toBeGreaterThanOrEqual(0)
        expect(box!.x + box!.width).toBeLessThanOrEqual(390)
      }
      expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      await screenshot('DH工作流_编辑栏_窄屏')
      await panel.getByText('开发调试', { exact: true }).click()
      const debugInput = panel.getByRole('textbox', { name: '启动参数（JSON 对象）', exact: true })
      expect(await debugInput.isVisible()).toBe(true)
      const debugBox = await debugInput.boundingBox()
      expect(debugBox!.x).toBeGreaterThanOrEqual(0)
      expect(debugBox!.x + debugBox!.width).toBeLessThanOrEqual(390)
      expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      await screenshot('DH工作流_开发调试_窄屏')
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
