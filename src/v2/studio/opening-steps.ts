/** Keep the home progress UI and input responsive during a cold open. */
export async function runOpeningSteps<T>(steps: Generator<void, T>) {
  const scheduler = (globalThis as { scheduler?: { postTask(callback: () => void): Promise<void> } }).scheduler
  const pause = () => scheduler?.postTask ? scheduler.postTask(() => {}) : new Promise(resolve => setTimeout(resolve, 0))
  let start = performance.now()
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
    if (performance.now() - start < 4) continue
    await pause()
    start = performance.now()
  }
}
