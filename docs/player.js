// Plays the scene in real time. render.mjs opens the page with ?render and drives renderAt(t) itself.
const DURATION = 20;
const params = new URLSearchParams(location.search);

try {
  await import('./scene.js');
  await window.ready;
  if (!params.has('render')) play();
} catch (e) {
  console.error(e);
  document.querySelector('canvas')?.remove();
  document.getElementById('fallback').hidden = false;
}

function play() {
  const LEVELS = [1, 0.75, 0.5, 0.35]; // internal resolution, relative to 1920x1080
  let level = matchMedia('(pointer: coarse)').matches ? 1 : 0;
  window.setQuality(LEVELS[level]);

  let clock = 0, last = 0, frames = 0, spent = 0;
  function frame(now) {
    // Cap the step: a stall or a hidden tab pauses the animation instead of skipping ahead.
    const real = last ? (now - last) / 1000 : 0;
    last = now;
    clock = (clock + Math.min(real, 0.1)) % DURATION;
    window.renderAt(clock);

    // Lower the resolution when the device cannot keep up (below ~40 fps).
    if (real > 0 && real < 1) { frames++; spent += real; }
    if (spent > 1.5) {
      if (spent / frames > 1 / 40 && level < LEVELS.length - 1) window.setQuality(LEVELS[++level]);
      frames = 0; spent = 0;
    }
    window.playState = { clock, quality: LEVELS[level] };
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
