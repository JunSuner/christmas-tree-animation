// Renders the scene headlessly and encodes 1920x1080 @ 60fps H.264.
//   node render.mjs stills 0,2.5,4,8        -> out/stills/t_<t>.png
//   node render.mjs video [--workers 3] [--audio <file>] [--out out/christmas_tree_1080p60.mp4]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const FPS = 60, DURATION = 20.0;
const TOTAL = Math.round(FPS * DURATION) + 1; // 1201 frames, like the source
const BROWSER = process.env.BROWSER_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

const args = process.argv.slice(2);
const mode = args[0];
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.woff2': 'font/woff2', '.woff': 'font/woff', '.json': 'application/json' };
function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const p = path.join(ROOT, 'docs', decodeURIComponent(req.url.split('?')[0]));
      if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
      fs.createReadStream(p).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

async function openPage(port) {
  const browser = await puppeteer.launch({
    executablePath: BROWSER, headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-gpu-vsync',
      '--window-size=1920,1080', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
    protocolTimeout: 600000,
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('[page]', m.text()); });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.goto(`http://127.0.0.1:${port}/index.html?render`, { waitUntil: 'load' });
  await page.waitForFunction('window.ready !== undefined', { timeout: 120000 });
  await page.evaluate('window.ready');
  return { browser, page };
}

const grab = (page, t) => page.evaluate((t) => {
  window.renderAt(t);
  return document.querySelector('canvas').toDataURL('image/png').split(',')[1];
}, t);

async function stills(times) {
  const srv = await serve();
  const { browser, page } = await openPage(srv.address().port);
  const dir = path.join(ROOT, 'out', 'stills'); fs.mkdirSync(dir, { recursive: true });
  for (const t of times) {
    const t0 = Date.now();
    const b64 = await grab(page, t);
    fs.writeFileSync(path.join(dir, `t_${t.toFixed(2)}.png`), Buffer.from(b64, 'base64'));
    console.log(`t=${t} ${(Date.now() - t0)} ms`);
  }
  await browser.close(); srv.close();
}

function ffmpegSegment(file) {
  return spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-',
    '-c:v', 'libx264rgb', '-preset', 'ultrafast', '-crf', '0', '-r', String(FPS), file], { stdio: ['pipe', 'inherit', 'inherit'] });
}

async function worker(port, k, from, to, segDir) {
  const { browser, page } = await openPage(port);
  const file = path.join(segDir, `seg_${String(k).padStart(2, '0')}.mp4`);
  const ff = ffmpegSegment(file);
  const done = new Promise((r) => ff.on('close', r));
  const t0 = Date.now();
  for (let f = from; f < to; f++) {
    const b64 = await grab(page, f / FPS);
    const buf = Buffer.from(b64, 'base64');
    if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
    if ((f - from) % 30 === 0) {
      const el = (Date.now() - t0) / 1000, n = f - from + 1;
      console.log(`[w${k}] frame ${f} (${n}/${to - from}) ${(el / n).toFixed(2)} s/frame, eta ${((to - from - n) * el / n / 60).toFixed(1)} min`);
    }
  }
  ff.stdin.end(); await done; await browser.close();
  return file;
}

async function video() {
  const workers = Number(opt('--workers', 3));
  const out = path.resolve(ROOT, opt('--out', 'out/christmas_tree_1080p60.mp4'));
  const audio = opt('--audio', null);
  const segDir = path.join(ROOT, 'out', 'segments'); fs.mkdirSync(segDir, { recursive: true });
  const srv = await serve();
  const per = Math.ceil(TOTAL / workers);
  const jobs = [];
  for (let k = 0; k < workers; k++) {
    const a = k * per, b = Math.min(TOTAL, a + per);
    if (a < b) jobs.push(worker(srv.address().port, k, a, b, segDir));
  }
  const files = await Promise.all(jobs);
  srv.close();
  const list = path.join(segDir, 'list.txt');
  fs.writeFileSync(list, files.map((f) => `file '${f.replace(/\\/g, '/')}'`).join('\n'));
  const ffArgs = ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list];
  if (audio) ffArgs.push('-i', audio, '-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-b:a', '192k', '-shortest');
  ffArgs.push('-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-fps_mode', 'cfr', '-r', String(FPS),
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '14', '-profile:v', 'high',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', out);
  await new Promise((r, j) => spawn('ffmpeg', ffArgs, { stdio: 'inherit' }).on('close', (c) => c ? j(new Error('ffmpeg ' + c)) : r()));
  console.log('wrote', out);
}

if (mode === 'stills') await stills((args[1] || '0,1,2,3,4,5,6,7,8,9,12,15,19').split(',').map(Number));
else if (mode === 'video') await video();
else if (mode === 'eval') { const srv = await serve(); const { browser, page } = await openPage(srv.address().port); for (const code of args.slice(1)) console.log(JSON.stringify(await page.evaluate(code))); await browser.close(); srv.close(); }
else console.log('usage: node render.mjs stills 0,2,4 | video [--workers N] [--audio file] [--out file]');
