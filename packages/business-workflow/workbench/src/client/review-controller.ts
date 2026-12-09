/** Session-owned review reads and explicit operator decisions over the existing Flowable tasks. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { RemoteWatch, WatchFactory } from './remote-watch.ts'
import type { ConversationReviews, ConversationReviewTask, ConversationReviewDetail, HumanReviewDecision, ProcessDetail, ProcessId, RetryWorkflowStepOptions, WorkItemId } from '../shared/runtime.ts'

type CloseProcessAction = 'unfollow' | 'cancel'

/** One conversation's pending reviews and selected, task-addressed detail. */
export interface ReviewState {
  inbox: ConversationReviews | null
  selected: ConversationReviewTask | null
  detail: ConversationReviewDetail | null
  busy: boolean
  inboxError: string
  detailError: boolean
  submitError: 'stale' | 'unconfirmed' | 'comment' | 'fields' | 'target' | null
  followError: boolean
  processActionError: { id: ProcessId; action: CloseProcessAction } | null
  decision: 'approved' | 'rejected' | 'reworked' | null
  progress: { id: ProcessId; detail: ProcessDetail | null; error: string } | null
}
/** Plain review controls and renderer-owned observation. */
export interface ReviewFace {
  hooks: { workflowReviews: SnapshotStore<ReviewState> }
  refreshReviews: () => void
  openReview: (task: ConversationReviewTask) => void
  closeReview: () => void
  decideReview: (approved: boolean, decision?: HumanReviewDecision) => void
  followProcess: (id: ProcessId) => void
  unfollowProcess: (id: ProcessId) => void
  cancelProcess: (id: ProcessId) => void
  retryProgress: (id: ProcessId, receipt: WorkItemId, options: RetryWorkflowStepOptions) => void
  openProgress: (id: ProcessId) => void
  closeProgress: () => void
}
const unwrap = <T>(result: RemoteResult<T>): T => {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

const submitError = (error: unknown): NonNullable<ReviewState['submitError']> => {
  const message = error instanceof Error ? error.message : ''
  if (message.includes('WORKFLOW_REVIEW_COMMENT_REQUIRED')) return 'comment'
  if (message.includes('WORKFLOW_REVIEW_FIELDS_INVALID')) return 'fields'
  if (message.includes('WORKFLOW_REWORK_TARGET_NOT_VISITED')) return 'target'
  return /CURRENT_HUMAN_TASK_REQUIRED|FLOWABLE_HTTP_(404|409)/.test(message) ? 'stale' : 'unconfirmed'
}

/** Serialize reads and decisions, ignore replaced selections, and drain accepted work at disposal. */
export class ReviewController {
  private readonly store = createSnapshotStore<ReviewState>({ inbox: null, selected: null, detail: null,
    busy: false, inboxError: '', detailError: false, submitError: null, followError: false, processActionError: null,
    decision: null, progress: null })
  private operation: Promise<void> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private ready = false
  private readinessVersion = 0
  private inboxVersion = 0
  private closed = false
  private streaming = false
  private observation: RemoteWatch | undefined
  private stopping = Promise.resolve()

  constructor(private readonly api: Context['remote']['businessWorkflows'], private readonly sessionId: SessionId,
    private readonly onDecision: () => void, private readonly isSessionReady: () => boolean,
    private readonly watch?: WatchFactory<ConversationReviews>) {}

  private canRead(): boolean { return !this.closed && this.isSessionReady() }

  /** Start reading once history and Host activation are ready; pause when either is lost. */
  syncReadiness(): void {
    const ready = this.canRead()
    if (this.ready === ready) return
    this.ready = ready
    this.readinessVersion++
    clearTimeout(this.timer)
    if (!ready) { this.stopWatching(); return }
    if (this.watch) {
      const version = this.readinessVersion
      this.observation = this.watch(inbox => this.receive(inbox, version), () => {
        if (!this.isCurrentRead(version)) return
        this.streaming = false
        this.armFallback()
      })
      this.armFallback()
    } else void this.enqueue(() => this.read())
  }

  private stopWatching(): void {
    const observation = this.observation
    this.observation = undefined
    this.streaming = false
    if (observation) this.stopping = Promise.all([this.stopping, observation.dispose()]).then(() => {})
  }

  private receive(inbox: ConversationReviews, version: number): Promise<void> {
    if (!this.isCurrentRead(version)) return Promise.resolve()
    this.streaming = true
    clearTimeout(this.timer)
    const inboxVersion = this.inboxVersion
    return this.enqueue(async () => {
      if (!this.isCurrentRead(version) || inboxVersion !== this.inboxVersion) return
      this.acceptInbox(inbox)
      if (inbox.error) return
      await this.readReview(version, false)
      await this.readProgress(version)
    })
  }

  private armFallback(): void {
    clearTimeout(this.timer)
    if (this.streaming || !this.canRead()) return
    const interval = this.store.getSnapshot().inbox?.refreshIntervalMs ?? (this.watch ? 1000 : undefined)
    if (interval) this.timer = setTimeout(() => { void this.load() }, interval)
  }

  /** Obtain callbacks and the standard slot hook source. @returns the private review face. */
  face(): ReviewFace {
    return {
      hooks: { workflowReviews: this.store },
      refreshReviews: () => {
        if (this.canRead() && !this.store.getSnapshot().busy) void this.enqueue(() => this.read(true))
      },
      openReview: (task) => {
        if (!this.canRead() || this.store.getSnapshot().busy) return
        this.select(task)
        void this.enqueue(() => this.streaming ? this.readReview(this.readinessVersion, false) : this.read())
      },
      closeReview: () => { this.select(null) },
      decideReview: (approved, decision) => { this.decide(approved, decision) },
      retryProgress: (id, receipt, options) => { this.retryProgress(id, receipt, options) },
      openProgress: (id) => {
        if (!this.canRead() || this.store.getSnapshot().busy) return
        this.select(null)
        this.store.update((state) => { state.progress = { id, detail: null, error: '' } })
        void this.enqueue(() => this.readProgress(this.readinessVersion))
      },
      closeProgress: () => { this.store.update((state) => { state.progress = null }) },
      followProcess: (id) => { this.follow(id) },
      unfollowProcess: (id) => { this.closeProcess(id, 'unfollow') },
      cancelProcess: (id) => { this.closeProcess(id, 'cancel') },
    }
  }

  private select(task: ConversationReviewTask | null): void {
    this.store.update((state) => {
      state.selected = task; state.detail = null; state.decision = null; state.detailError = false; state.submitError = null
      if (task) state.progress = null
    })
  }

  /** Refresh pending tasks and any open detail; overlapping refreshes share one operation. @returns settled read. */
  load(): Promise<void> {
    if (!this.canRead()) return Promise.resolve()
    return this.operation ?? this.enqueue(() => this.read())
  }

  private isCurrentRead(version: number): boolean { return this.canRead() && this.readinessVersion === version }

  private async read(reconcileSubmission = false): Promise<void> {
    if (!this.canRead()) return
    const version = this.readinessVersion
    try {
      const inbox = unwrap(await this.api.conversationReviews(this.sessionId))
      if (!this.isCurrentRead(version)) return
      this.acceptInbox(inbox, reconcileSubmission)
      if (inbox.error) return
    } catch (error) {
      if (this.isCurrentRead(version)) this.store.update((state) => {
        state.inboxError = error instanceof Error ? error.message : 'WORKFLOW_INBOX_READ_FAILED'
        if (state.progress) state.progress.error = state.inboxError
      })
      return
    }
    await this.readReview(version, reconcileSubmission)
    await this.readProgress(version)
  }

  private acceptInbox(inbox: ConversationReviews, reconcileSubmission = false): void {
    this.store.update((state) => {
      state.inbox = inbox
      state.inboxError = inbox.error
      if (!inbox.error && reconcileSubmission) {
        state.followError = false
        state.processActionError = null
      }
      if (inbox.error && state.progress) state.progress.error = inbox.error
    })
  }

  private async readReview(version: number, reconcileSubmission: boolean): Promise<void> {
    const { selected } = this.store.getSnapshot()
    if (!selected || !this.isCurrentRead(version)) return
    const stillSelected = () => this.isCurrentRead(version) && this.store.getSnapshot().selected === selected
    try {
      const detail = unwrap(await this.api.conversationReviewDetail(this.sessionId, selected.processId, selected.taskId))
      if (stillSelected()) this.store.update((state) => {
        state.detail = detail
        state.detailError = false
        if (reconcileSubmission || detail.inputJson === null) state.submitError = null
      })
    } catch {
      if (stillSelected()) this.store.update((state) => { state.detailError = true })
    }
  }

  private async readProgress(version: number): Promise<void> {
    const selected = this.store.getSnapshot().progress
    if (!this.isCurrentRead(version) || !selected) return
    try {
      const detail = unwrap(await this.api.conversationProcessDetail(this.sessionId, selected.id))
      if (this.isCurrentRead(version) && this.store.getSnapshot().progress === selected) this.store.update((state) => {
        state.progress = { id: selected.id, detail, error: '' }
      })
    } catch (error: unknown) {
      if (this.isCurrentRead(version) && this.store.getSnapshot().progress === selected) this.store.update((state) => {
        state.progress = { ...selected, error: error instanceof Error ? error.message : 'WORKFLOW_PROGRESS_FAILED' }
      })
    }
  }

  private async submit(selected: ConversationReviewTask, approved: boolean, decision?: HumanReviewDecision): Promise<void> {
    let process: ProcessDetail
    try {
      process = unwrap(await this.api.reviewFromConversation(this.sessionId, selected.processId, selected.taskId, approved, decision))
    } catch (error) {
      if (!this.closed && this.store.getSnapshot().selected === selected) this.store.update((state) => {
        state.submitError = submitError(error)
      })
      return
    }
    if (this.closed) return
    if (this.store.getSnapshot().selected === selected) this.store.update((state) => {
      state.detail = { process, inputJson: null }; state.detailError = false; state.decision = approved ? 'approved' : process.status === 'canceled' ? 'rejected' : 'reworked'
    })
    this.onDecision()
    await this.read()
  }

  private retryProgress(id: ProcessId, receipt: WorkItemId, options: RetryWorkflowStepOptions): void {
    const { progress, busy } = this.store.getSnapshot()
    if (!this.canRead() || busy || progress?.id !== id) return
    this.store.update((state) => { state.busy = true })
    void this.enqueue(async () => {
      try {
        const detail = unwrap(await this.api.retryFromConversation(this.sessionId, id, receipt, options))
        if (!this.closed && this.store.getSnapshot().progress?.id === id) this.store.update((state) => {
          state.progress = { id, detail, error: '' }
        })
        this.onDecision()
        await this.read()
      } catch (error) {
        if (!this.closed) this.store.update((state) => {
          if (state.progress?.id === id) state.progress.error = error instanceof Error ? error.message : 'WORKFLOW_RETRY_FAILED'
        })
      } finally {
        if (!this.closed) this.store.update((state) => { state.busy = false })
      }
    })
  }

  private decide(approved: boolean, review?: HumanReviewDecision): void {
    const { selected, detail, busy, inboxError, detailError, submitError, decision } = this.store.getSnapshot()
    if (!this.canRead() || busy || inboxError || detailError || submitError === 'stale' || submitError === 'unconfirmed' || decision
      || !selected || !detail || detail.inputJson === null) return
    this.write(() => this.submit(selected, approved, review))
  }

  private follow(id: ProcessId): void {
    if (!this.canRead() || this.store.getSnapshot().busy) return
    this.store.update((state) => { state.followError = false })
    this.write(async () => {
      try {
        unwrap(await this.api.followFromConversation(this.sessionId, id))
      } catch {
        if (!this.closed) this.store.update((state) => { state.followError = true })
        return
      }
      await this.read()
    })
  }

  private closeProcess(id: ProcessId, action: CloseProcessAction): void {
    if (!this.canRead() || this.store.getSnapshot().busy) return
    this.store.update((state) => { state.processActionError = null })
    this.write(async () => {
      try {
        if (action === 'cancel') unwrap(await this.api.cancelFromConversation(this.sessionId, id))
        else unwrap(await this.api.unfollowFromConversation(this.sessionId, id))
      } catch {
        if (!this.closed) this.store.update((state) => { state.processActionError = { id, action } })
        return
      }
      if (this.closed) return
      this.store.update((state) => {
        if (state.progress?.id === id) state.progress = null
        const inbox = state.inbox
        if (!inbox) return
        inbox.following = inbox.following.filter(value => value.processId !== id)
        if (action === 'cancel') {
          const remaining = inbox.items.filter(value => value.processId !== id)
          inbox.total -= inbox.items.length - remaining.length
          inbox.items = remaining
        }
      })
      if (action === 'cancel') this.onDecision()
      await this.read()
      // Frames queued during the write predate the refreshed inbox.
      this.inboxVersion++
    })
  }

  private write(operation: () => Promise<void>): void {
    this.store.update((state) => { state.busy = true })
    void this.enqueue(async () => {
      try { await operation() } finally {
        if (!this.closed) this.store.update((state) => { state.busy = false })
      }
    })
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    if (this.closed) return Promise.resolve()
    clearTimeout(this.timer)
    const pending = (this.operation ?? Promise.resolve()).then(operation).finally(() => {
      if (this.operation !== pending) return
      this.operation = undefined
      this.armFallback()
    })
    this.operation = pending
    return pending
  }

  /** Stop polling and await queued reads and accepted decisions. @returns after quiescence. */
  async dispose(): Promise<void> {
    this.closed = true
    clearTimeout(this.timer)
    this.stopWatching()
    await this.stopping
    await this.operation
  }
}
