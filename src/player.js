// Plays the scene in real time. render.mjs opens the page with ?render and drives renderAt(t) itself.
const DURATION = 20;

try {
  await import('./scene.js');
  await window.ready;
  if (!new URLSearchParams(location.search).has('render')) play();
} catch (e) {
  console.error(e);
  document.querySelector('canvas')?.remove();
  document.getElementById('fallback').hidden = false;
}

function play() {
  // [internal resolution, share of tree particles]
  const LEVELS = [[1, 1], [0.75, 0.6], [0.55, 0.45], [0.4, 0.3]];
  let level = matchMedia('(pointer: coarse)').matches ? 1 : 0;
  let settled = false, before = 0; // before: frame time at the previous, higher level
  const apply = () => window.setQuality(...LEVELS[level]);
  apply();

  let resizeTimer;
  addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => window.layout(innerWidth / innerHeight), 120);
  });
  // Phones may drop the GPU context while the page is in the background.
  document.querySelector('canvas').addEventListener('webglcontextrestored', () => location.reload());

  let clock = 0, last = 0, frames = 0, spent = 0, warmup = 10;
  function frame(now) {
    requestAnimationFrame(frame);
    if (last && now - last < 10) return; // 120 Hz screens: draw every other refresh to save battery
    // Cap the step: a stall or a hidden tab pauses the animation instead of skipping ahead.
    const real = last ? (now - last) / 1000 : 0;
    last = now;
    clock = (clock + Math.min(real, 0.1)) % DURATION;
    window.renderAt(clock);
    if (warmup > 0) warmup--;
    else if (real < 1) { frames++; spent += real; }
    if (spent > 1.5) { if (!settled) adapt(spent / frames); frames = 0; spent = 0; }
    window.playState = { clock, level };
  }

  // Step down while below ~40 fps. If that does not help, the browser itself is limiting the
  // frame rate (e.g. low power mode at 30 fps), so go back to the sharper level and stay there.
  function adapt(time) {
    if (before && time > before * 0.9) { level--; settled = true; apply(); return; }
    before = 0;
    if (time > 1 / 40 && level < LEVELS.length - 1) { before = time; level++; apply(); }
  }
  requestAnimationFrame(frame);
}
