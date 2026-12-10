/** Mount the isolated business-workflow workbench through existing DH panel slots. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import businessWorkflowsRemote from '@deepseek-ai/dsh-business-workflow-workbench/remote'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { WorkbenchPage, WorkflowIcon } from './WorkbenchPage.tsx'
import { createWorkbenchStore } from './store.ts'
import { en, NS, zh, type WorkbenchKey } from './locales.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { WorkflowChooser } from './WorkflowChooser.tsx'
import { ConversationChoiceController } from './conversation-controller.ts'
import { EngineController } from './engine-controller.ts'
import { watchRemote } from './remote-watch.ts'
import { ReviewController } from './review-controller.ts'
import { WorkflowSubPluginsPanel } from './SubPluginPanel.tsx'
import { ConversationReviews } from './ConversationReviews.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Business-workflow editing and simulation copy. */
    'business-workflow': WorkbenchKey
  }
}

/** Required browser registration services. */
export const inject = ['slots', 'locale', 'remote']

function downloadFile(data: Blob, filename: string): void {
  const url = URL.createObjectURL(data)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

/**
 * Register the workflow sidebar, workbench, and conversation controls.
 * @param ctx - browser plugin scope with the module loader's shared services.
 */
export function apply(ctx: Context): void {
  if (!ctx.get('remote.businessWorkflows')) {
    ctx.effect(() => ctx.remote.$mount(businessWorkflowsRemote), 'business-workflow: stand-alone Remote')
  }
  ctx.inject(['remote.businessWorkflows'], mountWorkbench)
}

function mountWorkbench(ctx: Context): void {
  const panel = 'business-workflow' as MainPanelId
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'business-workflow: locale')
  const t = ctx.locale.bind(NS)
  const store = createWorkbenchStore(t)
  const engine = new EngineController(ctx.remote.businessWorkflows,
    watchRemote(ctx.remote, 'Workflow workbench', signal => ctx.remote.businessWorkflows.watchWorkbench(signal)))
  const face = engine.face()
  ctx.effect(() => () => engine.dispose(), 'business-workflow: engine projection')
  void engine.load()
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: panel, locale: NS, store,
    inject: () => ({
      ...face,
      download: (text: string): void => { downloadFile(new Blob([text], { type: 'application/json' }), 'workflow-draft.json') },
      downloadPackage: downloadFile,
    }),
  }, WorkbenchPage))
  ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item', id: 'workflow-subplugins', order: 45, locale: NS,
    label: () => t('subPluginTitle'), inject: () => face,
  }, WorkflowSubPluginsPanel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: panel, order: 10, locale: NS, label: () => t('panel'),
  }, WorkflowIcon))
  ctx.inject(['sessions'], (scope) => {
    const controllers = new Map<SessionId, ConversationChoiceController>()
    const reviews = new Map<SessionId, ReviewController>()
    scope.on('connection/reset', () => {
      for (const controller of [...controllers.values(), ...reviews.values()]) void controller.load()
    })
    scope.effect(() => async () => {
      await Promise.all([...controllers.values(), ...reviews.values()].map(controller => controller.dispose()))
    })
    scope.slots.inject('conversation.input.left', () => scope.slots.register({
      name: 'conversation.input.left', id: 'business-workflow', order: 20, locale: NS,
      inject: (sessionId) => {
        let controller = controllers.get(sessionId)
        if (!controller) {
          const sessionScope = scope.sessions.scope(sessionId)
          if (!sessionScope) throw new Error('WORKFLOW_SESSION_SCOPE_MISSING')
          controller = new ConversationChoiceController(scope.remote.businessWorkflows, sessionId)
          const owned = controller
          controllers.set(sessionId, owned)
          sessionScope.effect(() => async () => { controllers.delete(sessionId); await owned.dispose() })
          void owned.load()
        }
        return controller.face()
      },
    }, WorkflowChooser))
    scope.slots.inject('conversation.input.dock', () => scope.slots.register({
      name: 'conversation.input.dock', id: 'business-workflow-reviews', order: 20, locale: NS,
      inject: (sessionId) => {
        let controller = reviews.get(sessionId)
        if (!controller) {
          const binding = scope.sessions.binding(sessionId)
          if (!binding) throw new Error('WORKFLOW_SESSION_SCOPE_MISSING')
          const { session, ctx: sessionScope } = binding
          const catalog = scope.sessions.list
          const isReady = () => {
            const state = session.getSnapshot()
            // The history baseline can arrive before the Host finishes activating a cold session.
            return state.openState === 'open' && !state.removed && state.subagent === null
              && catalog.getSnapshot().byId[sessionId]?.agentAvailable === true
              && !sessionId.startsWith('enterprise-')
          }
          const owned = new ReviewController(scope.remote.businessWorkflows, sessionId, () => { void engine.load() }, isReady,
            watchRemote(scope.remote, 'Workflow reviews', signal => scope.remote.businessWorkflows.watchConversationReviews(sessionId, signal)))
          controller = owned
          reviews.set(sessionId, owned)
          sessionScope.effect(() => {
            const changed = () => { owned.syncReadiness() }
            const stopSession = session.subscribe(changed)
            const stopCatalog = catalog.subscribe(changed)
            changed()
            return async () => {
              stopSession()
              stopCatalog()
              reviews.delete(sessionId)
              await owned.dispose()
            }
          })
        }
        return controller.face()
      },
    }, ConversationReviews))
  })

}
