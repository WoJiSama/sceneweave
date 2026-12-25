/** Exports, queries and workers can run the same preparation to completion. */
export function finishTerrain<T>(steps: Generator<void, T>): T {
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}
