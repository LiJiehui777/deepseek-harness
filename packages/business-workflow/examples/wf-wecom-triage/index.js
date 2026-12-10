import { readFileSync } from 'node:fs'

export const name = "wf-wecom-triage"
export const inject = ['workflowPackages']

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
const { draft } = JSON.parse(readFileSync(new URL('./workflow.json', import.meta.url), 'utf8'))
const settings = {
  "id": "ztt.wecom-triage",
  "tags": [
    "企业微信",
    "待办",
    "人工审批"
  ],
  "dependencies": [
    {
      "actionId": "wecom.todos.create",
      "pluginHint": "企业微信连接器"
    },
    {
      "actionId": "wecom.todos.list",
      "pluginHint": "企业微信连接器"
    }
  ],
  "defaults": {
    "exposureMode": "manual"
  }
}

/** Register the draft for the lifetime of this plugin. */
export function apply(ctx) {
  ctx.workflowPackages.register({ ...settings, version: pkg.version, packageName: pkg.name, draft })
}
