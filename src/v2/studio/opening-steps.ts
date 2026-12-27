/** Keep the home progress UI and input responsive during a cold open. */
export async function runOpeningSteps<T>(steps: Generator<void, T>, signal?: AbortSignal, background = false) {
  const scheduler = (globalThis as { scheduler?: { postTask(callback: () => void, options?: { priority: 'background' }): Promise<void> } }).scheduler
  const pause = () => scheduler?.postTask ? scheduler.postTask(() => {}, background ? { priority: 'background' } : undefined)
    : new Promise(resolve => setTimeout(resolve, 0))
  // The cancellable geometry pass follows a freshly submitted WebGL frame.
  // Commit the navigation controls before starting its first slice.
  if (signal) {
    signal.throwIfAborted()
    await pause()
  }
  let start = performance.now()
  for (;;) {
    signal?.throwIfAborted()
    const step = steps.next()
    if (step.done) return step.value
    if (performance.now() - start < 4) continue
    await pause()
    start = performance.now()
  }
}
