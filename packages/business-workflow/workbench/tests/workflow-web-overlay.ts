/** Shipped workbench composition and an isolated engine for the browser acceptance suites. */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { REPO_ROOT } from '../../../../apps/web/tests/support.ts'
import { FlowableClient, string } from '../src/host/flowable.ts'

export const baseUrl = process.env.DSH_FLOWABLE_TEST_URL
export const password = process.env.DSH_FLOWABLE_TEST_PASSWORD
export const engines = ['typescript', 'flowable'] as const
type Engine = typeof engines[number]

export async function workflowOverlay(dir: string, tenant: string, engine: Engine, provider: string): Promise<string[]> {
  const examples = join(REPO_ROOT, 'apps/cli/config/examples')
  const base = join(examples, 'ztt/cordis.yml')
  const path = join(dir, 'cordis.yml')
  const template = await readFile(engine === 'typescript' ? base : join(examples, 'ztt-flowable-legacy/cordis.yml'), 'utf8')
  const config = template
    .replace(/^(- id: business-workflow-workbench\r?\n  disabled: )true$/mu, '$1false')
    .replace('tenantId: dh-business', `tenantId: ${tenant}`)
  const isolated = engine === 'typescript'
    ? config.replace(/^    (baseUrl|username|passwordEnv):.*\n/gmu, '')
    : config.replace('passwordEnv: DH_FLOWABLE_PASSWORD', 'passwordEnv: DSH_FLOWABLE_TEST_PASSWORD')
      .replace('baseUrl: http://127.0.0.1:8082/flowable-rest/', `baseUrl: ${baseUrl}`)
  await writeFile(path, isolated + `\n- id: agent-default-model\n  config:\n    provider: ${provider}\n    model: fixture\n`)
  return engine === 'typescript' ? [path] : [base, path]
}

export async function clearWorkflowTenant(tenant: string, engine: Engine): Promise<void> {
  if (engine === 'typescript' || !baseUrl || !password) return
  const api = new FlowableClient({ baseUrl, username: 'dh-workflow', requestTimeoutMs: 5000 },
    () => Promise.resolve(password), new AbortController().signal)
  for (const deployment of await api.list(`service/repository/deployments?tenantId=${tenant}&size=100`)) {
    await api.request(`service/repository/deployments/${string(deployment.id)}?cascade=true`, 'DELETE')
  }
}
