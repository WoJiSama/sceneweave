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

/** Spend worker waits on an independent build. The caller owns its result
 * and finishes the other generator after taking ownership of the first. */
export function* fillBuildWait<T>(primary: BuildSteps<T>, other?: BuildSteps<void>): BuildSteps<T> {
  if (!other) return yield* primary
  let joined = false
  try {
    let flush: boolean | void = false
    let running = true
    let step = primary.next()
    while (!step.done) {
      let pause = step.value
      if (running && pause === 'frame') {
        const part = other.next(flush)
        if (part.done) running = false
        else pause = part.value
      }
      flush = yield pause
      step = primary.next(flush)
    }
    joined = true
    return step.value
  } finally {
    if (!joined) {
      cancelBuild(primary)
      cancelBuild(other)
    }
  }
}

type TaskScheduler = { postTask(task: () => void): Promise<void> }

export async function prepareBuild<T>(steps: BuildSteps<T>, signal: AbortSignal, budgetMs = 14, hiddenMount = false): Promise<T> {
  let start = performance.now()
  const scheduler = hiddenMount ? (globalThis as { scheduler?: TaskScheduler }).scheduler : undefined
  let posted = false
  try {
    while (true) {
      signal.throwIfAborted()
      const step = steps.next()
      if (step.done) return step.value
      if (step.value !== 'frame' && performance.now() - start < budgetMs) continue
      // A CPU slice can resume between vsyncs while the viewport is hidden.
      // Never poll a worker/GPU fence in a task loop, or starve presentation.
      if (scheduler?.postTask && !posted && step.value !== 'frame') {
        posted = true
        await scheduler.postTask(() => {})
      } else {
        posted = false
        await yieldToBrowser()
      }
      start = performance.now()
    }
  } finally {
    cancelBuild(steps)
  }
}
