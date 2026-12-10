/** Identify the execution capabilities added to the enhanced CLI account service. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-cli-account'

interface WorkflowCliAccounts {
  registeredAccountPhase?(packageName: string): string | undefined
  runRegistered?(packageName: string, args: readonly string[], signal: AbortSignal):
    Promise<{ exitCode: number | null; stdout: string }> | undefined
}

/**
 * Adapt the optional account service to the capabilities known to a workflow.
 * @param ctx - workflow Host scope.
 * @returns the current account service, whose workflow methods may be absent.
 */
export function workflowCliAccounts(ctx: Context): WorkflowCliAccounts | undefined {
  return ctx.get('cliAccounts')
}
