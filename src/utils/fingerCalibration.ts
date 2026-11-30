// Kalibrácia tenzometrov prstov pre konkrétneho človeka a sedenie (namiesto pevného prahu).
//
// Prečo: na záznamoch (tools/recordings/pose_*) má každý prst inú pokojovú hodnotu (-841 … +900) aj inú silu stisku (≈2 300 … 9 700)
// a samotný pohyb zápästia bez stisku zdvihne niektoré prsty na 2 400 – 3 600, teda nad pevný prah |raw| > 1 536. Pevný prah preto
// pre niekoho nikdy nezopne a pre iného zopne už pri pohybe ruky.
//
// Kalibrácia (v okne "Kalibrácia senzora" pri výbere ruky / Rekalibrovať) zmeria pre každý prst:
//   rest   – medián pri uvoľnenej ruke,       noise – rozptyl pri uvoľnenej ruke,
//   motion – p95 pri pohybe zápästia bez stisku, grip  – hodnota pri plnom stisku.
// Prah zopnutia prsta: rest + onFrac·(grip − rest), kde onFrac = max(35 %, výchylka od pohybu + 10 %), najviac 60 %;
// uvoľnenie pri 60 % tejto výšky (hysteréza, aby prst pri hranici neblikal).
// Počas hry sa pokojová hodnota pomaly dolaďuje (drift senzora), len keď je prst jasne uvoľnený, najviac o ±25 % rozsahu.
// Bez kalibrácie platí pôvodné pravidlo |raw| > TENSOMETER_RAW_THRESHOLD alebo |raw|/128 > TENSOMETER_NORM_THRESHOLD.
//
// Stav prstov sa počíta raz na vzorku vo WebSocketStatus a posiela sa v detail.fingers udalosti 'imu-sample'.

import { normalizeAdc } from './imuNormalize';
import { scopedKey, onUserScopeChange } from './userScope';

export const FINGER_COUNT = 5; // adc[1..5]
export type FingerHandKey = 'left' | 'right' | 'default';
export type FingerCal = {
  rest: number[]; noise: number[]; motion: number[]; grip: number[]; ts: number;
  /** najnižšia hodnota prsta počas DRŽANIA stisku pri pohybe zápästia (krok 4 kalibrácie); staršie kalibrácie ju nemajú */
  hold?: number[];
};
export type FingerState = {
  /** stlačené prsty v poradí kanálov adc[1..5] */
  pressed: boolean[];
  count: number;
  /** 0..1: 0 = pokoj, 1 = kalibrovaný plný stisk (bez kalibrácie hrubý odhad) */
  level: number[];
  /** 0..1: kde leží prah zopnutia na stupnici `level` */
  onLevel: number[];
  calibrated: boolean;
  /** stisk celej ruky s hysterézou (pozri handGrip): začne pri 5 prstoch, drží pri 4, krátko aj pri 3 */
  grip: boolean;
};

const STORAGE_KEY = 'rehapiano.fingerCal.v1';
const ON_FRAC_MIN = 0.35;
// Horná hranica prahu zopnutia. Bola 0,6 (v otočenej polohe je stisk slabší, 46–67 % stisku v zvyčajnej). Ľavá rukavica (záznam
// pose_20261123_094218) má pri pohybe zápästia bez stisku výchylku až 0,7–6,5× sily stisku, takže prah 0,6 zopol prst už od pohybu
// (falošný stisk pri pohyboch 32 %). S hranicou 0,85 je prah nad výchylkou od pohybu tam, kde sa to dá: falošný stisk 32 -> 20 %
// (pravá rukavica v otočenej polohe 35 -> 17 %), zachytenie skutočného stisku ostáva (ľavá 94 -> 93 %, pravá 85 -> 83 %).
// Prst s malou výchylkou od pohybu má prah stále motion + 10 % (najmenej 35 %), takže slabší stisk v otočenej polohe sa zachytí ako predtým.
const ON_FRAC_MAX = 0.85;
const MOTION_MARGIN = 0.1;
const OFF_RATIO = 0.6;
const MIN_RANGE = 250;            // menší rozdiel stisk − pokoj sa považuje za nespoľahlivý prst
const DRIFT_ALPHA = 1 / (125 * 20); // ~20 s časová konštanta pri 125 Hz
const DRIFT_LIMIT = 0.25;
const DRIFT_ZONE = 0.15;          // dolaďuje sa len pod rest + 15 % rozsahu
// Držanie stisku: pohyb zápästia pri zatvorenej ruke mení napätie tenzometrov a jednotlivé prsty krátko klesnú pod prah uvoľnenia
// (pri kreslení sa tým ťah trhal). Preto (1) prah uvoľnenia každého prsta leží pod jeho najnižšou hodnotou nameranou pri držaní
// stisku v pohybe (cal.hold) a (2) stisk ruky drží, kým sú stlačené aspoň 4 prsty; 3 prsty sa tolerujú GRIP_DROPOUT_MS.
const HOLD_MARGIN = 0.12;         // prah uvoľnenia = (najnižšia hodnota pri držaní) − 12 % rozsahu
const OFF_FRAC_MIN = 0.08;        // nikdy nie nižšie (šum a drift pokoja)
export const GRIP_DROPOUT_MS = 250;

export const handKeyOf = (hand: unknown): FingerHandKey => (hand === 'left' || hand === 'right' ? hand : 'default');

let cache: Partial<Record<FingerHandKey, FingerCal>> | null = null;
function readAll(): Partial<Record<FingerHandKey, FingerCal>> {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(scopedKey(STORAGE_KEY));
    cache = raw ? JSON.parse(raw) : {};
  } catch {
    cache = {};
  }
  return cache!;
}
function valid(c: any): c is FingerCal {
  return !!c && ['rest', 'noise', 'motion', 'grip'].every((k) => Array.isArray(c[k]) && c[k].length === FINGER_COUNT && c[k].every(Number.isFinite));
}

export function loadFingerCal(hand: unknown): FingerCal | null {
  const all = readAll();
  const key = handKeyOf(hand);
  const c = all[key] ?? (key !== 'default' ? all.default : undefined); // vzorky bez 'hand' sa kalibrujú pod 'default'
  return valid(c) ? c : null;
}

export function saveFingerCal(hand: unknown, cal: FingerCal) {
  const key = handKeyOf(hand);
  cache = { ...readAll(), [key]: cal };
  runtime[key] = undefined; gripRuntime[key] = undefined; // nový prah, nová hysteréza a drift od nuly
  try {
    localStorage.setItem(scopedKey(STORAGE_KEY), JSON.stringify(cache));
  } catch {
    // bez localStorage platí kalibrácia aspoň do obnovenia stránky
  }
}

export function clearFingerCal(hand?: unknown) {
  const all = { ...readAll() };
  if (hand === undefined) { cache = {}; for (const k of Object.keys(runtime)) runtime[k as FingerHandKey] = undefined; }
  else { delete all[handKeyOf(hand)]; cache = all; runtime[handKeyOf(hand)] = undefined; }
  try { localStorage.setItem(scopedKey(STORAGE_KEY), JSON.stringify(cache)); } catch { /* ignore */ }
}

/**
 * Prahové hodnoty pre jeden prst z kalibrácie (bez driftu). Rozsah `range` je so znamienkom: tenzometer, ktorý pri stisku klesá
 * (zrkadlovo zapojená ľavá rukavica), má range < 0 a všetky podiely (v − rest) / range vychádzajú rovnako ako pri rastúcom.
 * Predtým range = max(1, stisk − pokoj): pri klesajúcom signáli 1, takže prst bol "stlačený" už pri šume a stisk ruky ostal trvalo zapnutý
 * (kurzor v menu stál, Pentomino čakalo na uvoľnenie prstov).
 */
export function fingerThreshold(cal: FingerCal, i: number) {
  const rest = cal.rest[i];
  const span = cal.grip[i] - rest;
  const range = Math.abs(span) < 1 ? 1 : span;
  const motionFrac = Math.max(0, cal.motion[i] - rest) / range;
  const onFrac = Math.min(ON_FRAC_MAX, Math.max(ON_FRAC_MIN, motionFrac + MOTION_MARGIN));
  let offFrac = onFrac * OFF_RATIO;
  const hold = cal.hold?.[i];
  if (typeof hold === 'number' && Number.isFinite(hold)) {
    offFrac = Math.max(OFF_FRAC_MIN, Math.min(offFrac, (hold - rest) / range - HOLD_MARGIN));
  }
  return { rest, range, onFrac, offFrac, reliable: Math.abs(span) >= Math.max(MIN_RANGE, 6 * cal.noise[i]) };
}

/** Pôvodné pevné pravidlo (bez kalibrácie). */
export function legacyPressed(v: number, cfg?: any) {
  const raw = Math.abs(Number(v) || 0);
  const rawThr = cfg?.TENSOMETER_RAW_THRESHOLD ?? 2000;
  const normThr = cfg?.TENSOMETER_NORM_THRESHOLD ?? 12;
  return raw > rawThr || normalizeAdc(raw) > normThr;
}

type Runtime = { pressed: boolean[]; drift: number[] };
const runtime: Partial<Record<FingerHandKey, Runtime>> = {};

type GripRuntime = { grip: boolean; lowSince: number; hist: { t: number; L: number }[]; rearmFrom: number | null };
// Uvoľnenie podľa rýchleho poklesu sily stisku. Prsty "zaseknuté" v stlačenom stave: pri ľavej rukavici ohnuté zápästie drží tenzometre
// nad prahom uvoľnenia aj po otvorení ruky, takže stisk ostal zapnutý (na zázname 19 % pokoja po stisku). Otvorenie ruky je však rýchly
// pokles celkovej sily (súčet úrovní prstov) – stisk končí, keď sila klesne pod RELEASE_DROP maxima za posledných RELEASE_WINDOW_MS.
// Pomalé povolenie (silný stisk a potom pohodlné držanie) to nespustí: maximum v okne ide s ním. Na záznamoch: zaseknutie 19 -> 0 %,
// držanie stisku počas otáčania ruky ostáva (82 %).
const RELEASE_DROP = 0.65;
const RELEASE_WINDOW_MS = 400;
const RELEASE_MIN_PEAK = 0.4; // na prst: pod týmto súčtom (× počet prstov) nejde o skutočný stisk, pokles sa nehodnotí
// Po uvoľnení poklesom ostávajú prsty pri ohnutom zápästí nad prahom zopnutia; nový stisk až keď sila znova stúpne aspoň o toľko
// (na prst, oproti najnižšej hodnote po uvoľnení) – teda nový stisk, nie doznievajúci signál
const REARM_RISE = 0.3;
const gripRuntime: Partial<Record<FingerHandKey, GripRuntime>> = {};

// Kalibrácia je uložená pre každého používateľa zvlášť: pri zmene používateľa sa zahodí načítaná kalibrácia aj rozpracovaný stav prstov
onUserScopeChange(() => {
  cache = null;
  for (const k of Object.keys(runtime)) runtime[k as FingerHandKey] = undefined;
  for (const k of Object.keys(gripRuntime)) gripRuntime[k as FingerHandKey] = undefined;
});
/**
 * Stisk celej ruky z počtu stlačených prstov: začne pri všetkých 5, drží pri 4, pri 3 ešte GRIP_DROPOUT_MS, pri 2 a menej končí hneď.
 * `force` = súčet úrovní prstov (len s kalibráciou): rýchly pokles = uvoľnenie aj keď prsty ešte ostávajú nad prahom (pozri RELEASE_DROP).
 * Vracia aj `dropped`, keď stisk skončil poklesom (ďalší stisk až po novom náraste sily, pozri REARM_RISE).
 */
function handGrip(key: FingerHandKey, count: number, now: number, force?: number): { grip: boolean; dropped: boolean } {
  const g = (gripRuntime[key] ??= { grip: false, lowSince: 0, hist: [], rearmFrom: null });
  if (!g.grip) {
    g.hist.length = 0;
    if (g.rearmFrom !== null) {
      if (force === undefined || count < FINGER_COUNT) g.rearmFrom = null; // prsty sa uvoľnili aj podľa prahov: platí bežné pravidlo
      else {
        g.rearmFrom = Math.min(g.rearmFrom, force);
        if (force < g.rearmFrom + REARM_RISE * FINGER_COUNT) return { grip: false, dropped: false };
        g.rearmFrom = null; // sila znova stúpla: nový stisk
      }
    }
    if (count >= FINGER_COUNT) { g.grip = true; g.lowSince = 0; }
    if (g.grip && force !== undefined) g.hist.push({ t: now, L: force });
    return { grip: g.grip, dropped: false };
  }
  if (force !== undefined) {
    const h = g.hist;
    h.push({ t: now, L: force });
    while (h.length > 1 && h[0].t < now - RELEASE_WINDOW_MS) h.shift();
    let peak = 0;
    for (const e of h) peak = Math.max(peak, e.L);
    if (peak > RELEASE_MIN_PEAK * FINGER_COUNT && force < RELEASE_DROP * peak) {
      g.grip = false; g.lowSince = 0; h.length = 0; g.rearmFrom = force;
      return { grip: false, dropped: true };
    }
  }
  if (count >= FINGER_COUNT - 1) g.lowSince = 0;
  else if (count === FINGER_COUNT - 2) {
    if (!g.lowSince) g.lowSince = now;
    if (now - g.lowSince >= GRIP_DROPOUT_MS) g.grip = false;
  } else g.grip = false;
  if (!g.grip) { g.lowSince = 0; g.hist.length = 0; }
  return { grip: g.grip, dropped: false };
}

/**
 * Stav prstov pre jednu vzorku. Má stav (hysteréza, drift), preto sa volá raz na vzorku – robí to WebSocketStatus.
 * Hry čítajú výsledok z detail.fingers (pozri pressedCountOf / pressedOf).
 */
export function detectFingers(adc: unknown, hand: unknown, cfg?: any, now: number = Date.now()): FingerState {
  const arr = Array.isArray(adc) ? adc : [];
  const vals = Array.from({ length: FINGER_COUNT }, (_, i) => Number(arr[i + 1]) || 0);
  const cal = loadFingerCal(hand);
  if (!cal) {
    const pressed = vals.map((v) => legacyPressed(v, cfg));
    const thr = Math.min(cfg?.TENSOMETER_RAW_THRESHOLD ?? 2000, (cfg?.TENSOMETER_NORM_THRESHOLD ?? 12) * 128);
    const count = pressed.filter(Boolean).length;
    return {
      pressed, count,
      level: vals.map((v) => Math.min(1, Math.abs(v) / (thr * 2))), onLevel: vals.map(() => 0.5), calibrated: false,
      grip: handGrip(handKeyOf(hand), count, now).grip,
    };
  }
  const key = handKeyOf(hand);
  const rt = (runtime[key] ??= { pressed: new Array(FINGER_COUNT).fill(false), drift: new Array(FINGER_COUNT).fill(0) });
  const level: number[] = [], onLevel: number[] = [];
  let force = 0; // súčet úrovní prstov (0 = pokoj, 1 na prst = kalibrovaný stisk; nad 2 sa orezáva, aby jeden prst neprevážil)
  for (let i = 0; i < FINGER_COUNT; i++) {
    const t = fingerThreshold(cal, i);
    const rest = t.rest + rt.drift[i];
    const frac = (vals[i] - rest) / t.range;
    if (rt.pressed[i] ? frac < t.offFrac : frac > t.onFrac) rt.pressed[i] = !rt.pressed[i];
    // pomalé doladenie pokoja: len uvoľnený prst blízko pokoja (pohyb zápästia a stisk sa do neho nezapočítajú)
    if (!rt.pressed[i] && frac < DRIFT_ZONE) {
      rt.drift[i] += DRIFT_ALPHA * (vals[i] - rest);
      const lim = DRIFT_LIMIT * Math.abs(t.range);
      rt.drift[i] = Math.max(-lim, Math.min(lim, rt.drift[i]));
    }
    level.push(Math.max(0, Math.min(1, frac)));
    onLevel.push(t.onFrac);
    force += Math.max(0, Math.min(2, frac));
  }
  const count = rt.pressed.filter(Boolean).length;
  const g = handGrip(key, count, now, force); // po uvoľnení poklesom ďalší stisk až keď sila znova stúpne (REARM_RISE)
  return { pressed: [...rt.pressed], count, level, onLevel, calibrated: true, grip: g.grip };
}

/** Stisk celej ruky zo vzorky (detail udalosti 'imu-sample'); bez detail.fingers platí pôvodné pravidlo: všetkých 5 prstov. */
export function gripOf(detail: any, cfg?: any): boolean {
  const f = detail?.fingers as FingerState | undefined;
  if (f && typeof f.grip === 'boolean') return f.grip;
  return pressedCountOf(detail, cfg) >= FINGER_COUNT;
}

/** Počet stlačených prstov zo vzorky (detail udalosti 'imu-sample'); ak chýba detail.fingers, pôvodné pevné pravidlo. */
export function pressedCountOf(detail: any, cfg?: any): number {
  const f = detail?.fingers as FingerState | undefined;
  if (f && typeof f.count === 'number') return f.count;
  return pressedOf(detail, cfg).filter(Boolean).length;
}

/** Stlačené prsty v poradí kanálov adc[1..5]. */
export function pressedOf(detail: any, cfg?: any): boolean[] {
  const f = detail?.fingers as FingerState | undefined;
  if (f && Array.isArray(f.pressed)) return f.pressed;
  const arr = Array.isArray(detail?.adc) ? detail.adc : [];
  return Array.from({ length: FINGER_COUNT }, (_, i) => legacyPressed(arr[i + 1], cfg));
}

// ---------- výpočet kalibrácie z nameraných vzoriek ----------
const quantile = (a: number[], q: number) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
};

/** rest/motion/grip: zoznamy vzoriek, každá = 5 hodnôt adc[1..5]. */
export function computeFingerCal(rest: number[][], motion: number[][], grip: number[][], hold: number[][] = []): FingerCal {
  const col = (rows: number[][], i: number) => rows.map((r) => r[i]);
  const out: FingerCal = { rest: [], noise: [], motion: [], grip: [], ts: Date.now() };
  for (let i = 0; i < FINGER_COUNT; i++) {
    const r = col(rest, i);
    const restMed = quantile(r, 0.5);
    out.rest.push(restMed);
    // robustný šum (MAD·1,4826): niekoľko odľahlých vzoriek (dobiehajúce uvoľnenie prstov) ho nenafúkne – (p95 − p05)/2 sa nafúklo až na tisíce
    out.noise.push(Math.max(1, 1.4826 * quantile(r.map((v) => Math.abs(v - restMed)), 0.5)));
    const gripMed = quantile(col(grip, i), 0.5); // medián držania: konzervatívny odhad sily stisku
    const up = gripMed >= restMed; // smer signálu pri stisku (zrkadlovo zapojený tenzometer klesá)
    out.motion.push(motion.length ? quantile(col(motion, i), up ? 0.95 : 0.05) : restMed); // najväčšia výchylka od pohybu v smere stisku
    out.grip.push(gripMed);
    if (hold.length) (out.hold ??= []).push(quantile(col(hold, i), up ? 0.1 : 0.9)); // najslabší stisk pri držaní v pohybe
  }
  return out;
}

// Predbežný prah stisku počas kalibrácie. Horná hranica je nutná: slabý prst (na záznamoch prstenník) pri plnom stisku
// dosiahne len ≈ 550–950 nad pokojom, takže prah 6·šum (pri nafúknutom šume aj 5 000 – 6 000) ho nikdy nepustil.
const PROV_MIN = 300;
const PROV_MAX = 500;
const PROV_NOISE_K = 5;
export const provisionalThreshold = (noise: number) => Math.min(PROV_MAX, Math.max(PROV_MIN, PROV_NOISE_K * noise));

/** Predbežné rozpoznanie stisku počas kalibrácie (ešte nie je známa sila stisku): zreteľne mimo pokoja (v ktoromkoľvek smere). */
export function provisionalPressed(v: number, rest: number, noise: number) {
  // v oboch smeroch: smer signálu pri stisku ešte nie je známy (ľavá rukavica môže mať tenzometre zapojené opačne)
  return Math.abs(v - rest) > provisionalThreshold(noise);
}
