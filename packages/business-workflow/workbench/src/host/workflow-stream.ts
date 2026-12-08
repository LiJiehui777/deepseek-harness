/** Observable invalidations with one bounded pending notification per subscriber. */

/**
 * Coalesce a subscriber's pending change notifications and stop at its cancellation.
 * @param signal - caller or Host shutdown.
 * @param subscribe - source registration, called before the initial snapshot.
 * @returns one initial pulse and a pulse after each batch of changes.
 */
export async function* workflowChanges(signal: AbortSignal,
  subscribe: (notify: () => void) => () => void): AsyncIterable<void> {
  signal.throwIfAborted()
  let wake = Promise.withResolvers<void>()
  let pending = true
  let timer: ReturnType<typeof setTimeout> | undefined
  const notify = (): void => {
    pending = true
    timer ??= setTimeout(() => { timer = undefined; wake.resolve() }, 50)
  }
  const stop = subscribe(notify)
  const abort = () => { wake.resolve() }
  signal.addEventListener('abort', abort, { once: true })
  try {
    while (!signal.aborted) {
      if (!pending || timer !== undefined) await wake.promise
      if (signal.aborted) break
      pending = false
      wake = Promise.withResolvers<void>()
      yield
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    stop()
  }
}
