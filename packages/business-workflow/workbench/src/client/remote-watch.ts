/** Bridges a typed, reconnecting Remote into a controller-owned subscription. */
import type { Context } from '@deepseek-ai/cordis'

/** One subscription that drains its Remote generation on disposal. */
export interface RemoteWatch {
  dispose(): Promise<void>
}

/** Start observing snapshots, with a fallback notification on carrier loss. */
export type WatchFactory<T> = (consume: (value: T) => Promise<void>, disconnected: () => void) => RemoteWatch

/**
 * Own a reconnecting stream until its controller is disposed.
 * @param remote - Client Remote transport.
 * @param name - physical subscription diagnostic.
 * @param open - typed Host stream.
 * @returns controller-owned factory.
 */
export function watchRemote<T>(remote: Context['remote'], name: string, open: (signal: AbortSignal) => AsyncIterable<T>): WatchFactory<T> {
  return (consume, disconnected) => {
    const stream = remote.$stream<T>({ name, open, carrierFailed: disconnected,
      ended: () => Object.assign(new Error(name + ' ended'), { code: 'gateway/carrier-lost' }) })
    let closed = false
    const reading = (async () => {
      try {
        for await (const item of stream) {
          await consume(item.value)
          item.accept()
        }
      } catch { if (!closed) disconnected() }
    })()
    return { dispose: async () => { closed = true; await stream.dispose(); await reading } }
  }
}
