// Christmas tree particle animation. Every visual is a pure function of time t (seconds),
// so any frame can be rendered independently: window.renderAt(t).
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

// Logical size in px. layout() changes it to match the screen; 1920x1080 is the reference frame.
let W = 1920, H = 1080;
const FOV = 38;
const HT = 10.6;      // tree height
const RT = 4.7;       // tree base radius
const STAR_Y = HT + 0.2;
const PX_SCALE = 540 / Math.tan(THREE.MathUtils.degToRad(FOV / 2)); // world size -> px at distance 1

// ---------- timeline (seconds) ----------
const T = {
  orbMove0: 0.85, orbMove1: 2.4,
  burst: 3.05,
  disc0: 3.85, disc1: 4.75,
  col0: 4.55, col1: 5.15,
  tree0: 5.1,
  ribbon0: 5.45, ribbon1: 6.9,
  lights0: 5.7, lights1: 7.3,
  flash: 8.0,
  ring: 8.2,
  snow0: 8.5,
  text0: 9.4, text1: 12.4,
  aurora0: 4.2, aurora1: 9.0,
  shoot0: 12.55, shoot1: 13.6, shootB0: 18.55, shootB1: 19.6,
  end: 20.0,
};

// ---------- utils ----------
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(1225);
const gauss = () => { let u = 0, v = 0; while (u === 0) u = rand(); v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const easeOut = (x) => 1 - Math.pow(1 - clamp(x), 3);
const easeInOut = (x) => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };

// helix the light orb follows (shared with GLSL)
const HELIX_TURNS = 2.6;
function helix(s, out = new THREE.Vector3()) {
  const th = -s * HELIX_TURNS * Math.PI * 2;
  const r = 0.15 + 6.6 * Math.pow(1 - s, 1.15);
  const y = 0.35 + s * (STAR_Y - 0.35);
  return out.set(r * Math.sin(th), y, r * Math.cos(th));
}
const GLSL_COMMON = /* glsl */`
#define HT ${HT.toFixed(4)}
#define RT ${RT.toFixed(4)}
#define STAR_Y ${STAR_Y.toFixed(4)}
#define PI 3.14159265
vec3 helix(float s){
  float th = -s * ${HELIX_TURNS.toFixed(4)} * 6.2831853;
  float r = 0.15 + 6.6 * pow(1.0 - s, 1.15);
  float y = 0.35 + s * (STAR_Y - 0.35);
  return vec3(r * sin(th), y, r * cos(th));
}
vec3 rotY(vec3 p, float a){ float c = cos(a), s = sin(a); return vec3(c*p.x + s*p.z, p.y, -s*p.x + c*p.z); }
float sat(float x){ return clamp(x, 0.0, 1.0); }
`;

// orb progress along helix
function orbS(t) {
  if (t < T.orbMove0) return 0;
  const k = clamp((t - T.orbMove0) / (T.orbMove1 - T.orbMove0));
  // mostly constant speed with soft start / end
  return 0.5 * (k * k * (3 - 2 * k)) + 0.5 * k;
}
const treeRot = (t) => 0.16 * Math.max(0, t - T.tree0) + 0.0;

// ---------- renderer ----------
const EXPORTING = new URLSearchParams(location.search).has('render');
const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: EXPORTING, powerPreference: 'high-performance' });
renderer.setPixelRatio(1);
renderer.setSize(W, H);
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const overlayScene = new THREE.Scene(); // drawn after bloom (title)
const camera = new THREE.PerspectiveCamera(FOV, W / H, 0.05, 1200);
const RES = new THREE.Vector2(W, H);
const SCALE = { value: PX_SCALE }; // world size -> px, including the camera zoom
const DENS = { value: 1 };         // fraction of the tree particles drawn
const DPR = { value: 1 }; // internal resolution scale, shared by shaders that work in pixels

const additive = (mat) => Object.assign(mat, { transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });

// ---------- background (sky, aurora, pines, ground) ----------
const bgMat = new THREE.ShaderMaterial({
  depthTest: false, depthWrite: false,
  uniforms: {
    uTime: { value: 0 }, uDpr: DPR, uRes: { value: RES }, uHorizon: { value: 0.42 },
    uAurora: { value: 0 }, uWater: { value: 0 }, uTreeScale: { value: 1 }, uPan: { value: 0 },
    uBaseGlow: { value: 0 }, uBaseGlowPos: { value: new THREE.Vector2(0.5, 0.1) },
  },
  vertexShader: `void main(){ gl_Position = vec4(position.xy, 0.9999, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform float uTime, uHorizon, uAurora, uWater, uTreeScale, uPan, uBaseGlow;
    uniform float uDpr; uniform vec2 uRes, uBaseGlowPos;
    float hash(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
    float hash1(float n){ return fract(sin(n)*43758.5453123); }
    float noise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
      return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x), f.y); }
    float fbm(vec2 p){ float v=0.0, a=0.5; for(int i=0;i<5;i++){ v+=a*noise(p); p=p*2.03+vec2(17.1,9.2); a*=0.5; } return v; }

    float treeLayer(vec2 uv, float baseY, float scale, float seed, float density, float edgeOnly){
      float aspect = uRes.x/uRes.y;
      float x = uv.x*aspect + uPan*scale;
      float cellW = 0.075*scale;
      float id0 = floor(x/cellW);
      float cov = 0.0;
      float aa = 1.2/uRes.y;
      for(int k=-2;k<=2;k++){
        float id = id0 + float(k);
        float r1 = hash1(id*1.37+seed), r2 = hash1(id*7.11+seed*3.1), r3 = hash1(id*3.3+seed*0.7), r4 = hash1(id*5.9+seed*1.3);
        float px = (id + 0.5 + (r2-0.5)*0.9)*cellW;
        float sx = px/aspect - uPan*scale/aspect;            // screen-x of the tree
        float dens = density;
        if (edgeOnly > 0.5) dens *= smoothstep(0.22, 0.42, abs(sx-0.5));
        if (r1 > dens) continue;
        float hgt = scale*(0.085 + 0.09*r3);
        float wid = hgt*(0.36 + 0.1*r4);
        float by = baseY - 0.012*scale*r4;
        float dx = abs(x - px);
        float yy = uv.y - by;
        float yn = yy/hgt;
        if (yn < -0.15 || yn > 1.0) continue;
        float ft = fract(yn*4.0 + r4);
        float w = wid*(1.0 - yn)*(0.70 + 0.30*(1.0-ft));
        float inside = smoothstep(w+aa, w-aa, dx)*step(0.0, yn);
        float trunk = step(dx, wid*0.05)*step(-0.15, yn)*step(yn, 0.1);
        cov = max(cov, max(inside, trunk));
      }
      return cov;
    }

    vec3 aurora(vec2 uv, float t){
      float x = uv.x;
      vec3 acc = vec3(0.0);
      // main band across the top, sagging down on the right
      for(int b=0;b<2;b++){
        float fb = float(b);
        float yc = (b==0) ? 0.90 - 0.16*smoothstep(0.45, 1.0, x) - 0.05*smoothstep(0.0,0.35,0.35-x) + 0.03*sin(x*4.0 + t*0.22)
                          : 0.97 - 0.05*x + 0.03*sin(x*6.0 - t*0.3);
        yc += 0.045*(fbm(vec2(x*2.5 + fb*4.0, t*0.07)) - 0.5);
        float dy = uv.y - yc;
        float band = dy < 0.0 ? exp(dy*22.0) : exp(-dy*(b==0 ? 5.0 : 9.0));
        float rays = 0.72 + 0.28*fbm(vec2(x*18.0 + t*0.25 + fb*9.0, uv.y*0.5 + t*0.04));
        float fold = 0.75 + 0.25*sin(x*7.0 + 2.0*fbm(vec2(x*3.0,t*0.1)) + t*0.35);
        vec3 c = mix(vec3(0.06, 0.78, 0.55), vec3(0.10, 0.42, 0.62), smoothstep(0.0, 0.18, dy));
        float strength = (b==0) ? 0.55 : 0.2;
        strength *= mix(0.55, 1.0, smoothstep(0.1, 0.0, abs(x-0.12)) + smoothstep(0.55, 0.9, x));
        acc += c*band*rays*fold*strength;
      }
      return acc;
    }

    void main(){
      vec2 uv = gl_FragCoord.xy / uDpr / uRes;
      float aspect = uRes.x/uRes.y;
      float h = uHorizon;
      float t = uTime;

      // sky
      float sy = clamp((uv.y - h)/(1.0 - h + 1e-3), 0.0, 1.0);
      vec3 col = mix(vec3(0.075, 0.115, 0.195), vec3(0.016, 0.032, 0.075), pow(sy, 0.65));
      col += vec3(0.02, 0.035, 0.06) * exp(-abs(uv.y - h)*14.0);

      // stars
      vec2 g = gl_FragCoord.xy / uDpr / 3.0;
      vec2 id = floor(g); vec2 f = fract(g) - 0.5;
      float r = hash(id);
      if (r > 0.9965 && uv.y > h) {
        float tw = 0.55 + 0.45*sin(t*(1.5 + 3.0*hash(id+3.1)) + r*80.0);
        float b = (0.25 + 0.75*hash(id+7.7)) * tw;
        col += vec3(0.75, 0.82, 1.0) * b * smoothstep(0.55, 0.0, length(f)) * smoothstep(0.0, 0.2, sy) * 0.9;
      }

      // aurora
      if (uAurora > 0.001) col += aurora(uv, t) * uAurora * smoothstep(h, h + 0.12, uv.y);

      // ground
      if (uv.y < h) {
        float d = h - uv.y;
        vec3 gcol = mix(vec3(0.045, 0.075, 0.115), vec3(0.012, 0.03, 0.05), smoothstep(0.0, 0.45, d));
        gcol += vec3(0.0, 0.025, 0.02) * fbm(vec2(uv.x*aspect*3.0/(d+0.05), 2.0/(d+0.05))) * smoothstep(0.0,0.1,d);
        // water ripples reflecting the aurora
        float dz = max(d, 0.004);
        vec2 wp = vec2((uv.x - 0.5)*aspect/dz, 1.0/dz) * vec2(1.6, 1.1);
        float n = fbm(wp*vec2(1.0, 2.2) + vec2(t*0.05, t*0.3));
        float n2 = fbm(wp*vec2(2.1, 4.0) - vec2(t*0.08, t*0.45));
        float rip = smoothstep(0.5, 0.9, n*0.65 + n2*0.45);
        gcol += vec3(0.02, 0.16, 0.14) * rip * uWater * smoothstep(0.02, 0.25, d) * (0.6 + 0.6*smoothstep(0.2,0.0,abs(uv.x-0.5)-0.25));
        gcol += vec3(0.01, 0.05, 0.05) * uWater * smoothstep(0.05, 0.4, d);
        col = mix(col, gcol, smoothstep(0.0, 1.5/uRes.y, d));
      }
      // ground mist band
      col += vec3(0.03, 0.05, 0.08) * exp(-abs(uv.y - h + 0.01)*40.0) * 0.8;

      // distant pine silhouettes
      float s = uTreeScale;
      float c0 = treeLayer(uv, h + 0.006*s, 0.55*s, 11.0, 0.75, 0.0);
      col = mix(col, vec3(0.055, 0.085, 0.14) + 0.02*uAurora*vec3(0.0,0.1,0.08), c0*0.85);
      float c1 = treeLayer(uv, h - 0.012*s, 0.85*s, 37.0, 0.55, 0.0);
      col = mix(col, vec3(0.03, 0.055, 0.095), c1*0.92);
      float c2 = treeLayer(uv, h - 0.045*s, 1.45*s, 71.0, 0.7, 1.0);
      col = mix(col, vec3(0.018, 0.036, 0.065), c2*0.95);

      // light pool around the tree base
      vec2 q = (uv - uBaseGlowPos) * vec2(aspect*0.55, 2.4);
      col += vec3(0.35, 0.45, 0.6) * exp(-dot(q,q)*6.0) * uBaseGlow * 0.18;

      gl_FragColor = vec4(col, 1.0);
    }`,
});
const bg = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bgMat);
bg.frustumCulled = false; bg.renderOrder = -100;
scene.add(bg);

// ---------- generic point material ----------
function pointMaterial(vertexBody, uniforms, extraAttr = '', frag = null) {
  return additive(new THREE.ShaderMaterial({
    uniforms: Object.assign({ uTime: { value: 0 }, uDpr: DPR, uScale: SCALE, uTreeRot: { value: 0 } }, uniforms),
    vertexShader: /* glsl */`
      ${GLSL_COMMON}
      uniform float uTime, uScale, uTreeRot, uDpr;
      ${Object.keys(uniforms).map(k => `uniform ${glslType(uniforms[k].value)} ${k};`).join('\n')}
      ${extraAttr}
      varying vec3 vCol; varying float vAlpha; varying float vSoft;
      void main(){
        vec3 p; vec3 c; float a; float wsize; float soft = 0.0;
        ${vertexBody}
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        float px = wsize * uScale * uDpr / max(-mv.z, 0.01);
        float minPx = 1.6;
        if (px < minPx) { a *= (px/minPx)*(px/minPx); px = minPx; }
        gl_PointSize = min(px, 256.0);
        gl_Position = projectionMatrix * mv;
        vCol = c; vAlpha = a; vSoft = soft;
        if (a <= 0.0005) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      }`,
    fragmentShader: frag || /* glsl */`
      varying vec3 vCol; varying float vAlpha; varying float vSoft;
      void main(){
        vec2 c = gl_PointCoord - 0.5;
        float d = length(c) * 2.0;
        float hard = smoothstep(1.0, 0.25, d);
        float gs = exp(-d*d*4.0);
        float k = mix(hard*hard, gs, vSoft);
        gl_FragColor = vec4(vCol, k * vAlpha);
      }`,
  }));
}
function glslType(v) {
  if (typeof v === 'number') return 'float';
  if (v.isVector2) return 'vec2';
  if (v.isVector3) return 'vec3';
  if (v.isVector4) return 'vec4';
  if (v.isColor) return 'vec3';
  return 'float';
}
function pointsFrom(attrs, mat) {
  const geo = new THREE.BufferGeometry();
  for (const [name, [arr, size]] of Object.entries(attrs)) geo.setAttribute(name, new THREE.BufferAttribute(arr, size));
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  scene.add(pts);
  return pts;
}

// ---------- tree particles (trail -> disc -> column -> tree) ----------
const N_TREE = 150000;
const branchPool = [];
const TIERS = 30;
for (let b = 0; b < 2600; b++) {
  const y0 = HT * (1 - Math.sqrt(rand())) * 0.985;
  const y = Math.min(HT * 0.985, (Math.round(y0 / HT * TIERS) + 0.15 * gauss()) * HT / TIERS);
  const env = RT * (1 - y / HT);
  const reach = env * (0.8 + 0.32 * rand()) + 0.08;
  branchPool.push({ y, reach, ang: rand() * Math.PI * 2, droop: 0.22 + 0.12 * rand() });
}
const aTree = new Float32Array(N_TREE * 3), aDisc = new Float32Array(N_TREE * 3), aRnd = new Float32Array(N_TREE * 4);
for (let i = 0; i < N_TREE; i++) {
  let x, y, z;
  const kind = rand();
  if (kind < 0.82) { // needles along drooping branches
    const br = branchPool[Math.floor(rand() * branchPool.length)];
    const s = Math.pow(rand(), 0.65);
    const side = rand() < 0.5 ? -1 : 1;
    const len = (0.05 + 0.22 * (1 - s)) * Math.sqrt(rand()) * Math.min(1, br.reach / 1.5 + 0.3);
    const ca = Math.cos(br.ang), sa = Math.sin(br.ang);
    const r = br.reach * s;
    x = ca * r - sa * side * len; z = sa * r + ca * side * len;
    y = br.y - br.droop * s * s * br.reach * 0.55 + (rand() - 0.5) * 0.035 - len * 0.2;
  } else if (kind < 0.94) { // outer shell
    y = HT * (1 - Math.sqrt(rand()));
    const ang = rand() * Math.PI * 2;
    const r = RT * (1 - y / HT) * (0.9 + 0.14 * rand());
    x = Math.cos(ang) * r; z = Math.sin(ang) * r; y -= 0.15 * (r / RT);
  } else { // inner volume
    y = HT * (1 - Math.sqrt(rand()));
    const ang = rand() * Math.PI * 2;
    const r = RT * (1 - y / HT) * Math.sqrt(rand()) * 0.9;
    x = Math.cos(ang) * r; z = Math.sin(ang) * r;
  }
  y = Math.max(y, 0.02);
  aTree.set([x, y, z], i * 3);
  // galaxy-like disc
  const rr = 0.8 + 13.5 * Math.pow(rand(), 0.6);
  let ang;
  if (rand() < 0.5) { const arm = Math.floor(rand() * 3); ang = arm * 2 * Math.PI / 3 + rr * 0.42 + gauss() * 0.6; }
  else ang = rand() * Math.PI * 2;
  aDisc.set([rr, ang, 0.08 + Math.abs(gauss()) * 0.22 + 0.25 * Math.sin(rr * 1.3 + ang * 3) * 0.3], i * 3);
  aRnd.set([rand(), rand(), rand(), rand()], i * 4);
}
const treeMat = pointMaterial(/* glsl */`
  float t = uTime;
  // 1) burst: from the orb's trail out to the disc
  float st = ${T.burst.toFixed(3)} + aRnd.x*0.1;
  float ke = sat((t - st)/0.38); ke = 1.0 - pow(1.0 - ke, 3.0);
  float dScale = mix(1.0, 0.36, smoothstep(${T.disc0.toFixed(3)}, ${T.disc1.toFixed(3)}, t));
  float rot = max(t - ${T.burst.toFixed(3)}, 0.0) * 0.9;
  float r = aDisc.x * dScale;
  float ang = aDisc.y + rot * (0.5 + 2.6/(1.0 + aDisc.x*0.5));
  vec3 disc = vec3(r*cos(ang), aDisc.z*mix(1.0, 0.5, dScale < 1.0 ? 1.0-dScale : 0.0), r*sin(ang));
  vec3 start = helix(aRnd.x) + (aRnd.yzw - 0.5)*0.5;
  p = mix(start, disc, ke);
  // 2) column of mist
  float kc = smoothstep(${T.col0.toFixed(3)} + aRnd.w*0.25, ${T.col1.toFixed(3)} + aRnd.w*0.25, t);
  float yN = aTree.y / HT;
  float ca = ang + t*1.2;
  float cr = (0.2 + 2.6*aRnd.z*(0.5 + 0.9*aRnd.x)) * (1.0 - 0.55*yN);
  vec3 colp = vec3(cr*cos(ca), aTree.y*0.92 + 0.15, cr*sin(ca));
  p = mix(p, colp, kc);
  // 3) settle onto the tree, bottom first
  float t0 = ${T.tree0.toFixed(3)} + yN*0.7 + aRnd.y*0.35;
  float kt = smoothstep(t0, t0 + 0.75, t);
  vec3 tp = rotY(aTree, uTreeRot);
  tp += 0.012*vec3(sin(t*1.3 + aRnd.y*40.0), sin(t*1.1 + aRnd.z*40.0), cos(t*1.2 + aRnd.w*40.0));
  p = mix(p, tp, kt);

  vec3 white = vec3(0.92, 0.95, 1.0);
  vec3 ice = mix(vec3(0.55, 0.72, 1.0), white, aRnd.w*aRnd.w*0.8);
  c = mix(mix(white, vec3(0.55, 0.68, 1.0), kc), ice, kt);
  float tw = 0.6 + 0.4*sin(t*(1.5 + aRnd.z*5.0) + aRnd.y*60.0);
  float sparkle = step(0.985, aRnd.z) * (0.5 + 0.5*sin(t*6.0 + aRnd.x*90.0));
  // the disc packs into a much smaller area as it shrinks, so fade it to keep it from burning out
  float discA = (0.4 + 0.2*tw) * mix(1.0, 0.19, 1.0 - smoothstep(0.36, 1.0, dScale));
  float mistA = 0.06 + 0.055*tw;
  a = ke * mix(mix(discA, mistA, kc), 0.065 + 0.08*tw, kt);
  // depth cue on the tree: back side dimmer
  float facing = dot(normalize(tp.xz + 1e-4), normalize(cameraPosition.xz + 1e-4));
  a *= mix(1.0, mix(0.55, 1.0, smoothstep(-0.8, 0.6, facing)), kt);
  a *= mix(1.0, mix(0.55, 1.0, smoothstep(0.0, 0.3, yN)), kt);
  a = a / uDens + sparkle * kt * 0.5; // fewer particles, same overall brightness
  a *= 1.0 - 0.0*yN;
  wsize = 0.028 + 0.035*aRnd.z*aRnd.z + sparkle*0.03;
`, { uDens: DENS }, 'attribute vec3 aTree; attribute vec3 aDisc; attribute vec4 aRnd;');
const treePts = pointsFrom({ position: [aTree.slice(), 3], aTree: [aTree, 3], aDisc: [aDisc, 3], aRnd: [aRnd, 4] }, treeMat);

// ---------- screen-facing ribbon (orb trail, tree spiral, halo ring) ----------
function makeRibbon(points, opts) {
  const n = points.length;
  const pos = new Float32Array(n * 2 * 3), nxt = new Float32Array(n * 2 * 3), side = new Float32Array(n * 2), sArr = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const p = points[i];
    const q = i < n - 1 ? points[i + 1] : p.clone().multiplyScalar(2).sub(points[i - 1]);
    for (let k = 0; k < 2; k++) {
      const j = i * 2 + k;
      pos.set([p.x, p.y, p.z], j * 3); nxt.set([q.x, q.y, q.z], j * 3);
      side[j] = k === 0 ? -1 : 1; sArr[j] = i / (n - 1);
    }
  }
  const idx = [];
  for (let i = 0; i < n - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aNext', new THREE.BufferAttribute(nxt, 3));
  geo.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
  geo.setAttribute('aS', new THREE.BufferAttribute(sArr, 1));
  geo.setIndex(idx);
  const mat = additive(new THREE.ShaderMaterial({
    uniforms: {
      uRes: { value: RES }, uScale: SCALE, uRot: { value: 0 }, uHead: { value: 1 }, uTail: { value: 0 },
      uWidth: { value: opts.width }, uAlpha: { value: 1 }, uFacingAmt: { value: opts.facing ?? 0 },
      uColor: { value: new THREE.Color(...(opts.color || [1, 1, 1])) }, uHeadGlow: { value: opts.headGlow ?? 0 },
      uFadeLen: { value: opts.fadeLen ?? 0 }, uCenter: { value: opts.center || new THREE.Vector3() },
    },
    vertexShader: /* glsl */`
      ${GLSL_COMMON}
      uniform vec2 uRes; uniform float uScale, uRot, uWidth, uFacingAmt; uniform vec3 uCenter;
      attribute vec3 aNext; attribute float aSide; attribute float aS;
      varying float vV, vS, vFacing;
      void main(){
        vec3 p = rotY(position - uCenter, uRot) + uCenter, n = rotY(aNext - uCenter, uRot) + uCenter;
        vec4 cp = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        vec4 cn = projectionMatrix * modelViewMatrix * vec4(n, 1.0);
        vec2 sp = cp.xy/cp.w * uRes * 0.5, sn = cn.xy/cn.w * uRes * 0.5;
        vec2 d = sn - sp; d = length(d) > 1e-4 ? normalize(d) : vec2(1.0, 0.0);
        vec2 nrm = vec2(-d.y, d.x);
        float wpx = max(uWidth * uScale / max(cp.w, 0.05), 2.2);
        cp.xy += nrm * aSide * wpx / (uRes * 0.5) * cp.w;
        gl_Position = cp;
        vV = aSide; vS = aS;
        vec3 rel = p - uCenter;
        vFacing = dot(normalize(rel.xz + 1e-4), normalize(cameraPosition.xz - uCenter.xz + 1e-4));
      }`,
    fragmentShader: /* glsl */`
      uniform float uHead, uTail, uAlpha, uFacingAmt, uHeadGlow, uFadeLen; uniform vec3 uColor;
      varying float vV, vS, vFacing;
      void main(){
        if (vS > uHead || vS < uTail) discard;
        float core = exp(-vV*vV*28.0);
        float glow = exp(-vV*vV*5.0) * 0.28;
        float a = (core + glow) * uAlpha;
        a *= mix(1.0, mix(0.28, 1.0, smoothstep(-0.7, 0.5, vFacing)), uFacingAmt);
        if (uFadeLen > 0.0) a *= smoothstep(uHead - uFadeLen, uHead, vS) * 0.85 + 0.15;
        a *= 1.0 + uHeadGlow * exp(-(uHead - vS) * 60.0) * 2.0;
        gl_FragColor = vec4(uColor, a);
      }`,
  }));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  if (opts.order != null) mesh.renderOrder = opts.order;
  scene.add(mesh);
  return mesh;
}

// orb trail
const helixPts = []; for (let i = 0; i <= 900; i++) helixPts.push(helix(i / 900));
const trail = makeRibbon(helixPts, { width: 0.05, headGlow: 0.6 });

// trail sparkles (little clusters left behind by the orb)
const N_SPK = 3600;
const spS = new Float32Array(N_SPK), spOff = new Float32Array(N_SPK * 3), spR = new Float32Array(N_SPK * 2);
for (let i = 0; i < N_SPK; i += 6) {
  const s = rand(); const cd = new THREE.Vector3(gauss(), gauss(), gauss()).normalize().multiplyScalar(0.12 + 0.35 * rand());
  for (let k = 0; k < 6 && i + k < N_SPK; k++) {
    spS[i + k] = s;
    spOff.set([cd.x + gauss() * 0.07, cd.y + gauss() * 0.07, cd.z + gauss() * 0.07], (i + k) * 3);
    spR.set([rand(), rand()], (i + k) * 2);
  }
}
const sparkMat = pointMaterial(/* glsl */`
  float age = uHead - aS;
  p = helix(aS) + aOff * (1.0 + age*2.5) + vec3(0.0, -age*0.4, 0.0);
  float tw = 0.5 + 0.5*sin(uTime*(5.0 + aR.x*8.0) + aR.y*50.0);
  a = step(0.0, age) * smoothstep(0.0, 0.01, age) * (0.4 + 0.6*tw) * exp(-age*0.8) * uFade;
  c = vec3(0.95, 0.97, 1.0);
  wsize = 0.05 + 0.04*aR.x;
`, { uHead: { value: 0 }, uFade: { value: 1 } }, 'attribute float aS; attribute vec3 aOff; attribute vec2 aR;');
pointsFrom({ position: [new Float32Array(N_SPK * 3), 3], aS: [spS, 1], aOff: [spOff, 3], aR: [spR, 2] }, sparkMat);

// ring of light thrown off at the top when the trail bursts
const N_RING = 5000;
const rgA = new Float32Array(N_RING * 4);
for (let i = 0; i < N_RING; i++) rgA.set([rand() * Math.PI * 2, gauss() * 0.06, rand(), rand()], i * 4);
const ringMat = pointMaterial(/* glsl */`
  float k = sat((uTime - uT0) / 0.6); k = 1.0 - pow(1.0 - k, 3.0);
  float tt = max(uTime - uT0, 0.0);
  float rr = (k * uR + tt*0.8) * (1.0 + aA.y);
  p = uC + vec3(rr*cos(aA.x), -tt*0.35 + aA.y*2.0, rr*sin(aA.x));
  a = step(uT0, uTime) * (1.0 - smoothstep(uT0 + 0.5, uT0 + uLife, uTime)) * (0.35 + 0.65*aA.z);
  a *= 0.6 + 0.4*sin(uTime*9.0 + aA.w*60.0);
  c = mix(vec3(1.0), uTint, aA.w);
  wsize = 0.05 + 0.05*aA.z;
`, { uT0: { value: T.burst }, uR: { value: 9.0 }, uLife: { value: 1.4 }, uC: { value: new THREE.Vector3(0, 7.5, 0) }, uTint: { value: new THREE.Vector3(0.8, 0.88, 1.0) } }, 'attribute vec4 aA;');
pointsFrom({ position: [new Float32Array(N_RING * 3), 3], aA: [rgA, 4] }, ringMat);
// second ring when the star ignites
const ring2Mat = ringMat.clone();
ring2Mat.uniforms.uDpr = DPR; ring2Mat.uniforms.uScale = SCALE; // clone() copies shared uniforms
ring2Mat.uniforms.uT0.value = T.ring; ring2Mat.uniforms.uR.value = 13.0; ring2Mat.uniforms.uLife.value = 1.6;
ring2Mat.uniforms.uC.value = new THREE.Vector3(0, STAR_Y, 0); ring2Mat.uniforms.uTint.value = new THREE.Vector3(1.0, 0.82, 0.55);
pointsFrom({ position: [new Float32Array(N_RING * 3), 3], aA: [rgA, 4] }, ring2Mat);

// ---------- tree spiral ribbon ----------
const RIB_TURNS = 5.0;
const ribPts = [];
for (let i = 0; i <= 1600; i++) {
  const s = i / 1600;
  const y = -0.35 + s * (HT - 0.1);
  const th = s * RIB_TURNS * Math.PI * 2 + 0.6;
  const r = RT * (1 - clamp(y, 0, HT) / HT) * 1.28 + 0.25 + 0.5 * (1 - s);
  ribPts.push(new THREE.Vector3(r * Math.sin(th), y + 0.12 * Math.sin(th), r * Math.cos(th)));
}
const ribbon = makeRibbon(ribPts, { width: 0.042, facing: 1, headGlow: 1.0 });

// ---------- gold fairy lights + glitter ----------
const lightPos = [], lightRnd = [];
for (let g = 0; g < 7; g++) {
  const y0 = 0.75 + g * 1.33, turns = 1.15;
  for (let i = 0; i < 190; i++) {
    const u = i / 190;
    const a = u * turns * Math.PI * 2 + g * 0.9;
    const y = y0 + u * 0.95 - 0.2 * Math.pow(Math.sin(u * Math.PI * 9), 2);
    const r = RT * (1 - y / HT) + 0.06;
    lightPos.push(Math.cos(a) * r, y, Math.sin(a) * r); lightRnd.push(rand(), rand(), 1);
  }
}
for (let i = 0; i < 5500; i++) { // glitter, denser near the top
  const y = HT * (1 - Math.pow(rand(), 1.6)) * 0.99;
  const a = rand() * Math.PI * 2;
  const r = RT * (1 - y / HT) * (0.75 + 0.3 * rand());
  lightPos.push(Math.cos(a) * r, y, Math.sin(a) * r); lightRnd.push(rand(), rand(), 0);
}
const N_LIGHT = lightPos.length / 3;
const lightMat = pointMaterial(/* glsl */`
  p = rotY(aP, uTreeRot);
  float yN = aP.y / HT;
  float rev = smoothstep(yN - 0.02, yN + 0.06, uReveal);
  float tw = 0.55 + 0.45*sin(uTime*(2.0 + aL.x*4.0) + aL.y*70.0);
  float facing = dot(normalize(p.xz + 1e-4), normalize(cameraPosition.xz + 1e-4));
  float fz = mix(0.3, 1.0, smoothstep(-0.7, 0.5, facing));
  if (aL.z > 0.5) { // bulbs on the garlands
    a = rev * fz * (0.55 + 0.45*tw);
    wsize = 0.075;
    c = mix(vec3(1.0, 0.72, 0.36), vec3(1.0, 0.92, 0.75), aL.x*0.5);
  } else {
    float top = smoothstep(0.35, 0.95, yN);
    a = rev * fz * (0.25 + 0.75*tw) * (0.3 + 0.5*top) * 0.7;
    wsize = 0.04 + 0.03*aL.x;
    c = mix(vec3(1.0, 0.78, 0.45), vec3(1.0, 0.95, 0.85), aL.y);
  }
`, { uReveal: { value: 0 } }, 'attribute vec3 aP; attribute vec3 aL;');
pointsFrom({ position: [new Float32Array(N_LIGHT * 3), 3], aP: [new Float32Array(lightPos), 3], aL: [new Float32Array(lightRnd), 3] }, lightMat);

// sparkles that ride along the ribbon
const N_RSP = 2500; const rsp = new Float32Array(N_RSP * 4);
for (let i = 0; i < N_RSP; i++) rsp.set([rand(), gauss() * 0.06, gauss() * 0.06, rand()], i * 4);
const ribSparkMat = pointMaterial(/* glsl */`
  float s = aQ.x;
  float y = -0.35 + s*(HT - 0.1);
  float th = s * ${RIB_TURNS.toFixed(3)} * 6.2831853 + 0.6;
  float r = RT*(1.0 - clamp(y, 0.0, HT)/HT)*1.28 + 0.25 + 0.5*(1.0 - s);
  vec3 q = vec3(r*sin(th), y + 0.12*sin(th), r*cos(th)) + vec3(aQ.y, aQ.z, aQ.y*aQ.z*10.0);
  p = rotY(q, uTreeRot);
  float facing = dot(normalize(p.xz + 1e-4), normalize(cameraPosition.xz + 1e-4));
  float tw = 0.5 + 0.5*sin(uTime*(4.0 + aQ.w*6.0) + aQ.w*80.0);
  a = step(s, uHead) * tw * mix(0.25, 1.0, smoothstep(-0.7, 0.5, facing)) * 0.9;
  c = mix(vec3(1.0, 0.85, 0.6), vec3(1.0), aQ.w);
  wsize = 0.045;
`, { uHead: { value: 0 } }, 'attribute vec4 aQ;');
pointsFrom({ position: [new Float32Array(N_RSP * 3), 3], aQ: [rsp, 4] }, ribSparkMat);

// ---------- baubles (glassy spheres) ----------
const baubles = [];
for (let i = 0; i < 30; i++) {
  const y = 1.0 + 7.6 * Math.pow(rand(), 0.85);
  const a = (i * 2.399) % (Math.PI * 2);
  const r = RT * (1 - y / HT) * 0.97;
  baubles.push(Math.cos(a) * r, y, Math.sin(a) * r);
}
const bRnd = new Float32Array(30 * 2); for (let i = 0; i < 30; i++) bRnd.set([rand(), Math.floor(rand() * 3)], i * 2);
const baubleMat = pointMaterial(/* glsl */`
  p = rotY(aP, uTreeRot);
  float yN = aP.y / HT;
  float facing = dot(normalize(p.xz + 1e-4), normalize(cameraPosition.xz + 1e-4));
  a = smoothstep(yN - 0.02, yN + 0.08, uReveal) * mix(0.25, 1.0, smoothstep(-0.6, 0.4, facing));
  c = aB.y < 0.5 ? vec3(1.0, 0.78, 0.4) : (aB.y < 1.5 ? vec3(0.85, 0.9, 1.0) : vec3(0.6, 0.8, 1.0));
  wsize = 0.34; a *= 0.75;
`, { uReveal: { value: 0 } }, 'attribute vec3 aP; attribute vec2 aB;', /* glsl */`
  varying vec3 vCol; varying float vAlpha;
  void main(){
    vec2 q = (gl_PointCoord - 0.5) * 2.0; q.y = -q.y;
    float d = length(q);
    if (d > 1.0) discard;
    float edge = smoothstep(1.0, 0.86, d);
    float rim = smoothstep(0.55, 0.97, d) * edge;
    float body = 0.05 * edge;
    float lower = smoothstep(0.05, -0.25, q.y) * edge;           // tinted lower half
    float band = exp(-pow((q.y + 0.05)*7.0, 2.0)) * edge * 0.6;    // bright equator
    float spec = exp(-dot(q - vec2(-0.35, 0.45), q - vec2(-0.35, 0.45))*30.0);
    vec3 col = vec3(0.85, 0.92, 1.0) * (body + rim*0.28) + vCol * (lower*0.4 + band*0.55) + vec3(1.0)*spec*0.7;
    gl_FragColor = vec4(col, vAlpha);
  }`);
pointsFrom({ position: [new Float32Array(30 * 3), 3], aP: [new Float32Array(baubles), 3], aB: [bRnd, 2] }, baubleMat);

// ---------- billboard flares (orb, star) ----------
function makeFlare(order = 50) {
  const mat = additive(new THREE.ShaderMaterial({
    uniforms: {
      uRes: { value: RES }, uCenter: { value: new THREE.Vector3() }, uSize: { value: 400 },
      uCore: { value: 20 }, uGlow: { value: 60 }, uGlowAmt: { value: 0.6 }, uStreak: { value: 0.5 }, uStreakLen: { value: 400 },
      uRays: { value: 0 }, uRayLen: { value: 150 }, uRayRot: { value: 0 }, uIntensity: { value: 1 },
      uColor: { value: new THREE.Vector3(1, 0.98, 0.94) }, uStreakColor: { value: new THREE.Vector3(0.55, 0.7, 1.0) },
    },
    vertexShader: /* glsl */`
      uniform vec2 uRes; uniform vec3 uCenter; uniform float uSize;
      varying vec2 vQ;
      void main(){
        vec4 c = projectionMatrix * modelViewMatrix * vec4(uCenter, 1.0);
        c.xy += position.xy * uSize / (uRes*0.5) * c.w;
        gl_Position = c; vQ = position.xy * uSize;
      }`,
    fragmentShader: /* glsl */`
      uniform float uCore, uGlow, uGlowAmt, uStreak, uStreakLen, uRays, uRayLen, uRayRot, uIntensity, uSize;
      uniform vec3 uColor, uStreakColor;
      varying vec2 vQ;
      float ray(vec2 q, float ang, float lp, float ln, float w){
        float c = cos(ang), s = sin(ang);
        vec2 r = vec2(c*q.x + s*q.y, -s*q.x + c*q.y);
        float L = r.x > 0.0 ? lp : ln;
        float al = abs(r.x) / L;
        if (al > 1.0) return 0.0;
        float f = pow(1.0 - al, 1.6);
        return exp(-abs(r.y) / (w * (0.25 + 0.75*f) + 0.35)) * f;
      }
      void main(){
        vec2 q = vQ;
        float r = length(q);
        float core = smoothstep(uCore, uCore*0.5, r) * 1.6 + exp(-r*r/(uCore*uCore*1.4));
        float glow = exp(-r / uGlow) * uGlowAmt;
        float streak = exp(-abs(q.y)/3.5) * exp(-abs(q.x)/uStreakLen) * uStreak;
        float rays = 0.0;
        if (uRays > 0.0) {
          rays += ray(q, 1.5708 + uRayRot*0.15, uRayLen*1.15, uRayLen*0.55, 2.4);
          rays += ray(q, uRayRot*0.15 - 0.10, uRayLen*0.9, uRayLen*0.9, 2.0);
          rays += 0.45*ray(q, 0.785 + uRayRot, uRayLen*0.45, uRayLen*0.45, 1.4);
          rays += 0.45*ray(q, -0.785 + uRayRot, uRayLen*0.45, uRayLen*0.45, 1.4);
          rays *= uRays;
        }
        float fade = smoothstep(uSize, uSize*0.8, max(abs(q.x), abs(q.y)));
        vec3 col = uColor*(core + glow + rays) + uStreakColor*streak;
        gl_FragColor = vec4(col * uIntensity * fade, 1.0);
      }`,
  }));
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  m.frustumCulled = false; m.renderOrder = order; scene.add(m);
  return m;
}
const orb = makeFlare(60);
const star = makeFlare(61);
star.material.uniforms.uCenter.value.set(0, STAR_Y, 0);

// halo ring around the star at ignition
const haloPts = []; for (let i = 0; i <= 240; i++) { const a = i / 240 * Math.PI * 2; haloPts.push(new THREE.Vector3(Math.cos(a) * 2.1, STAR_Y - 0.1, Math.sin(a) * 2.1)); }
const halo = makeRibbon(haloPts, { width: 0.16, center: new THREE.Vector3(0, STAR_Y, 0) });

// base glow on the ground
const baseMat = additive(new THREE.ShaderMaterial({
  uniforms: { uAlpha: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv*2.0-1.0; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `uniform float uAlpha; varying vec2 vUv; void main(){ float r = length(vUv);
    float a = exp(-r*r*3.2)*0.85 + exp(-r*r*14.0)*0.6; gl_FragColor = vec4(vec3(0.8,0.88,1.0), a*uAlpha); }`,
}));
const baseGlow = new THREE.Mesh(new THREE.PlaneGeometry(13, 13), baseMat);
baseGlow.rotation.x = -Math.PI / 2; baseGlow.position.y = 0.25; baseGlow.frustumCulled = false; baseGlow.renderOrder = 1;
scene.add(baseGlow);
const baseGlow2 = new THREE.Mesh(new THREE.PlaneGeometry(9, 4.5), baseMat.clone());
baseGlow2.position.set(0, 0.9, 1.0); baseGlow2.frustumCulled = false; baseGlow2.renderOrder = 2; scene.add(baseGlow2);

// ---------- fireworks ----------
// [time, screen x, screen y (from top), color]
const FW_COLORS = {
  gold: [1.0, 0.74, 0.38], ice: [0.62, 0.86, 1.0], white: [0.95, 0.96, 1.0], teal: [0.35, 1.0, 0.85],
  violet: [0.72, 0.55, 1.0], blue: [0.45, 0.6, 1.0],
};
const FW = [
  [8.45, 0.84, 0.36, 'gold'], [8.95, 0.27, 0.27, 'ice'], [9.7, 0.79, 0.24, 'white'], [10.2, 0.21, 0.29, 'blue'],
  [10.8, 0.25, 0.26, 'gold'], [11.45, 0.73, 0.25, 'teal'], [12.05, 0.21, 0.24, 'gold'], [12.45, 0.68, 0.33, 'teal'],
  [13.25, 0.21, 0.32, 'gold'], [14.0, 0.76, 0.27, 'violet'], [14.65, 0.23, 0.22, 'white'], [15.3, 0.70, 0.24, 'violet'],
  [15.85, 0.26, 0.26, 'white'], [16.6, 0.77, 0.31, 'gold'], [17.25, 0.22, 0.21, 'blue'], [17.75, 0.75, 0.27, 'gold'],
  [18.35, 0.27, 0.26, 'ice'], [18.85, 0.81, 0.25, 'white'], [19.4, 0.24, 0.30, 'gold'],
];
const SPARKS = 700;
const FINAL_CAM = { pos: new THREE.Vector3(0, 5.0, 21.0), tgt: new THREE.Vector3(0, 5.8, 0) };
function screenToWorld(sx, sy, zPlane) {
  const cam = camera.clone(); cam.zoom = 1;
  cam.position.copy(FINAL_CAM.pos); cam.lookAt(FINAL_CAM.tgt); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const v = new THREE.Vector3(sx * 2 - 1, 1 - sy * 2, 0.5).unproject(cam);
  const dir = v.sub(cam.position).normalize();
  const k = (zPlane - cam.position.z) / dir.z;
  return cam.position.clone().add(dir.multiplyScalar(k));
}
let placeFireworks;
{
  const n = FW.length * SPARKS;
  const lp = new Float32Array(n * 2 * 3), lb = new Float32Array(n * 2 * 4), ld = new Float32Array(n * 2 * 4), lc = new Float32Array(n * 2 * 3);
  const hp = new Float32Array(n * 3), hb = new Float32Array(n * 4), hd = new Float32Array(n * 4), hc = new Float32Array(n * 3);
  let j = 0;
  const fwZ = [];
  FW.forEach(([t0, sx, sy, cname], bi) => {
    const z = -7 - 3 * rand();
    fwZ.push(z);
    const c = screenToWorld(sx, sy, z);
    const col = FW_COLORS[cname];
    for (let i = 0; i < SPARKS; i++, j++) {
      const d = new THREE.Vector3(gauss(), gauss(), gauss()).normalize();
      const spd = 0.55 + 0.45 * Math.pow(rand(), 0.5);
      const life = 1.6 + rand() * 0.6;
      const mix = rand();
      const cc = [col[0] * (0.8 + 0.2 * mix) + 0.15 * mix, col[1] * (0.8 + 0.2 * mix) + 0.15 * mix, col[2] * (0.8 + 0.2 * mix) + 0.15 * mix];
      for (let e = 0; e < 2; e++) {
        const k = j * 2 + e;
        lp.set([c.x, c.y, c.z], k * 3); lb.set([t0, life, e, rand()], k * 4); ld.set([d.x, d.y, d.z, spd], k * 4); lc.set(cc, k * 3);
      }
      hp.set([c.x, c.y, c.z], j * 3); hb.set([t0, life, 0, rand()], j * 4); hd.set([d.x, d.y, d.z, spd], j * 4); hc.set(cc, j * 3);
    }
  });
  const fwMotion = /* glsl */`
    float tau = uTime - aB.x;
    float alive = step(0.0, tau) * step(tau, aB.y);
    float R = 2.3 * aD.w;
    float tt = max(tau - aB.z*0.32, 0.0);
    vec3 off = aD.xyz * R * (1.0 - exp(-tt*4.2)) + vec3(0.0, -0.22*tt*tt, 0.0);
    p = position + off;
    float life = sat(tau / aB.y);
    a = alive * pow(1.0 - life, 1.4) * (0.6 + 0.4*sin(uTime*25.0 + aB.w*60.0));
    a *= 0.35 + 0.65*smoothstep(0.0, 0.35, tau);
    c = aC;
  `;
  const lineMat = additive(new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uDpr: DPR },
    vertexShader: /* glsl */`${GLSL_COMMON}
      uniform float uTime, uDpr; attribute vec4 aB; attribute vec4 aD; attribute vec3 aC; varying vec3 vCol; varying float vAlpha;
      void main(){ vec3 p; vec3 c; float a; ${fwMotion}
        a *= aB.z > 0.5 ? 0.0 : 0.75 * uDpr; // lines are always 1 physical px wide
        vCol = c; vAlpha = a; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        if (alive < 0.5) gl_Position = vec4(2.0,2.0,2.0,1.0); }`,
    fragmentShader: `varying vec3 vCol; varying float vAlpha; void main(){ gl_FragColor = vec4(vCol, vAlpha); }`,
  }));
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.BufferAttribute(lp, 3)); lg.setAttribute('aB', new THREE.BufferAttribute(lb, 4));
  lg.setAttribute('aD', new THREE.BufferAttribute(ld, 4)); lg.setAttribute('aC', new THREE.BufferAttribute(lc, 3));
  const lines = new THREE.LineSegments(lg, lineMat); lines.frustumCulled = false; lines.renderOrder = 10; scene.add(lines);
  var fwLineMat = lineMat;
  placeFireworks = (tall) => {
    FW.forEach(([, sx, sy], bi) => {
      // on tall screens move them into the open sky above the tree
      const c = screenToWorld(sx, sy + (0.09 + (sy - 0.2) * 0.9 - sy) * tall, fwZ[bi]);
      for (let i = bi * SPARKS; i < (bi + 1) * SPARKS; i++) {
        hp.set([c.x, c.y, c.z], i * 3); lp.set([c.x, c.y, c.z, c.x, c.y, c.z], i * 6);
      }
    });
    lg.attributes.position.needsUpdate = true; fwHeads.geometry.attributes.position.needsUpdate = true;
  };
  var fwHeadMat = pointMaterial(fwMotion + `a *= 0.45; wsize = 0.04;`, {}, 'attribute vec4 aB; attribute vec4 aD; attribute vec3 aC;');
  var fwHeads = pointsFrom({ position: [hp, 3], aB: [hb, 4], aD: [hd, 4], aC: [hc, 3] }, fwHeadMat);
}

// ---------- snow ----------
const N_SNOW = 2600; const sn = new Float32Array(N_SNOW * 4), snR = new Float32Array(N_SNOW * 2);
for (let i = 0; i < N_SNOW; i++) {
  sn.set([(rand() - 0.5) * 60, rand() * 26, -22 + rand() * 38, 0.35 + rand() * 0.7], i * 4);
  snR.set([rand(), rand()], i * 2);
}
const snowMat = pointMaterial(/* glsl */`
  float y = mod(aS.y - uTime*aS.w, 26.0) - 2.0;
  p = vec3(aS.x + 0.35*sin(uTime*0.6 + aR.x*30.0), y, aS.z);
  vec4 mv0 = modelViewMatrix * vec4(p, 1.0);
  float dist = -mv0.z;
  wsize = 0.045 + 0.05*aR.y;
  soft = smoothstep(9.0, 4.0, dist);
  a = uAlpha * (0.55 + 0.35*aR.x) * mix(1.0, 0.45, soft);
  c = vec3(0.92, 0.95, 1.0);
`, { uAlpha: { value: 0 } }, 'attribute vec4 aS; attribute vec2 aR;');
pointsFrom({ position: [new Float32Array(N_SNOW * 3), 3], aS: [sn, 4], aR: [snR, 2] }, snowMat);

// ---------- screen-space overlays: shooting star + title ----------
const shootMat = additive(new THREE.ShaderMaterial({
  uniforms: { uDpr: DPR, uRes: { value: RES }, uA: { value: new THREE.Vector2() }, uB: { value: new THREE.Vector2() }, uAlpha: { value: 0 } },
  vertexShader: `void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform vec2 uRes, uA, uB; uniform float uAlpha, uDpr;
    void main(){
      vec2 p = gl_FragCoord.xy / uDpr;
      vec2 ab = uB - uA; float L = length(ab);
      float h = clamp(dot(p - uA, ab) / (L*L), 0.0, 1.0);
      float d = length(p - (uA + ab*h));
      float tail = pow(h, 2.2);
      float line = exp(-d*d/(2.0*mix(0.6, 2.2, tail)*mix(0.6, 2.2, tail))) * tail;
      float hd = length(p - uB);
      float head = exp(-hd*hd/60.0)*2.0 + exp(-hd/30.0)*0.5;
      float streak = exp(-abs(p.y - uB.y)/2.5) * exp(-abs(p.x - uB.x)/160.0) * 0.6;
      vec3 col = vec3(0.85, 0.9, 1.0)*(line*0.9 + streak) + vec3(1.0)*head;
      gl_FragColor = vec4(col, uAlpha);
    }`,
}));
const shoot = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shootMat);
shoot.frustumCulled = false; shoot.renderOrder = 80; scene.add(shoot);

let textMesh = null, placeText = null;
async function buildText() {
  await document.fonts.load('200px GV');
  const fontPx = 240;
  const cv = document.createElement('canvas');
  const ctx = cv.getContext('2d');
  ctx.font = `${fontPx}px GV`;
  const label = 'Merry Christmas';
  const m = ctx.measureText(label);
  const pad = 60;
  cv.width = Math.ceil(m.width + pad * 2); cv.height = Math.ceil(fontPx * 1.45 + pad);
  ctx.font = `${fontPx}px GV`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 7; ctx.lineJoin = 'round';
  const by = pad / 2 + fontPx * 1.05;
  ctx.save(); ctx.shadowColor = 'rgba(200,225,255,0.9)'; ctx.shadowBlur = 26;
  ctx.globalAlpha = 0.55; ctx.fillText(label, pad, by); ctx.fillText(label, pad, by); ctx.restore();
  ctx.strokeText(label, pad, by); ctx.fillText(label, pad, by);
  // soft dark shadow drawn into a second canvas, rendered under the text
  const sh = document.createElement('canvas'); sh.width = cv.width; sh.height = cv.height;
  const sctx = sh.getContext('2d'); sctx.filter = 'blur(10px)'; sctx.drawImage(cv, 0, 0); sctx.drawImage(cv, 0, 0);
  const shTex = new THREE.CanvasTexture(sh); shTex.colorSpace = THREE.NoColorSpace;
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.NoColorSpace; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.generateMipmaps = true; tex.anisotropy = 4;
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false,
    uniforms: { uTex: { value: tex }, uReveal: { value: 0 }, uAlpha: { value: 1 }, uPadL: { value: pad / cv.width }, uPadR: { value: 1 - pad / cv.width }, uTime: { value: 0 } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uTex; uniform float uReveal, uAlpha, uPadL, uPadR, uTime; varying vec2 vUv;
      void main(){
        float a = texture2D(uTex, vUv).a;
        float x = (vUv.x - uPadL) / (uPadR - uPadL) + (vUv.y - 0.5)*0.06;
        float edge = 0.035;
        float m = smoothstep(uReveal, uReveal - edge, x);
        float pen = exp(-pow((x - uReveal + edge*0.5)/0.02, 2.0)) * step(uReveal, 0.999);
        float shimmer = 0.92 + 0.08*sin(uTime*2.0 + vUv.x*12.0);
        vec3 col = vec3(1.0, 0.99, 0.97) * (0.97 + pen*0.6) * shimmer;
        gl_FragColor = vec4(col, a * m * uAlpha);
      }`,
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  // glyphs are glyphW px wide, sitting on a baseline below the screen centre
  placeText = (glyphW, below) => {
    const k = glyphW / m.width, hw = cv.width * k / W;
    const top = -(below - by * k) / (H / 2), bottom = top - cv.height * k / (H / 2);
    geo.attributes.position.array.set([-hw, bottom, 0, hw, bottom, 0, hw, top, 0, -hw, top, 0]);
    geo.attributes.position.needsUpdate = true;
  };
  textMesh = new THREE.Mesh(geo, mat);
  textMesh.frustumCulled = false; textMesh.renderOrder = 100;
  const shMat = mat.clone(); shMat.uniforms.uTex.value = shTex;
  shMat.fragmentShader = shMat.fragmentShader.replace('vec3 col = vec3(1.0, 0.99, 0.97) * (0.97 + pen*0.6) * shimmer;', 'vec3 col = vec3(0.0, 0.02, 0.06); a *= 0.45;');
  const shadow = new THREE.Mesh(geo, shMat); shadow.frustumCulled = false; shadow.renderOrder = 99;
  overlayScene.add(shadow); textMesh.userData.shadow = shadow;
  overlayScene.add(textMesh);
}

// ---------- camera path ----------
const CAM_KEYS = [
  { t: 0.0, pos: [0.0, 1.45, 13.4], tgt: [0.0, 0.25, 6.75] },
  { t: 0.85, pos: [0.2, 1.5, 13.8], tgt: [0.0, 0.35, 6.4] },
  { t: 1.8, pos: [0.0, 3.0, 17.5], tgt: [0.0, 3.8, 0.0] },
  { t: 2.5, pos: [0.0, 4.6, 20.5], tgt: [0.0, 5.6, 0.0] },
  { t: 3.2, pos: [0.0, 8.6, 27.0], tgt: [0.0, 4.3, 0.0] },
  { t: 4.4, pos: [0.0, 8.0, 25.5], tgt: [0.0, 3.8, 0.0] },
  { t: 6.2, pos: FINAL_CAM.pos.toArray(), tgt: FINAL_CAM.tgt.toArray() },
  { t: 20.0, pos: [0.0, 5.0, 20.4], tgt: [0.0, 5.8, 0.0] },
];
function hermite(keys, field, t) {
  const n = keys.length;
  if (t <= keys[0].t) return new THREE.Vector3(...keys[0][field]);
  if (t >= keys[n - 1].t) return new THREE.Vector3(...keys[n - 1][field]);
  let i = 0; while (t > keys[i + 1].t) i++;
  const k0 = keys[i], k1 = keys[i + 1];
  const P = (k) => new THREE.Vector3(...k[field]);
  const tan = (j) => {
    if (j === 0 || j === n - 1) return new THREE.Vector3();
    const a = keys[j - 1], b = keys[j + 1];
    return P(b).sub(P(a)).divideScalar(b.t - a.t);
  };
  const dt = k1.t - k0.t, u = (t - k0.t) / dt;
  const h00 = 2 * u ** 3 - 3 * u ** 2 + 1, h10 = u ** 3 - 2 * u ** 2 + u, h01 = -2 * u ** 3 + 3 * u ** 2, h11 = u ** 3 - u ** 2;
  return P(k0).multiplyScalar(h00).add(tan(i).multiplyScalar(h10 * dt)).add(P(k1).multiplyScalar(h01)).add(tan(i + 1).multiplyScalar(h11 * dt));
}

// ---------- post ----------
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType }));
composer.setPixelRatio(1); composer.setSize(W, H);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(W, H), 0.8, 0.5, 0.42);
composer.addPass(bloom);
const overlayPass = new RenderPass(overlayScene, camera); overlayPass.clear = false;
composer.addPass(overlayPass);
const grade = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uFade: { value: 1 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse; uniform float uFade; varying vec2 vUv;
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      vec2 q = vUv - 0.5; q.x *= 1.2;
      c *= 1.0 - 0.32*smoothstep(0.25, 0.85, length(q));
      c = c / (1.0 + max(c - 0.85, 0.0) * 0.6);  // soft highlight roll-off
      gl_FragColor = vec4(clamp(c, 0.0, 1.0) * uFade, 1.0);
    }`,
});
composer.addPass(grade);

// ---------- per-frame update ----------
const tmpV = new THREE.Vector3();
function update(t) {
  // camera
  camera.position.copy(hermite(CAM_KEYS, 'pos', t));
  camera.lookAt(hermite(CAM_KEYS, 'tgt', t));
  // narrow screens: start zoomed out so the spiral and the disc fit, then settle on the tree
  camera.zoom = 1 - 0.34 * narrow * smooth(0.9, 1.8, t) * (1 - smooth(4.4, 6.2, t));
  SCALE.value = PX_SCALE * camera.zoom;
  camera.updateMatrixWorld(); camera.updateProjectionMatrix();

  // horizon position on screen (where a far, eye-level point lands)
  tmpV.set(camera.position.x, camera.position.y, camera.position.z - 1e4).project(camera);
  const horizon = clamp(tmpV.y * 0.5 + 0.5 - 0.035 * 1080 / H, 0.05, 0.95);
  const camDist = camera.position.length();
  const U = bgMat.uniforms;
  U.uTime.value = t; U.uHorizon.value = horizon; U.uTreeScale.value = clamp(0.85 + 3.0 / camDist, 0.9, 1.15) * 1080 / H;
  U.uAurora.value = 0.35 * smooth(T.aurora0, T.aurora0 + 2.0, t) + 0.65 * smooth(T.aurora1 - 1.5, T.aurora1 + 0.5, t);
  U.uWater.value = smooth(T.aurora1 - 1.0, T.aurora1 + 1.5, t);
  const baseA = smooth(T.tree0 + 0.4, T.tree0 + 2.0, t);
  U.uBaseGlow.value = baseA;
  tmpV.set(0, 0, 0).project(camera); U.uBaseGlowPos.value.set(tmpV.x * 0.5 + 0.5, tmpV.y * 0.5 + 0.5);

  const tr = treeRot(t);
  // tree particles
  treeMat.uniforms.uTime.value = t; treeMat.uniforms.uTreeRot.value = tr;

  // orb + trail
  const s = orbS(t);
  const op = helix(s);
  op.y += 0.06 * Math.sin(t * 3.0) * (1 - smooth(0.8, 1.2, t));
  const ou = orb.material.uniforms;
  ou.uCenter.value.copy(op);
  const burstFlash = Math.exp(-Math.pow((t - T.burst - 0.05) / 0.12, 2));
  const orbAlive = 1 - smooth(T.burst + 0.05, T.burst + 0.4, t);
  orb.visible = orbAlive > 0.001;
  ou.uIntensity.value = orbAlive * (1 + burstFlash * 1.5) * (0.9 + 0.1 * Math.sin(t * 7));
  ou.uSize.value = 520; ou.uCore.value = 24 + 8 * burstFlash; ou.uGlow.value = 70; ou.uGlowAmt.value = 0.42;
  ou.uStreak.value = 0.55 + burstFlash; ou.uStreakLen.value = 260; ou.uRays.value = 0;
  // scale the orb with distance a bit
  const od = camera.position.distanceTo(op);
  const sc = clamp(12 / od, 0.45, 1.25);
  ou.uCore.value *= sc; ou.uGlow.value *= sc; ou.uSize.value = 520 * Math.max(sc, 0.7);

  const trU = trail.material.uniforms;
  trU.uHead.value = s; trU.uTail.value = 0;
  trU.uAlpha.value = (t > T.orbMove0 ? 1 : 0) * (1 - smooth(T.burst, T.burst + 0.45, t)) * 0.95;
  trail.visible = trU.uAlpha.value > 0.001;
  sparkMat.uniforms.uTime.value = t; sparkMat.uniforms.uHead.value = s;
  sparkMat.uniforms.uFade.value = (1 - smooth(T.burst, T.burst + 0.6, t)) * smooth(T.orbMove0, T.orbMove0 + 0.1, t);

  // rings
  ringMat.uniforms.uTime.value = t; ring2Mat.uniforms.uTime.value = t;

  // ribbon
  const ribHead = easeInOut((t - T.ribbon0) / (T.ribbon1 - T.ribbon0));
  const rU = ribbon.material.uniforms;
  rU.uRot.value = tr; rU.uHead.value = ribHead; rU.uAlpha.value = ribHead > 0 ? 0.62 : 0;
  rU.uHeadGlow.value = 1 - smooth(T.ribbon1 - 0.2, T.ribbon1 + 0.3, t);
  ribbon.visible = ribHead > 0;
  ribSparkMat.uniforms.uTime.value = t; ribSparkMat.uniforms.uTreeRot.value = tr; ribSparkMat.uniforms.uHead.value = ribHead;

  // lights / baubles
  const rev = easeInOut((t - T.lights0) / (T.lights1 - T.lights0)) * 1.1;
  lightMat.uniforms.uTime.value = t; lightMat.uniforms.uTreeRot.value = tr; lightMat.uniforms.uReveal.value = rev;
  baubleMat.uniforms.uTime.value = t; baubleMat.uniforms.uTreeRot.value = tr;
  baubleMat.uniforms.uReveal.value = easeInOut((t - (T.lights0 + 0.3)) / (T.lights1 - T.lights0)) * 1.1;

  // base glow
  baseMat.uniforms.uAlpha.value = baseA * 0.09;
  baseGlow2.material.uniforms.uAlpha.value = baseA * 0.04;
  baseGlow2.lookAt(camera.position.x, 0.9, camera.position.z);

  // star
  const su = star.material.uniforms;
  const topGlow = smooth(T.lights1 - 0.8, T.lights1 + 0.2, t);
  const flash = Math.exp(-Math.pow((t - T.flash - 0.15) / 0.22, 2));
  const ign = smooth(T.flash, T.flash + 0.2, t);
  star.visible = t > T.tree0;
  su.uIntensity.value = 0.28 * topGlow + 0.34 * ign + 0.2 * flash;
  su.uSize.value = 520; su.uCore.value = 8 + 4 * flash; su.uGlow.value = 14 + 6 * flash; su.uGlowAmt.value = 0.5;
  su.uStreak.value = 0.2 + 0.6 * flash; su.uStreakLen.value = 160 + 200 * flash;
  su.uRays.value = 0.25 * topGlow + 0.75 * ign + 0.6 * flash; su.uRayLen.value = 140 + 150 * flash;
  su.uRayRot.value = 0.08 * Math.sin(t * 0.7);
  const hU = halo.material.uniforms;
  const hk = clamp((t - T.flash) / 0.9);
  hU.uAlpha.value = (t > T.flash ? 1 : 0) * Math.sin(Math.PI * hk) * 1.1;
  halo.scale.setScalar(1);
  halo.visible = hU.uAlpha.value > 0.001;
  hU.uRot.value = t; hU.uWidth.value = 0.14;
  halo.position.set(0, 0, 0);
  // halo grows slightly: scale around the star
  const hs = 0.75 + 0.5 * easeOut(hk);
  halo.scale.set(hs, 1, hs); halo.position.set(0, 0, 0);

  // fireworks
  fwLineMat.uniforms.uTime.value = t; fwHeadMat.uniforms.uTime.value = t;

  // snow
  snowMat.uniforms.uTime.value = t; snowMat.uniforms.uAlpha.value = smooth(T.snow0, T.snow0 + 1.2, t);

  // shooting star
  const inB = t >= T.shootB0;
  const sk = inB ? (t - T.shootB0) / (T.shootB1 - T.shootB0) : (t - T.shoot0) / (T.shoot1 - T.shoot0);
  shoot.visible = sk > 0 && sk < 1;
  if (shoot.visible) {
    const e = easeOut(sk * 1.1);
    const hx = -0.05 + 0.58 * e, hy = 0.27 - 0.02 * e - 0.05 * tall;
    const tl = 0.32;
    shootMat.uniforms.uB.value.set(hx * W, (1 - hy) * H);
    shootMat.uniforms.uA.value.set((hx - tl) * W, (1 - hy - 0.006) * H);
    shootMat.uniforms.uAlpha.value = Math.sin(Math.PI * clamp(sk)) ** 0.6;
  }

  // title
  if (textMesh) {
    const tu = textMesh.material.uniforms;
    tu.uReveal.value = 1.06 * clamp((t - T.text0) / (T.text1 - T.text0)) ** 0.9;
    tu.uTime.value = t;
    textMesh.visible = t > T.text0;
    const sh = textMesh.userData.shadow; sh.visible = textMesh.visible;
    sh.material.uniforms.uReveal.value = tu.uReveal.value; sh.material.uniforms.uTime.value = t;
  }

  grade.uniforms.uFade.value = smooth(0.0, 0.25, t + 0.25);
}
// halo ring scaling must be around the star; geometry is centred at x=z=0 so scaling x/z is fine.

// Fit the scene to a screen of the given aspect ratio. Wide screens keep the reference height;
// narrow ones keep at least 960 px of width and gain height, so the tree always fills the frame.
let narrow = 0, tall = 0;
window.layout = function (aspect) {
  W = Math.max(960, Math.round(1080 * aspect)); H = Math.max(1080, Math.round(960 / aspect));
  narrow = clamp((1500 - W) / 540); tall = clamp((H - 1080) / 800);
  RES.set(W, H);
  camera.aspect = W / H;
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(H / 2 / PX_SCALE));
  camera.updateProjectionMatrix();
  renderer.setSize(W, H); composer.setSize(W, H);
  placeFireworks(tall);
  const below = clamp(H / 2 - 80, 460, 680);
  placeText(520 + 200 * (below - 460) / 220, below);
};
window.setQuality = function (q, density = 1) {
  DPR.value = q; DENS.value = density;
  treePts.geometry.setDrawRange(0, Math.floor(N_TREE * density));
  renderer.setPixelRatio(q);
  composer.setPixelRatio(q);
};
window.renderAt = function (t) {
  update(t);
  composer.render();
  return true;
};
window.ready = (async () => {
  await buildText();
  window.layout(EXPORTING ? 16 / 9 : innerWidth / innerHeight);
  renderer.compile(scene, camera);
  window.renderAt(0);
  return true;
})();
window.T = T;
