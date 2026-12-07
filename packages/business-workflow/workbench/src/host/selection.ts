/** Conversation binding reduces model-visible tools and enforces the same restriction at dispatch. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type { WorkflowChoice } from '../shared/runtime.ts'

const allowed = new Set(['business_workflow_list', 'business_workflow_start', 'business_workflow_status', 'business_workflow_cancel'])
/** Ordinary chat can suggest workflows but cannot create a new instance. */
export const ordinaryInstruction = 'This conversation is in ordinary chat mode. You may discuss or recommend published business workflows, '
  + 'but cannot start one. Ask the user to manually select a workflow in the conversation workflow selector before requesting execution. '
  + 'Do not change the selection or use another tool or service to bypass it. Existing runs remain active; use their returned runId for progress questions.'
const collaborativeInstruction = 'This conversation is in ordinary chat mode. You can use available workflows from the catalog or a dedicated workflow tool only when the user asks you to execute one. '
  + 'For suggestions or discussion, do not start a workflow. Use the returned runId to check progress. '
  + 'Workflows with manual binding require the user to select them first. Human review always requires the user to act in DH.'
/** Stable model instruction; selected workflow metadata is a separate durable prompt context. */
export const selectionInstruction = 'This conversation is bound to the selected published business workflow. '
  + 'Use business_workflow_list to inspect its declared inputs, then business_workflow_start when the user requests execution. '
  + 'Ask for missing required inputs. Selecting a workflow alone does not request execution. '
  + 'For progress questions, query the runId already returned; do not start again. '
  + 'Starting suspends further model steps. The conversation remains pending without model polling while the workflow runs or waits for human review. '
  + 'Approval resumes engine execution automatically; saved completion or failure evidence resumes this conversation for a final response. '
  + 'Human review is available from this conversation\'s review card or the workflow page and requires the user\'s explicit UI action. Event confirmation stays in the workflow page. If the selected version is unavailable, ask the user to reselect it. '
  + 'Only the user can change this binding or return to ordinary chat through the workflow selector.'

/** Install plugin-owned admission and prompt contributions over the authoritative binding table.
 * @param ctx - tools and prompt registries.
 * @param selected - authoritative per-conversation choice; null allows ordinary chat.
 * @param collaborative - whether any published workflow opts into ordinary chat.
 * @returns refreshes the active Agent restrictions after a binding commits.
 */
export function installSelectionPolicy(ctx: Context, selected: (owner: string) => WorkflowChoice | null,
  collaborative: () => boolean): (agent: Agent) => void {
  const ownerFor = (scope: object | undefined) => ctx.agents.list().find(agent => agent === scope)?.id
  // A registry guard is monotonic: later scope registrations cannot restore denied bodies.
  ctx.tools.guard((exec) => {
    if (!exec.agent) return
    const choice = selected(exec.agent.id)
    if (!choice && !collaborative() && exec.name === 'business_workflow_start') return 'WORKFLOW_SELECTION_REQUIRED'
    if (choice && !allowed.has(exec.name)) return 'WORKFLOW_CONVERSATION_REQUIRES_SELECTED_WORKFLOW'
  })
  const restrictions = new Map<Agent, { mode: 'bound' | 'ordinary' | 'collaborative'; release: () => void }>()
  const refresh = (agent: Agent): void => {
    const mode = selected(agent.id) ? 'bound' : collaborative() ? 'collaborative' : 'ordinary'
    const previous = restrictions.get(agent)
    if (previous?.mode === mode) return
    const release = mode === 'collaborative' ? () => {} : agent.ctx.tools.restrict(mode === 'bound'
      ? { allow: [...allowed], includeOwn: true }
      : { deny: ['business_workflow_start'], includeOwn: true })
    restrictions.set(agent, { mode, release })
    previous?.release()
  }
  ctx.on('agent/created', ({ agent }) => { refresh(agent) })
  ctx.on('agent/disposed', ({ agent }) => {
    restrictions.get(agent)?.release()
    restrictions.delete(agent)
  })
  ctx.effect(() => () => {
    for (const { release } of restrictions.values()) release()
    restrictions.clear()
  }, 'workflow tool restrictions')
  for (const agent of ctx.agents.list()) refresh(agent)
  ctx.systemPrompt.context({ name: 'business-workflow:conversation', order: ctx.systemPrompt.getSectionOrder('TOOL_WORKFLOW'),
    text: ({ scope }) => {
      const owner = ownerFor(scope)
      const choice = owner ? selected(owner) : null
      return owner ? choice ? `${selectionInstruction}\n\nSelected workflow: ${JSON.stringify(choice)}` : collaborative() ? collaborativeInstruction : ordinaryInstruction : ''
    },
  })
  return refresh
}
