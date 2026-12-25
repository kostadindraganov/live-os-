/** Only measure a real traffic animation, never shader compilation or an idle canvas. */
export function watchFrameRate(onSlow: () => void) {
  if (document.hidden) return;
  let start: number | undefined;
  let frames = 0;
  let frame = requestAnimationFrame(sample);
  document.addEventListener("visibilitychange", stop);
  function stop() {
    cancelAnimationFrame(frame);
    document.removeEventListener("visibilitychange", stop);
  }
  function sample(time: number) {
    if (start === undefined) start = time;
    else frames++;
    const elapsed = time - start;
    if (elapsed < 1500) {
      frame = requestAnimationFrame(sample);
      return;
    }
    stop();
    if (!document.hidden && frames * 1000 < elapsed * 30) onSlow();
  }
  return stop;
}
