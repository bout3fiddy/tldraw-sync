// Runs `run` after the canvas has painted, then between tasks, and returns how to call it off.
// iPad Safari has no idle callback.
export function after_paint(run: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const frame = requestAnimationFrame(() => {
    timer = setTimeout(run, 0)
  })
  return () => {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
  }
}
