/** Shared workflow node labels and artwork. */
import { IconAlarmClockOutlineRegular, IconBranchOutlineRegular, IconChecklistOutlineRegular,
  IconLinkOutlineRegular, IconPlayOutlineRegular, IconRefreshOutlineRegular, IconSettingsOutlineRegular,
  IconSparkleRegular, IconStopFillRegular, IconWorkspaceTreeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { NodeKind } from '../shared/types.ts'

export const nodeIcons = {
  start: IconPlayOutlineRegular, action: IconSettingsOutlineRegular, agent: IconSparkleRegular,
  human: IconChecklistOutlineRegular, condition: IconBranchOutlineRegular, wait: IconAlarmClockOutlineRegular,
  end: IconStopFillRegular, foreach: IconRefreshOutlineRegular, parallel: IconWorkspaceTreeOutlineRegular, join: IconLinkOutlineRegular,
}

export const nodeKindKey = (kind: NodeKind) => kind === 'action' ? 'kind.action' : kind
