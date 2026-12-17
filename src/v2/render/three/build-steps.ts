/** One geometry pipeline serves synchronous exports and interruptible viewport builds. */
// Passing true resumes a pending GPU wait synchronously for an explicit capture.
export type BuildSteps<T> = Generator<void | 'frame', T, void | boolean>
export type BuildResult<T> = T extends BuildSteps<infer R> ? R : never

export function yieldToBrowser(): Promise<void> {
  return new Promise(resolve => requestAnimationFrame(() => resolve()))
}

export function finishBuild<T>(steps: BuildSteps<T>): T {
  let step = steps.next()
  while (!step.done) step = steps.next(true)
  return step.value
}

/** Close every nested generator so incomplete builds release their trackers. */
export function cancelBuild<T>(steps: BuildSteps<T>): void {
  steps.return(undefined as T)
}

export async function prepareBuild<T>(steps: BuildSteps<T>, signal: AbortSignal, budgetMs = 14): Promise<T> {
  let start = performance.now()
  try {
    while (true) {
      signal.throwIfAborted()
      const step = steps.next()
      if (step.done) return step.value
      if (step.value !== 'frame' && performance.now() - start < budgetMs) continue
      // A chain of tasks can still starve the compositor. Use a real frame.
      await yieldToBrowser()
      start = performance.now()
    }
  } finally {
    cancelBuild(steps)
  }
}
