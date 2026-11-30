// Offline vyhodnotenie tlmenia trasu (src/utils/tremorFilter.ts) na záznamoch rukavice (tools/recordings/pose_*).
//
//   tools/tremor_eval.sh tools/recordings/pose_20261102_110016 ...           (porovnanie pôvodného vyhladenia a filtra)
//   tools/tremor_eval.sh --grid tools/recordings/pose_*                       (prehľadanie parametrov filtra)
//   tools/tremor_eval.sh --tremor-px 8 tools/recordings/pose_*                (pridaný umelý tras 5 + 9 Hz s amplitúdou 8 px: ruka, ktorá sa trasie viac)
//
// Kurzor sa počíta rovnakým kontrolérom ako v Pentomine (createCursorController, nula pri každom kroku *_rest), v px na 1080p
// (1 jednotka polohy = 540 px). Metriky:
//   rest jitter  – chvenie kurzora, keď ruka stojí: RMS rozdielu od centrovaného kĺzavého priemeru ~0,1 s (= zložky nad ~5 Hz, tras), kroky *_rest
//   move jitter  – to isté počas zámerných pohybov (kroky vpravo/vľavo/hore/dole/kruh): tras, ktorý je vidieť pri ťahaní
//   lag          – oneskorenie kurzora za rukou pri pohybe (ms): posun, pri ktorom sa rýchlosť kurzora najlepšie zhoduje s rýchlosťou ruky
//   trail        – priemerná vzdialenosť kurzora od polohy ruky bez vyhladenia počas pohybu (px)
import './replayEnv';
import fs from 'fs';
import path from 'path';
import { createCursorController, HAND_X_GAIN, CURSOR_SMOOTH } from '../src/utils/gloveCursor';
import { applyAxisCorr } from '../src/utils/axisCalibration';
import { computeFingerCal, saveFingerCal, detectFingers, clearFingerCal } from '../src/utils/fingerCalibration';
import { TremorFilter, CURSOR_TREMOR, type TremorConfig } from '../src/utils/tremorFilter';

type Row = { t: number; step: string; msg: any };
type P = { t: number; x: number; y: number; step: string };
const PX = 540;

const args = process.argv.slice(2);
const grid = args.includes('--grid');
const ti = args.indexOf('--tremor-px');
const tremorPx = ti >= 0 ? Number(args[ti + 1]) : 0;
const recs = args.filter((a, i) => !a.startsWith('--') && !(ti >= 0 && i === ti + 1));

/** Poloha ruky (bez finálneho vyhladenia kurzora) zo záznamu, ako v Pentomine. */
function handTrack(file: string): P[] {
  const p = fs.statSync(file).isDirectory() ? path.join(file, 'samples.jsonl') : file;
  const rows: Row[] = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const hand: 'left' | 'right' = rows[0].msg.hand === 'left' ? 'left' : 'right';
  clearFingerCal();
  const fingersOf = (r: Row) => (r.msg.adc as number[]).slice(1, 6);
  const of = (re: RegExp) => rows.filter((r) => re.test(r.step)).map(fingersOf);
  const rest = of(/^A_rest$/), gr = of(/^A_grip$/), motion = of(/^A_(right|left|up|down|circle)$/);
  if (rest.length > 50 && gr.length > 50) saveFingerCal(hand, computeFingerCal(rest, motion, gr.slice(Math.floor(gr.length * 0.3))));
  const c = createCursorController();
  c.freezePose = false;
  const out: P[] = [];
  let last = 0, prev = '';
  for (const r of rows) {
    const m = r.msg; if (m?.kind !== 'sample') continue;
    const t = (m.sys_mono ?? m.ts ?? r.t) * 1000;
    const dt = last ? Math.min(0.1, Math.max(0.001, (t - last) / 1000)) : 0.008; last = t;
    if (r.step !== prev && (/_rest$/.test(r.step) || !prev)) c.recenter(m.imu);
    prev = r.step;
    applyAxisCorr(c as any, hand);
    const o = c.update({ imu: m.imu, adc: m.adc, ts: t, fingers: detectFingers(m.adc, hand, {}, t) } as any, dt);
    const x = (hand === 'right' ? -o.posNorm.x : o.posNorm.x) * HAND_X_GAIN, y = hand === 'right' ? o.posNorm.y : -o.posNorm.y;
    // umelý tras (ruka, ktorá sa trasie viac než na zázname): 5 Hz a 9 Hz v rôznych smeroch
    const s = t / 1000, a = tremorPx / PX / 2;
    out.push({ t, x: x + a * (Math.sin(2 * Math.PI * 5 * s) + Math.sin(2 * Math.PI * 9 * s + 1)), y: y + a * (Math.sin(2 * Math.PI * 5 * s + 2) + Math.sin(2 * Math.PI * 9 * s)), step: r.step });
  }
  return out;
}

type Smoother = { reset(p: P): void; step(p: P, dt: number): { x: number; y: number } };
const emaSmoother = (k: number): Smoother => {
  let s = { x: 0, y: 0 };
  return { reset: (p) => { s = { x: p.x, y: p.y }; }, step: (p) => { s = { x: s.x + k * (p.x - s.x), y: s.y + k * (p.y - s.y) }; return s; } };
};
const tremorSmoother = (cfg: TremorConfig, after?: number): Smoother => {
  const f = new TremorFilter(cfg);
  let s = { x: 0, y: 0 };
  return {
    reset: (p) => { f.reset(p); s = { x: p.x, y: p.y }; },
    step: (p, dt) => { const q = f.filter(p, dt); if (after === undefined) return q; s = { x: s.x + after * (q.x - s.x), y: s.y + after * (q.y - s.y) }; return s; },
  };
};

const centeredMA = (a: number[], half: number) => a.map((_, i) => {
  let s = 0, n = 0;
  for (let j = Math.max(0, i - half); j <= Math.min(a.length - 1, i + half); j++) { s += a[j]; n++; }
  return s / n;
});

function evaluate(track: P[], sm: Smoother) {
  // každý krok samostatne (nula sa pri *_rest mení skokom)
  const bySteps = new Map<string, P[]>();
  for (const p of track) { const l = bySteps.get(p.step) ?? []; l.push(p); bySteps.set(p.step, l); }
  const restJ: number[] = [], moveJ: number[] = [], lags: number[] = [], trail: number[] = [];
  for (const [step, pts] of bySteps) {
    if (pts.length < 200 || step === 'turn') continue;
    sm.reset(pts[0]);
    const f = pts.map((p, i) => sm.step(p, i ? (p.t - pts[i - 1].t) / 1000 : 0.008));
    const fx = f.map((q) => q.x), fy = f.map((q) => q.y);
    const half = 6; // ~0,1 s: rozdiel od priemeru = zložky nad ~5 Hz (tras), zámerný pohyb (pod 2 Hz) v ňom skoro nie je
    const mx = centeredMA(fx, half), my = centeredMA(fy, half);
    const res = fx.map((v, i) => Math.hypot(v - mx[i], fy[i] - my[i]) * PX).slice(half, -half);
    const rms = Math.sqrt(res.reduce((s, v) => s + v * v, 0) / res.length);
    const isMove = /_(right|left|up|down|circle)$/.test(step);
    if (/_rest$/.test(step)) restJ.push(rms);
    if (!isMove) continue;
    moveJ.push(rms);
    // lag: rýchlosť ruky (vyhladená bez posunu) vs. rýchlosť kurzora
    const rx = centeredMA(pts.map((p) => p.x), 6), ry = centeredMA(pts.map((p) => p.y), 6);
    const vr = rx.map((_, i) => (i ? [rx[i] - rx[i - 1], ry[i] - ry[i - 1]] : [0, 0]));
    const vf = fx.map((_, i) => (i ? [fx[i] - fx[i - 1], fy[i] - fy[i - 1]] : [0, 0]));
    let best = 0, bestC = -Infinity;
    for (let k = 0; k <= 40; k++) {
      let c = 0;
      for (let i = k; i < vr.length; i++) c += vr[i - k][0] * vf[i][0] + vr[i - k][1] * vf[i][1];
      if (c > bestC) { bestC = c; best = k; }
    }
    const dtMs = (pts[pts.length - 1].t - pts[0].t) / (pts.length - 1);
    lags.push(best * dtMs);
    trail.push(pts.reduce((s, p, i) => s + Math.hypot(p.x - fx[i], p.y - fy[i]) * PX, 0) / pts.length);
  }
  const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
  return { rest: mean(restJ), move: mean(moveJ), lag: mean(lags), trail: mean(trail) };
}

const tracks = recs.map(handTrack);
const score = (mk: () => Smoother) => {
  const r = tracks.map((t) => evaluate(t, mk()));
  const m = (k: keyof (typeof r)[0]) => r.reduce((s, v) => s + v[k], 0) / r.length;
  return { rest: m('rest'), move: m('move'), lag: m('lag'), trail: m('trail') };
};
const fmt = (s: ReturnType<typeof score>) =>
  `rest jitter ${s.rest.toFixed(2).padStart(5)} px | move jitter ${s.move.toFixed(2).padStart(5)} px | lag ${s.lag.toFixed(0).padStart(3)} ms | trail ${s.trail.toFixed(1).padStart(5)} px`;

const base = score(() => emaSmoother(CURSOR_SMOOTH));
console.log(`pôvodné (EMA ${CURSOR_SMOOTH})          ${fmt(base)}`);
console.log(`bez vyhladenia kurzora           ${fmt(score(() => emaSmoother(1)))}`);
console.log(`tremorFilter ${JSON.stringify(CURSOR_TREMOR)}`);
console.log(`                                 ${fmt(score(() => tremorSmoother(CURSOR_TREMOR)))}`);
if (grid) {
  const rows: { cfg: TremorConfig; s: ReturnType<typeof score> }[] = [];
  for (const minCutoff of [0.5, 0.8, 1.0, 1.5, 2.0]) for (const beta of [3, 6, 10, 15, 25]) for (const dCutoff of [0.7, 1.0, 1.5]) {
    const cfg = { minCutoff, beta, dCutoff, maxCutoff: 12 };
    rows.push({ cfg, s: score(() => tremorSmoother(cfg)) });
  }
  rows.sort((a, b) => a.s.rest - b.s.rest);
  console.log('\nnajtichšie nastavenia s lag <= pôvodný + 20 ms:');
  for (const r of rows.filter((r) => r.s.lag <= base.lag + 20).slice(0, 15)) console.log(`${JSON.stringify(r.cfg).padEnd(58)} ${fmt(r.s)}`);
}
