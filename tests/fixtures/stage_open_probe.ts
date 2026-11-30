// Browser clock, from navigation (cold) or the actual board link's click (return). Record the
// first frame with a decoded preview or an on-screen fixture shape, never the empty canvas.
export function stage_open_probe() {
  const seen = { start: 0, shape: -1, preview: -1, surface: -1, interactive: -1 }
  Object.assign(window, { stageOpenSample: seen })
  let frame = 0
  const watch = () => {
    const now = Math.round(performance.now() - seen.start)
    const img = document.querySelector<HTMLImageElement>('.stage-preview img')

    if (seen.preview < 0 && img?.complete && img.naturalWidth) seen.preview = now

    if (seen.surface < 0 && document.querySelector('.surface')) seen.surface = now

    const box = document
      .querySelector('[data-shape-id="shape:scene-house-172"] svg')
      ?.getBoundingClientRect()

    if (
      seen.shape < 0 &&
      box &&
      box.width &&
      box.right > 0 &&
      box.left < innerWidth &&
      box.bottom > 0 &&
      box.top < innerHeight
    )
      seen.shape = now

    if (document.querySelector('#stage-pair')) seen.interactive = now
    else if (now < 30_000) frame = requestAnimationFrame(watch)
  }

  document.addEventListener(
    'click',
    (event) => {
      if (!(event.target instanceof Element) || !event.target.closest('.rail__link')) return

      cancelAnimationFrame(frame)
      Object.assign(seen, {
        start: performance.now(),
        shape: -1,
        preview: -1,
        surface: -1,
        interactive: -1,
      })
      frame = requestAnimationFrame(watch)
    },
    true,
  )
  frame = requestAnimationFrame(watch)
}
