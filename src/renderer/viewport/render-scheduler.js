export function createScheduler(render, request = requestAnimationFrame, cancel = cancelAnimationFrame) {
  let frame = null;
  let paused = false;
  function invalidate() {
    if (paused || frame !== null) return;
    frame = request(() => {
      frame = null;
      if (render()) invalidate();
    });
  }
  function pause() {
    paused = true;
    if (frame !== null) cancel(frame);
    frame = null;
  }
  return { invalidate, pause, resume() { paused = false; invalidate(); } };
}
