// imuController.ts
// Single-IMU controller for mapping IMU+tensometer -> normalized cursor + gestures
import { normalizeImuSample, normalizeAdc, GYRO_DIVISOR, type RawIMU } from './imuNormalize';
export type { RawIMU };

export type Sample = {
  imu: RawIMU;
  adc: number[];
  ts?: number;
  /** Stav prstov z kalibrácie človeka (detail.fingers udalosti 'imu-sample'). Ak je, stisk sa berie z neho a nie zo surového ADC. */
  fingers?: { count: number };
};

type Quat = { w: number; x: number; y: number; z: number };
type Vec3 = [number, number, number];

function ema(prev: number, cur: number, alpha: number) {
  return prev + alpha * (cur - prev);
}

/** One Euro filter: silné vyhladenie pri pomalom pohybe (žiadne chvenie), takmer nulové oneskorenie pri rýchlom. */
class OneEuro {
  private x: number | null = null;
  private dx = 0;
  private dtS = 0; // vyhladený krok: časové pečiatky v prehliadači chodia v dávkach (1 ms, 15 ms, …), surové dt by rozhádzalo filter
  constructor(public minCutoff = 1.5, public beta = 4, public dCutoff = 1.5) {}
  reset(v: number | null = null) { this.x = v; this.dx = 0; }
  private static alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  filter(v: number, dt: number) {
    const raw = Math.max(0.002, Math.min(0.1, dt));
    this.dtS = this.dtS ? this.dtS + 0.1 * (raw - this.dtS) : raw;
    const d = this.dtS;
    if (this.x === null) { this.x = v; return v; }
    const rawDx = (v - this.x) / d;
    this.dx += OneEuro.alpha(this.dCutoff, d) * (rawDx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(cutoff, d) * (v - this.x);
    return this.x;
  }
}

function quatConjugate(q: Quat): Quat {
  return { w: q.w, x: -q.x, y: -q.y, z: -q.z };
}

function quatMultiply(a: Quat, b: Quat): Quat {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

function rotateVecByQuat(q: Quat, v: Vec3): Vec3 {
  const qv: Quat = { w: 0, x: v[0], y: v[1], z: v[2] };
  const tmp = quatMultiply(q, qv);
  const res = quatMultiply(tmp, quatConjugate(q));
  return [res.x, res.y, res.z];
}

/** Jednotkový vektor "hore" v súradniciach senzora (z kvaterniona), nezávislý od yaw. */
function upInSensor(q: Quat): Vec3 {
  const n = Math.hypot(q.w, q.x, q.y, q.z) || 1;
  return rotateVecByQuat(quatConjugate({ w: q.w / n, x: q.x / n, y: q.y / n, z: q.z / n }), [0, 0, 1]);
}

function gravityAngles(q: Quat) {
  const [ux, uy, uz] = upInSensor(q);
  return { rho: Math.atan2(uy, ux), e: Math.asin(Math.max(-1, Math.min(1, uz))), xy: Math.hypot(ux, uy) };
}

/**
 * Vstavané osi pre otočenú rukavicu (cca 60–90° okolo osi predlaktia oproti základnej polohe z globálnej kalibrácie), naučené z čistého
 * záznamu pohybov v tejto polohe: "vpravo" = otočenie okolo -X senzora, "dole" = pokles prstov (os (-0,15; -0,74; 0,66)). Zosilnenie hore/dole bolo
 * pôvodne 2,6 (zo staršieho záznamu so zvislým pohybom ~±11°); nový záznam (pose_20261102) ukazuje zvislý aj vodorovný pohyb
 * ~±20–28°, takže 2,6 rozťahovalo zvislú os a krivilo smer pohybu. Teraz 1 = rovnaký dosah v oboch osiach.
 */
export const ROLLED_PROFILE: AxisProfile = {
  roll: -6,
  eH: [-0.96, 0.26, 0.08],
  eV: [-0.15, -0.74, 0.66],
  gains: { right: 1, left: 1, up: 1.0, down: 1.0 },
};
/**
 * 3D osi pre zvyčajnú polohu pravej rukavice (SingleIMUController.axes3d). Senzor je v rukavici natočený v priestore, nie len v rovine:
 * zvislý pohyb zápästia má výraznú zložku okolo osi Z senzora (0,3–0,44), ktorú pôvodný model (zložky X/Y rotačného vektora otočené o 62°)
 * zahadzoval. Osi sú priemer hlavných smerov pohybu z troch sedení (pose_20261026_085327, pose_20261102_073121, pose_20261102_110016;
 * pose_20261026_083246 je vynechaný – pohyb do strán sa tam robil krútením predlaktia). Overenie "vynechaj jedno sedenie": bočná odchýlka
 * 0,10 / 0,08 / 0,17 oproti 0,22 / 0,20 / 0,21 pri pôvodnom modeli. Mapa je čisto lineárna, takže nezávisí od toho, kde sa náklon vynuloval.
 * eH/eV sú priemetové vektory (rx = rv·eH, ry = rv·eV): "vpravo" a "dole" na obrazovke.
 */
export const NORMAL_PROFILE: AxisProfile = {
  roll: 52,
  eH: [-0.567, -0.81, 0.151],
  eV: [0.806, -0.473, 0.357],
  gains: { right: 1, left: 1, up: 1, down: 1 },
};
/**
 * Os predlaktia v súradniciach senzora (SingleIMUController.gravityAxes): os, okolo ktorej sa rukavica otočí medzi zvyčajnou a otočenou
 * polohou. Na štyroch záznamoch pose_* (otočenie 60–88°) vyšla vždy blízko osi Z senzora; toto je ich priemer.
 */
export const FOREARM_AXIS: Vec3 = [-0.024, 0.173, 0.985];
/**
 * Otočená poloha sa pozná podľa absolútneho krútenia rukavice (uhol vektora "hore" v rovine X/Y senzora, nezávislý od yaw a kalibrácie):
 * základná poloha má ~+52° (namerané 50–56°), otočená ~-6…-25°. Hranica medzi nimi je ROLLED_ROLL_MAX_DEG.
 */
export const ROLLED_ROLL_MAX_DEG = 20;
export const ROLLED_ROLL_MIN_DEG = -120;
/**
 * Hysteréza medzi polohami: počas pohybu sa krútenie mení o desiatky stupňov a pásma sa prekrývajú (záznamy pose_*: zvyčajná poloha v pokoji
 * 41…64°, pri pohybe dole/krúžení klesne až na 7…19°; otočená v pokoji -28…-6°, pri pohybe hore/krúžení stúpne až na 13…28°). S jedinou hranicou
 * 20° sa preto zvyčajná poloha pri vynulovaní v náklone dole zamenila za otočenú. Do otočenej sa prejde až pod ROLLED_ENTER_DEG, späť až nad ROLLED_EXIT_DEG.
 */
export const ROLLED_ENTER_DEG = 5;
export const ROLLED_EXIT_DEG = 35;
/** Je rukavica pri tomto krútení otočená? `current` = doterajší stav (null = ešte neznámy: platí jediná hranica ROLLED_ROLL_MAX_DEG). */
const nextRolled = (rollRad: number, current: boolean | null) => {
  const d = (rollRad * 180) / Math.PI;
  if (d <= ROLLED_ROLL_MIN_DEG) return false;
  return d < (current === null ? ROLLED_ROLL_MAX_DEG : current ? ROLLED_EXIT_DEG : ROLLED_ENTER_DEG);
};

/**
 * Ľavá rukavica: otočená poloha podľa krútenia VOČI základnej polohe z kalibrácie (refRoll), v oboch smeroch. Absolútne hranice vyššie sú
 * namerané na pravej rukavici (základná poloha ~+52°); ľavá je namontovaná zrkadlovo, má iný absolútny uhol, a tak ju zvyčajná poloha
 * mohla vyzerať ako "otočená" (dostala osi pravej ruky). Rozdiely zodpovedajú pravej ruke: do otočenej pri 47° od základnej, späť pod 17°.
 */
export const LEFT_ROLLED_ENTER_DEG = 47;
export const LEFT_ROLLED_EXIT_DEG = 17;
const nextRolledLeft = (rollRad: number, refRad: number | null, current: boolean | null) => {
  if (refRad === null) return false;
  const d = Math.abs((wrapPi(rollRad - refRad) * 180) / Math.PI);
  return current ? d > LEFT_ROLLED_EXIT_DEG : d > (current === null ? (LEFT_ROLLED_ENTER_DEG + LEFT_ROLLED_EXIT_DEG) / 2 : LEFT_ROLLED_ENTER_DEG);
};

/**
 * Os predlaktia ľavej rukavice v súradniciach senzora (model 'gravity', gestá). Vyladená na zázname ľavej rukavice pose_20261123_094218
 * (uid 0x00950095; v zázname je A = otočená poloha a B = zvyčajná, nahrávané opačne) tak, aby pohyby vpravo/vľavo/hore/dole išli rovno
 * v oboch polohách: bočná odchýlka v zvyčajnej polohe 0,238 -> 0,109, v otočenej 0,153 -> 0,098 oproti osi pravej rukavice (FOREARM_AXIS),
 * od ktorej sa líši o ~20°. Os z rozdielu oboch polôh (-0,48; 0,48; 0,73) vyšla horšie (0,354), lebo pri otočení sa hýbalo aj zápästie.
 * Jedno sedenie: pri inom nasadení rukavice sa môže líšiť (localStorage 'rehapiano.leftForearmAxis', pozri nižšie).
 */
export const LEFT_FOREARM_AXIS: Vec3 = [0.261, 0.341, 0.903];
/**
 * Smer osi (k prstom, nie k lakťu) sa určí z kalibrácie: os sa otočí tak, aby "dole" (hore × os) ležalo pozdĺž +Y senzora v základnej
 * polohe – overené na zázname ľavej rukavice pose_20261123_094218. Ručné doladenie bez prebuildu (a obnoviť stránku):
 *   localStorage.setItem('rehapiano.leftForearmSign', '-1')            hore/dole je naopak ('1' / '-1' = pevný smer)
 *   localStorage.setItem('rehapiano.leftForearmAxis', '[x, y, z]')     iná os (napr. iné nasadenie rukavice; vypočíta tools/replay)
 */
const LEFT_FOREARM_KEY = 'rehapiano.leftForearmSign';
const LEFT_FOREARM_AXIS_KEY = 'rehapiano.leftForearmAxis';
let leftForearmCache: { ref: Quat | null; t: number; axis: Vec3 } | null = null;
function leftForearmAxis(ref: Quat | null): Vec3 {
  const now = Date.now();
  if (leftForearmCache && leftForearmCache.ref === ref && now - leftForearmCache.t < 1000) return leftForearmCache.axis;
  let override: string | null = null, axisRaw: string | null = null;
  try { override = localStorage.getItem(LEFT_FOREARM_KEY); axisRaw = localStorage.getItem(LEFT_FOREARM_AXIS_KEY); } catch { /* ignore */ }
  let base: Vec3 = LEFT_FOREARM_AXIS;
  try {
    const a = axisRaw ? JSON.parse(axisRaw) : null;
    if (Array.isArray(a) && a.length === 3 && a.every(Number.isFinite) && Math.hypot(a[0], a[1], a[2]) > 0.1) base = vUnit(a as Vec3);
  } catch { /* poškodený záznam = predvolená os */ }
  let sign = 1;
  if (override === '1' || override === '-1') sign = Number(override);
  else if (ref) {
    const up = upInSensor(ref);
    const downY = up[2] * base[0] - up[0] * base[2]; // (hore × os)·Y
    sign = downY >= 0 ? 1 : -1;
  }
  const prev = leftForearmCache?.axis;
  const want = vScale(base, sign);
  const axis: Vec3 = prev && prev.every((v, i) => v === want[i]) ? prev : want; // rovnaké pole = os sa nezmenila (kontrolér podľa toho prepočíta nulu)
  leftForearmCache = { ref, t: now, axis };
  return axis;
}

/**
 * Oblúk zápästia v otočenej polohe: pri pohybe doprava kurzor uhýna dole (namerané y/x = +0,43, ~23°), doľava je pohyb rovný (±0,04).
 * Korekcia v súradniciach obrazovky ako shear v pôvodnom modeli: y -= ROLLED_SHEAR_RIGHT * max(x, 0).
 * Pôvodne 0,43 (zo staršieho záznamu). Na zázname pose_20261102_110016 (plný rozsah) oblúk takmer nie je (y/x = -0,12) a 0,43 kurzor
 * pri pohybe doprava stáčalo hore (y/x = -0,51, ~27°), preto 0. Oblúk sa medzi sedeniami mení; pre konkrétneho človeka: "Kalibrácia osí" v otočenej polohe.
 */
export const ROLLED_SHEAR_RIGHT = 0;
let rolledShearRightCache = { t: 0, v: ROLLED_SHEAR_RIGHT };
/** Laditeľné bez prebuildu: localStorage.setItem('rehapiano.rolledShearRight', '0.2') a obnoviť stránku. */
function rolledShearRight(): number {
  const now = Date.now();
  if (now - rolledShearRightCache.t > 1000) {
    let v = ROLLED_SHEAR_RIGHT;
    try {
      const raw = localStorage.getItem('rehapiano.rolledShearRight');
      const n = raw === null ? NaN : parseFloat(raw);
      if (Number.isFinite(n)) v = Math.max(0, Math.min(1, n));
    } catch { /* bez localStorage platí predvolená hodnota */ }
    rolledShearRightCache = { t: now, v };
  }
  return rolledShearRightCache.v;
}

/**
 * Šikmý zvislý pohyb v otočenej polohe: pri pohybe dole kurzor uhýna doľava a hore doprava (pozorované na reálnom používaní, záznam to
 * nezachytil, preto sa nedá odvodiť zo záznamu). Korekcia v súradniciach obrazovky: x += k * y (y smerom dole). Ladí sa bez prebuildu v konzole
 * prehliadača: localStorage.setItem('rehapiano.rolledShearVert', '0.3') a obnoviť stránku (kladné = viac doprava pri pohybe dole).
 */
export const ROLLED_SHEAR_VERT = 0.2;
let rolledShearVertCache = { t: 0, v: ROLLED_SHEAR_VERT };
function rolledShearVert(): number {
  const now = Date.now();
  if (now - rolledShearVertCache.t > 1000) {
    let v = ROLLED_SHEAR_VERT;
    try {
      const raw = localStorage.getItem('rehapiano.rolledShearVert');
      const n = raw === null ? NaN : parseFloat(raw);
      if (Number.isFinite(n)) v = Math.max(-1, Math.min(1, n));
    } catch { /* bez localStorage platí predvolená hodnota */ }
    rolledShearVertCache = { t: now, v };
  }
  return rolledShearVertCache.v;
}

/**
 * Otočená poloha ("pohár", palec hore) v modeli 'gravity', v súradniciach obrazovky (x doprava, y dole, jednotky polohy):
 *   x' = x + sx·y + qx·y²,   y' = y·(hore: up, dole: down) + sy·x + qy·x²
 * up/down: pohyb hore je v tejto polohe vychýlenie zápästia k palcu, ktoré má menší rozsah než dole (k malíčku). Na všetkých štyroch
 * záznamoch (obe ruky) vyšlo vyrovnanie hore ×1,16…1,77, dole ×0,70…0,88, preto rovnaké pre obe ruky (ľavá: dosah hore/dole 0,91 / 1,34 -> 1,09 / 1,18).
 * sy: ľavá ruka v otočenej polohe išla pri pohybe doprava šikmo hore a doľava šikmo dole (záznam pose_20261123_094218); s sy = 0,15 je
 * bočná odchýlka (od miesta, kde pohyb začal, ako v tools/replay) 0,097 -> 0,040. Oblúk (qx, qy) na zázname nepomohol (0,052 -> 0,062 / 0,105),
 * zvislé pohyby sú rovné (0,03 / 0,04). Pravá ruka: sklon sa medzi sedeniami líšil natoľko, že priemer ostatných sedení zhoršil tretie, preto 0.
 * Doladenie bez prebuildu: localStorage.setItem('rehapiano.rolledFix', '{"left":{"qx":0.2},"right":{"up":1.3}}') a obnoviť stránku.
 */
type RolledFix = { sx: number; qx: number; sy: number; qy: number; up: number; down: number };
export const ROLLED_FIX: Record<'left' | 'right', RolledFix> = {
  left: { sx: 0, qx: 0, sy: 0.15, qy: 0, up: 1.22, down: 0.85 },
  right: { sx: 0, qx: 0, sy: 0, qy: 0, up: 1.22, down: 0.85 },
};
let rolledFixCache: { raw: string | null; v: Record<'left' | 'right', RolledFix> } = { raw: null, v: ROLLED_FIX };
function rolledFix(hand: 'left' | 'right'): RolledFix {
  let raw: string | null = null;
  try { raw = localStorage.getItem('rehapiano.rolledFix'); } catch { /* bez localStorage platí predvolené */ }
  if (raw !== rolledFixCache.raw) { // rozparsuje sa len pri zmene uloženého textu
    let v = ROLLED_FIX;
    try {
      const o = raw ? JSON.parse(raw) : null;
      if (o && typeof o === 'object') {
        const merge = (h: 'left' | 'right') => {
          const out = { ...ROLLED_FIX[h] };
          for (const k of Object.keys(out) as (keyof RolledFix)[]) if (Number.isFinite(o[h]?.[k])) out[k] = o[h][k];
          return out;
        };
        v = { left: merge('left'), right: merge('right') };
      }
    } catch { /* poškodený záznam = predvolené */ }
    rolledFixCache = { raw, v };
  }
  return rolledFixCache.v[hand];
}

/** Smer osi `axis` senzora vo svete: azimut, výška a dĺžka vodorovného priemetu (pri zvislej osi je azimut nedefinovaný). */
function pointerAngles(q: Quat, axis: Vec3 = [0, 0, 1]) {
  const n = Math.hypot(q.w, q.x, q.y, q.z) || 1;
  const [px, py, pz] = rotateVecByQuat({ w: q.w / n, x: q.x / n, y: q.y / n, z: q.z / n }, axis);
  return { az: Math.atan2(py, px), el: Math.asin(Math.max(-1, Math.min(1, pz))), xy: Math.hypot(px, py) };
}

export type AxisProfile = {
  roll: number;                 // ° – uhol krútenia rukavice (roll okolo Z) pri kalibrácii tohto profilu
  eH: Vec3;                     // os "vpravo" v osiach senzora (jednotkový vektor)
  eV: Vec3;                     // os "dole"
  // Naučené vyrovnanie (9 koeficientov nad profileFeatures): lineárna časť odstráni bočnú zložku ("diagonálu"), kvadratická "oblúk".
  // Bez nich (staršie uložené profily) platí len priemet na eH/eV.
  mx?: number[];
  my?: number[];
  gains: { right: number; left: number; up: number; down: number };
};

/** Znaky pre naučenú mapu rotačný vektor -> obrazovka: lineárne zložky a ich kvadratické súčiny. */
export function profileFeatures(rv: Vec3): number[] {
  const c = (v: number) => Math.max(-1.5, Math.min(1.5, v)); // mimo namerané rozsahy sa kvadratický člen nemá rozbehnúť
  const a = c(rv[0]), b = c(rv[1]), d = c(rv[2]);
  return [a, b, d, a * a, b * b, d * d, a * b, a * d, b * d];
}

/** Rotačný vektor (os·uhol, rad) kvaterniona; q a -q sú to isté otočenie. */
function rotVec(q: Quat): Vec3 {
  const sgn = q.w < 0 ? -1 : 1;
  const x = sgn * q.x, y = sgn * q.y, z = sgn * q.z;
  const n = Math.hypot(x, y, z);
  if (n < 1e-9) return [0, 0, 0];
  const ang = 2 * Math.atan2(n, sgn * q.w);
  return [(x / n) * ang, (y / n) * ang, (z / n) * ang];
}

const vDot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vLen = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const vSub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vScale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const vAdd = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const vUnit = (a: Vec3): Vec3 => { const n = vLen(a) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
const vAngleDeg = (a: Vec3, b: Vec3) => (Math.acos(Math.max(-1, Math.min(1, vDot(vUnit(a), vUnit(b))))) * 180) / Math.PI;

/**
 * Automaticky naučené osi pre otočenú polohu (pozri SingleIMUController.autoAxes). Zdieľané medzi kontrolérmi v jednej stránke (menu, kreslenie,
 * hry) a uložené v localStorage podľa ruky, aby sa nemuseli učiť odznova. Platia len pre vstavaný profil ROLLED_PROFILE, nie pre ručnú "Kalibráciu osí".
 */
type AutoAxes = { eH: Vec3; eV: Vec3 };
const AUTO_AXES_KEY = 'rehapiano.autoAxes.v2'; // v1 bolo naučené bez korekcie oblúka doprava (pravá strana bola šikmá)
const autoAxesShared: Partial<Record<'left' | 'right', AutoAxes>> = {};
let autoAxesLoaded = false;
let autoAxesSavedAt = 0;
function loadAutoAxes() {
  if (autoAxesLoaded) return;
  autoAxesLoaded = true;
  try {
    const raw = localStorage.getItem(AUTO_AXES_KEY);
    const o = raw ? JSON.parse(raw) : {};
    for (const h of ['left', 'right'] as const) {
      const a = o?.[h];
      if (a && Array.isArray(a.eH) && Array.isArray(a.eV) && a.eH.length === 3 && a.eV.length === 3 && [...a.eH, ...a.eV].every(Number.isFinite)) {
        autoAxesShared[h] = { eH: a.eH as Vec3, eV: a.eV as Vec3 };
      }
    }
  } catch { /* bez localStorage sa osi učia len pre túto stránku */ }
}
function saveAutoAxes(now: number) {
  if (now - autoAxesSavedAt < 5000) return;
  autoAxesSavedAt = now;
  try { localStorage.setItem(AUTO_AXES_KEY, JSON.stringify(autoAxesShared)); } catch { /* ignore */ }
}
/** Zabudne naučené osi (jednej ruky alebo oboch) – ďalšie používanie sa učí odznova z ROLLED_PROFILE. */
export function resetAutoAxes(hand?: 'left' | 'right') {
  loadAutoAxes();
  if (hand) delete autoAxesShared[hand]; else { delete autoAxesShared.left; delete autoAxesShared.right; }
  autoAxesSavedAt = 0;
  saveAutoAxes(Date.now() + 6000);
}

/**
 * Adaptívne vyrovnanie dosahu (SingleIMUController.autoReach). Pre každú ruku a polohu ("normal"/"rolled") sa pre štyri smery [vpravo, vľavo, hore, dole]
 * pamätá typický vrchol výchylky P (priemer posledných vrcholov, EMA), počet pozorovaní n a zosilnenie g. Zdieľané medzi kontrolérmi, uložené v localStorage.
 */
type ReachStats = { P: number[]; n: number[]; g: number[] };
const REACH_KEY = 'rehapiano.autoReach.v1';
const reachShared: Record<string, ReachStats> = {};
let reachLoaded = false;
let reachSavedAt = 0;
const reachBlank = (): ReachStats => ({ P: [0, 0, 0, 0], n: [0, 0, 0, 0], g: [1, 1, 1, 1] });
function reachStats(key: string): ReachStats {
  if (!reachLoaded) {
    reachLoaded = true;
    try {
      const o = JSON.parse(localStorage.getItem(REACH_KEY) || '{}');
      for (const k of Object.keys(o || {})) {
        const r = o[k];
        if (r && ['P', 'n', 'g'].every((f) => Array.isArray(r[f]) && r[f].length === 4 && r[f].every(Number.isFinite))) reachShared[k] = r;
      }
    } catch { /* bez localStorage sa dosah učí len pre túto stránku */ }
  }
  return (reachShared[key] ??= reachBlank());
}
function saveReach(now: number) {
  if (now - reachSavedAt < 5000) return;
  reachSavedAt = now;
  try { localStorage.setItem(REACH_KEY, JSON.stringify(reachShared)); } catch { /* ignore */ }
}
/** Zabudne naučený dosah (celý alebo jednej ruky). */
export function resetAutoReach(hand?: 'left' | 'right') {
  reachStats('x');
  for (const k of Object.keys(reachShared)) if (!hand || k.startsWith(hand + ':')) delete reachShared[k];
  reachSavedAt = 0;
  saveReach(Date.now() + 6000);
}

/** Hladká verzia max(x, 0) (zaoblený zlom v nule, aby korekcia jednej strany nerobila "hranu" v trajektórii). */
const SMOOTH_POS_EPS = 0.08;
const smoothPos = (x: number) => (x + Math.sqrt(x * x + SMOOTH_POS_EPS * SMOOTH_POS_EPS)) / 2 - SMOOTH_POS_EPS / 2;

const wrapPi = (a: number) => {
  let d = a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
};

// 46° bolo namerané skôr; záznam pose_20261102 (základná poloha) dáva ~62°: pri 46° uhýnal pohyb dole doľava (~45 % dĺžky), pri 62° ~5 %
export const TILT_ROTATION_RIGHT_DEG = 62; // korekcia natočenia senzora pravej rukavice (pozri tiltRotationDeg)

// Bolo 0,23 (pre natočenie 46°). Po zmene natočenia na 62° by ho zvyšok korekcie ťahal pri pohybe hore doľava (záznam pose_20261102: x = -0,19 pri y = -0,25);
// s 0 je krivka hore rovná (±0,1). Pri pohybe hore ruka uhýna doprava len pri starom natočení.
export const SHEAR_UP_RIGHT_HAND = 0;
export const SHEAR_RIGHT_RIGHT_HAND = 0.18; // pri pohybe doprava ruka uhýna dole: y -= 0.18*max(x,0)

export class SingleIMUController {
  private fPitch = 0;
  private fRoll = 0;
  private fGyroX = 0;
  private fGyroY = 0;
  private fGyroZ = 0;
  private lpLinAccX = 0;
  private lpLinAccY = 0;

  private posX = 0; // normalized -1..1
  private posY = 0;

  // === Plynulá interpolácia grid pozície ===
  private targetGridX = 0;
  private targetGridY = 0;
  private smoothGridX = 0;
  private smoothGridY = 0;
  private lastEmittedGridX = -1;
  private lastEmittedGridY = -1;
  public gridSmoothAlpha = 0.12; // Nižšia hodnota = plynulejší pohyb (0.08-0.2)
  public cellHysteresis = 0.25; // o koľko bunky za hranicu musí vyhladená poloha prejsť, aby sa bunka zmenila (0.2-0.3)

  // === Gyro hysterézia pre lepšiu separáciu akcií ===
  private gyroZWasReleased = true;
  private gyroXWasReleased = true;
  private gyroYWasReleased = true;
  private gyroZReleasedAt = 0; // Kedy začal byť gyroskop pod thresholdom
  private gyroXReleasedAt = 0;
  private gyroYReleasedAt = 0;
  public gyroReleaseThreshold = 8; // °/s - gyroskop musí klesnúť pod túto hodnotu
  public gyroReleaseTimeMs = 500; // ms - ako dlho musí byť pod thresholdom

  // quaternion calibration: neutral pose (nulový bod náklonu; mení ho aj recenter)
  private qNeutralInv: Quat | null = null;
  private restQuat: Quat | null = null; // poloha pri poslednom recentre/kalibrácii (z nej sa vyberá profil osí)
  // Profily osí (z "Kalibrácie osí") pre rôzne polohy rukavice. Po otočení rukavice (napr. o 90°) sa "vpravo/hore" robí iným pohybom,
  // preto sa profil vyberá podľa uhla krútenia rukavice (roll) pri recentre. Bez zhodného profilu platí pôvodný model.
  public axisProfiles: AxisProfile[] = [];
  // true = kurzor sleduje, kam v priestore ukazuje os Z senzora (ako laserové ukazovátko): vodorovne azimut, zvisle výška. Otočenie
  // rukavice okolo tejto osi (napr. o 90°) ukazovanie nemení, takže smery ostávajú správne; staré korekcie (natočenie 46°, shear,
  // gains) a naučené profily sa v tomto režime nepoužijú (patria k modelu viazanému na osi senzora).
  public pointerTilt = false;
  public pointerGainX = 1;
  public pointerGainY = 1;
  // Po otočení rukavice je zvislý pohyb zápästia (vychýlenie k palcu/malíčku) oveľa menší než ohyb (cca 15° vs 45°): zvislé zosilnenie
  // rastie z 1 (základná poloha) až na tento pomer pri otočení o 90°. Nameraných ~±11° v otočenej polohe voči ~±30° v základnej.
  public pointerRolledRatio = 3;
  /** true = automatické prepočítanie nulového bodu pri zmene otočenia sa pozastaví (napr. počas ťahu perom: nulový bod uprostred ťahu by vytvoril "neviditeľnú stenu") */
  public freezePose = false;
  /** Doladenie otočenej polohy (len pre tento kontrolér): zosilnenie hore/dole a dodatočný bočný skos (x += k·y, y dole). Predvolene nič nemení. */
  public rolledTune: { up: number; down: number; shear: number; right?: number; left?: number; m?: [number, number, number, number] } = { up: 1, down: 1, shear: 0 };
  private stillMs = 0;     // ako dlho je ruka nehybná (na automatické rozpoznanie otočenej polohy)
  private rolledKnown = false; // poloha už bola aspoň raz určená (potom platí hysteréza)
  private isRolled = false; // rukavica je pri poslednom recentre otočená oproti základnej polohe -> vstavané osi ROLLED_PROFILE
  private refRoll: number | null = null; // krútenie (rad) v základnej polohe z globálnej kalibrácie
  private restAz = 0;
  private restEl = 0;
  private restForearm = { az: 0, el: 0 }; // smer predlaktia vo svete pri nulovom bode (model 'gravity')
  private restForearmAxis: Vec3 | null = null; // os, pre ktorú platí restForearm (ľavá ruka ju určuje až podľa kalibrácie)
  private refQuat: Quat | null = null;          // základná poloha z kalibrácie (ľavá ruka: smer osi predlaktia)
  private rolledHand: boolean | null = null;    // pre ktorú ruku (screenFlipX) sa naposledy určila poloha
  private profilesSeen: AxisProfile[] | null = null;
  private activeProfile: AxisProfile | null = null;
  private lastRv: Vec3 = [0, 0, 0]; // otočenie od nulového bodu (rotačný vektor, rad) v osiach senzora
  private restRoll = 0;             // rad
  public recenterSeq = 0;           // počet recentrov (aj automatických pri rozpoznaní otočenej polohy) – volajúci podľa toho vie, že sa nulový bod zmenil

  // tuning
  public gyroDivisor = GYRO_DIVISOR; // 1 = streamer už posiela gyro v °/s
  public alphaOrient = 0.18;
  public deadzoneDeg = 3;
  public maxTiltDeg = 25;
  public maxSpeed = 1.0;
  public gridSize = 20;
  public precisionScale = 1.5;
  public lpAlphaHP = 0.18;
  public posAlpha = 0.28;


  public tiltClamp = 0.8;
  public tiltGain = 1.35;     
  public tiltDeadzone = 0.05;  
  // Horná hranica veľkosti vektora náklonu (1 = saturácia na okraji rozsahu) a výsledného posNorm. Kreslenie ich zvyšuje,
  // aby za okrajom rozsahu nebola "neviditeľná stena".
  public tiltMax = 1;
  public posLimit = 1;
  // true = izotropný náklon (kruhová mŕtva zóna a kruhové obmedzenie, žiadne tanh po osiach),
  // takže diagonály sú rovnako dosiahnuteľné ako osi. Používa kurzor v menu/kalibrácii; hry ostávajú na false.
  public linearTilt = false;
  // true = zvyčajná poloha pravej ruky používa 3D osi NORMAL_PROFILE namiesto otočenia o 62° + shear + gains (tie sa vtedy nepoužijú).
  // Ľavá ruka ostáva na pôvodnom modeli (pre ňu nie sú záznamy). Otočená poloha a ručná "Kalibrácia osí" sa nemenia.
  public axes3d = false;
  // true = osi z gravitácie (pravá ruka): "vpravo" = otočenie okolo zvislice (smer "hore" v senzore pri vynulovaní), "dole" = otočenie okolo
  // vodorovnej osi kolmej na predlaktie (FOREARM_AXIS). Rovnaký výpočet pre zvyčajnú aj otočenú polohu, bez vstavaných osí, shear a gains.
  public gravityAxes = false;
  private gravProfile: AxisProfile | null = null; // osi z gravitácie pre aktuálny nulový bod
  // Otočenie vektora náklonu (°) v rovine X/Y: senzor v rukavici je voči ruke natočený (~46°), takže pohyb doprava
  // išiel šikmo dole a hore/dole šikmo do strán. Namerané z nahrávky (zhoda všetkých 4 smerov). 0 = bez korekcie.
  public tiltRotationDeg = 0;
  // true = náklon sa berie z uhla otočenia (rotačný vektor) namiesto priemetu osi Z. Priemet má tvar sin(uhol): pri veľkom
  // náklone saturuje a nakoniec obráti smer (čiara sa pri dlhom ťahu "zalomí"). Uhol je lineárny a otočenie okolo Z
  // (rotácia zápästia) kurzor nehýbe. Pri malých uhloch je výsledok rovnaký ako pri priemete.
  public angleTilt = false;
  // Doladenie po otočení (súradnice obrazovky: x doprava, y dole): oblúk zápästia ťahá pri pohybe hore doprava a pri pohybe
  // doprava dole. Opravuje sa len príslušná polovica osi (dole/doľava namerané sedeli). Hodnoty sú pre pravú ruku.
  public shearUp = 0;
  // Zosilenie náklonu (po korekciách, pred obmedzením na ±1): bežný náklon ruky dá len ~±0,5, takže 2 dosiahne celý rozsah.
  public posGain = 1;
  // Krivka odozvy: 0 = lineárna. Hodnota c>0: malý náklon dá jemnejší pohyb (sklon 1-c v strede), okraje ostávajú dosiahnuteľné
  // (r(m) = m·(1-c + c·m), r(1)=1). Presnosť pri pomalom navádzaní bez straty dosahu.
  public responseCurve = 0;
  // true = polohu filtruje One Euro filter (namiesto dvoch EMA + hysterézie): menej chvenia a menej oneskorenia zároveň.
  public oneEuro = false;
  public euroMinCutoff = 1.5; // Hz: čím nižšie, tým silnejšie vyhladenie pri pomalom pohybe
  public euroBeta = 40;      // čím vyššie, tým rýchlejšie sa vyhladenie uvoľní pri rýchlom pohybe (menšie oneskorenie)
  private euroX = new OneEuro();
  private euroY = new OneEuro();
  // Mapovanie na obrazovku pre korekcie (shear): pravá ruka x = -nx, ľavá y = -ny (rovnako ako v hrách/kreslení).
  public screenFlipX = true;
  public screenFlipY = false;
  public shearRight = 0;
  // Rôzny dosah zápästia v jednotlivých smeroch (pravá ruka: doľava býva len ~40 % dosahu doprava): zosilnenie podľa polosi,
  // aby rovnaké úsilie dalo rovnaký posun všade (inak sa kruh v slabšej polovici "zmenšuje" k stredu). 1 = bez zmeny.
  public gainRight = 1;
  public gainLeft = 1;
  public gainUp = 1;
  public gainDown = 1;

  private lastGestureTs = 0;
  private gestureCooldownMs = 300;

  public pickThreshold = 0.4;
  public releaseThreshold = 0.25;
  private gripActive = false;

  // === Automatické učenie osí pre otočenú polohu ===
  // true = z "ťahov" (priamych pohybov ruky ~250 ms) sa za chodu spresňujú osi vstavaného profilu ROLLED_PROFILE. Ťah, ktorý je na obrazovke
  // väčšinou vodorovný, má v rotačnom vektore smer h; väčšinou zvislý smer v. Os "vpravo" (eH) sa urobí kolmou na v a os "dole" (eV) kolmou na h,
  // takže zvislý pohyb nepúšťa do x a vodorovný do y (diagonála). Zosilnenie pozdĺž zamýšľaného smeru ostáva. Odchýlka od vstavaných osí je
  // obmedzená, učenie sa deje len mimo stisku prstov a len keď už je dosť ťahov oboch typov. Vypnuté = správanie ako doteraz.
  public autoAxes = false;
  public autoLearnedSeq = 0; // počet aplikovaných aktualizácií osí (na ladenie/zobrazenie)
  private autoBuf: { t: number; rv: Vec3; path: number }[] = [];
  private autoPath = 0;
  private autoLastTakeT = 0;
  private autoH: Vec3 = [0, 0, 0];
  private autoV: Vec3 = [0, 0, 0];
  private autoNH = 0;
  private autoNV = 0;
  private autoSince = 0;

  // === Adaptívne vyrovnanie dosahu ===
  // true = dosah výchylky sa vyrovná medzi smermi (vpravo/vľavo/hore/dole) aj medzi polohami (zvyčajná/otočená). Pre každý smer sa sleduje typický vrchol
  // výchylky ruky (pred zosilnením polohy) a zosilnenie sa nastaví tak, aby tento vrchol dal výchylku `autoReachTarget` (1 = okraj rozsahu). Ruka s malým
  // rozsahom v jednom smere (napr. doľava) tak dosiahne okraj rovnako ako v druhom. Vypnuté = správanie ako doteraz.
  public autoReach = false;
  public autoReachTarget = 0.9;   // vrchol výchylky -> tejto veľkosti (platí pred posGain; pri posGain 1,5 dajte 0,6)
  public autoReachMin = 0.5;      // medze zosilnenia: slabý smer sa nezosilní do šumu a silný sa nepotlačí do nuly
  public autoReachMax = 2.5;
  private reachActive = [false, false, false, false];
  private reachPeak = [0, 0, 0, 0];

  constructor() {}

  private reachKey() { return `${this.screenFlipX ? 'right' : 'left'}:${this.isRolled ? 'rolled' : 'normal'}`; }

  /** Sleduje výchylky v smeroch [vpravo, vľavo, hore, dole] (súradnice obrazovky, pred zosilnením) a vracia aktuálne zosilnenia. */
  private reachStep(sx: number, sy: number, observe: boolean): number[] {
    const st = reachStats(this.reachKey());
    if (!observe) { this.reachActive.fill(false); return st.g; }
    const ax = Math.abs(sx), ay = Math.abs(sy);
    const vals = [Math.max(0, sx), Math.max(0, -sx), Math.max(0, -sy), Math.max(0, sy)];
    for (let i = 0; i < 4; i++) {
      const dominant = i < 2 ? ax >= 1.5 * ay : ay >= 1.5 * ax; // diagonálne priechody sa do dosahu nepočítajú
      const v = vals[i];
      if (!dominant && v > 0) continue;
      if (v > 0.12) { this.reachActive[i] = true; this.reachPeak[i] = Math.max(this.reachPeak[i], v); }
      else if (this.reachActive[i] && v <= Math.max(0.06, 0.35 * this.reachPeak[i])) { // výchylka skončila: ruka sa vrátila (aj nie úplne k nule)
        const peak = this.reachPeak[i];
        this.reachActive[i] = false; this.reachPeak[i] = 0;
        if (peak < 0.15) continue;
        // horná obálka vrcholov: rastie rýchlo, klesá pomaly (cieľom je najväčší bežný výklon, nie priemer)
        st.P[i] = st.n[i] ? st.P[i] + (peak > st.P[i] ? 0.6 : 0.15) * (peak - st.P[i]) : peak;
        st.n[i]++;
        if (st.n[i] >= 3) {
          const want = Math.max(this.autoReachMin, Math.min(this.autoReachMax, this.autoReachTarget / st.P[i]));
          st.g[i] += 0.5 * (want - st.g[i]);
        }
        saveReach(Date.now());
      }
    }
    return st.g;
  }

  private autoHand(): 'left' | 'right' { return this.screenFlipX ? 'right' : 'left'; }

  /** Aktuálne osi pre vstavaný profil: naučené, ak existujú, inak ROLLED_PROFILE. */
  private autoCurrent(): AutoAxes {
    loadAutoAxes();
    return autoAxesShared[this.autoHand()] ?? { eH: ROLLED_PROFILE.eH, eV: ROLLED_PROFILE.eV };
  }

  /** Jeden krok učenia: zbiera ťahy a občas upraví osi. Volá sa len pri vstavanom profile a vypnutom stisku. */
  private autoStep(t: number) {
    const W = 250;
    const rv = this.lastRv;
    const prev = this.autoBuf[this.autoBuf.length - 1];
    if (prev) this.autoPath += vLen(vSub(rv, prev.rv));
    this.autoBuf.push({ t, rv, path: this.autoPath });
    while (this.autoBuf.length > 2 && t - this.autoBuf[1].t >= W) this.autoBuf.shift();
    const first = this.autoBuf[0];
    if (t - first.t < W * 0.8 || t - this.autoLastTakeT < W / 2) return;
    const D = vSub(rv, first.rv);
    const dist = vLen(D), pathLen = this.autoPath - first.path;
    if (dist < 0.07 || dist / Math.max(pathLen, 1e-6) < 0.85) return; // príliš malý alebo nepriamy pohyb
    this.autoLastTakeT = t;
    const cur = this.autoCurrent();
    // Učí sa v priestore po korekcii oblúka doprava (ta ostáva zapnutá): z ťahu sa odpočíta ten posun, ktorý jej shear odstráni
    const dx0 = vDot(D, cur.eH);
    const eVn2 = vDot(cur.eV, cur.eV) || 1;
    const Dadj = vSub(D, vScale(cur.eV, (rolledShearRight() * Math.max(dx0, 0)) / eVn2));
    const dx = vDot(Dadj, cur.eH), dy = vDot(Dadj, cur.eV);
    const RATIO = 0.6; // ťah je "vodorovný"/"zvislý", ak druhá zložka je pod 60 % hlavnej (~31°)
    const DECAY = 0.97;
    if (Math.abs(dy) <= RATIO * Math.abs(dx)) {
      this.autoH = vAdd(vScale(this.autoH, DECAY), vScale(Dadj, Math.sign(dx)));
      this.autoNH = this.autoNH * DECAY + 1;
    } else if (Math.abs(dx) <= RATIO * Math.abs(dy)) {
      this.autoV = vAdd(vScale(this.autoV, DECAY), vScale(Dadj, Math.sign(dy)));
      this.autoNV = this.autoNV * DECAY + 1;
    } else return; // diagonálny ťah sa do učenia nezapočítava
    this.autoSince++;
    if (this.autoNH < 5 || this.autoNV < 5 || this.autoSince < 4) return;
    this.autoSince = 0;
    // aplikuj len blízko nulového bodu, aby kurzor pri zmene osí neskočil
    if (vLen(rv) > 0.2) return;
    const h = vUnit(this.autoH), v = vUnit(this.autoV);
    if (Math.abs(vDot(h, v)) > 0.9) return; // ťahy ležia na jednej osi: smery sa nedajú rozlíšiť
    const e0H = ROLLED_PROFILE.eH, e0V = ROLLED_PROFILE.eV;
    const MAX_DEV = 40;
    const fix = (e0: Vec3, other: Vec3, own: Vec3): Vec3 | null => {
      const ortho = vSub(e0, vScale(other, vDot(e0, other)));      // kolmá na druhý smer
      const proj = vDot(ortho, own);
      const want = vDot(e0, own);                                   // zosilnenie pozdĺž zamýšľaného smeru ostáva ako vo vstavanom profile
      if (proj < 0.15 || want < 0.3) return null;
      const out = vScale(ortho, Math.max(0.5, Math.min(2, want / proj)));
      return vAngleDeg(out, e0) <= MAX_DEV ? out : null;
    };
    const nH = fix(e0H, v, h), nV = fix(e0V, h, v);
    if (!nH || !nV) return;
    const old = autoAxesShared[this.autoHand()] ?? { eH: e0H, eV: e0V };
    autoAxesShared[this.autoHand()] = { eH: vAdd(vScale(old.eH, 0.5), vScale(nH, 0.5)), eV: vAdd(vScale(old.eV, 0.5), vScale(nV, 0.5)) };
    this.autoLearnedSeq++;
    saveAutoAxes(Date.now());
  }

  public calibrateNeutral(qCurrent: Quat) {
    this.refQuat = qCurrent;
    this.qNeutralInv = quatConjugate(qCurrent);
    this.setRest(qCurrent);
    this.refRoll = this.restRoll;
    this.updateRolled();
  }

  private updateRolled() {
    this.isRolled = this.rolledFor(this.restRoll, this.rolledKnown ? this.isRolled : null);
    this.rolledKnown = true;
  }

  /** Otočená poloha pri krútení `rollRad`: pravá ruka podľa absolútnych hraníc (namerané), ľavá voči základnej polohe z kalibrácie. */
  private rolledFor(rollRad: number, current: boolean | null) {
    return this.screenFlipX ? nextRolled(rollRad, current) : nextRolledLeft(rollRad, this.refRoll, current);
  }

  /** Os predlaktia v súradniciach senzora pre túto ruku (pravá: FOREARM_AXIS; ľavá: pozri leftForearmAxis). */
  private forearm(): Vec3 {
    return this.screenFlipX ? FOREARM_AXIS : leftForearmAxis(this.refQuat ?? this.restQuat);
  }

  /**
   * Gyro v konvencii pravej rukavice, na ktorú sú naladené gestá (Pentomino: otáčanie = gyro Z, prevrat = uhlopriečka X/Y; Tetris, presúvanie
   * blokov: gyro Z). Pravá ruka: bez zmeny. Ľavá: rukavica je zrkadlová, jej osi senzora znamenajú iný pohyb, preto sa gyro rozloží podľa
   * anatómie – z = otáčanie okolo predlaktia (smer k prstom, rovnaký vizuálny smer ako pravá ruka), uhlopriečka (y−x)/√2 = náklon zápästia
   * okolo vodorovnej osi naprieč predlaktím, (x+y)/√2 = otočenie okolo zvislice – takto to (približne) vychádza aj pravej rukavici.
   */
  private handGyro(imu: ReturnType<typeof normalizeImuSample>): { x: number; y: number; z: number } {
    const raw = { x: imu.gyroX_dps, y: imu.gyroY_dps, z: imu.gyroZ_dps };
    if (this.screenFlipX || !imu.quat || imu.quat.w === undefined) return raw;
    const f = vUnit(this.forearm());
    const up = upInSensor(imu.quat);
    const uPerp = vSub(up, vScale(f, vDot(up, f)));
    if (vLen(uPerp) < 0.2) return raw; // predlaktie takmer zvislo: smery naprieč nie sú definované
    const u = vUnit(uPerp);
    const h: Vec3 = [u[1] * f[2] - u[2] * f[1], u[2] * f[0] - u[0] * f[2], u[0] * f[1] - u[1] * f[0]]; // u × f
    const w: Vec3 = [raw.x, raw.y, raw.z];
    const twist = vDot(w, f), perp = vDot(w, u), flip = -vDot(w, h);
    return { x: (perp - flip) / Math.SQRT2, y: (perp + flip) / Math.SQRT2, z: twist };
  }

  /** Gyro (°/s) surovej vzorky v konvencii pravej rukavice (pozri handGyro); pre hry, ktoré čítajú gyro priamo zo vzorky (Tetris). */
  public gyroOf(rawImu: RawIMU) {
    return this.handGyro(normalizeImuSample(rawImu, this.gyroDivisor));
  }

  /** Základná poloha rukavice (globálna kalibrácia) bez zmeny nulového bodu – podľa nej sa určí, o koľko je rukavica otočená. */
  public setReferenceQuat(q: Quat) {
    this.refQuat = q;
    this.refRoll = gravityAngles(q).rho;
    this.updateRolled();
  }

  private setRest(q: Quat) {
    this.restQuat = q;
    {
      const up = upInSensor(q);
      const eV = vUnit([up[1] * FOREARM_AXIS[2] - up[2] * FOREARM_AXIS[1], up[2] * FOREARM_AXIS[0] - up[0] * FOREARM_AXIS[2], up[0] * FOREARM_AXIS[1] - up[1] * FOREARM_AXIS[0]]);
      this.gravProfile = { roll: 0, eH: vScale(up, -1), eV, gains: { right: 1, left: 1, up: 1, down: 1 } };
    }
    this.restRoll = gravityAngles(q).rho;
    const pa = pointerAngles(q);
    this.restAz = pa.az;
    this.restEl = pa.el;
    this.restForearmAxis = null; // smer predlaktia v nulovom bode sa prepočíta pri ďalšej vzorke (os závisí od ruky)
    if (this.refRoll === null) this.refRoll = this.restRoll;
    this.updateRolled();
    this.selectProfile();
  }

  /** Vyberie profil osí, ktorého uhol krútenia je najbližší aktuálnemu (max. 40°); inak null = pôvodný model. */
  private selectProfile() {
    let best: AxisProfile | null = null, bd = Infinity;
    for (const pr of this.axisProfiles) {
      const d = Math.abs(wrapPi(this.restRoll - (pr.roll * Math.PI) / 180));
      if (d < bd) { bd = d; best = pr; }
    }
    this.activeProfile = best && bd <= (40 * Math.PI) / 180 ? best : null;
  }

  /** Uhol krútenia rukavice okolo osi Z pri poslednom recentre/kalibrácii (°). */
  public get restRollDeg() { return (this.restRoll * 180) / Math.PI; }

  // Offsety pre fallback (pitch/roll) – nastavuje recenter()
  private pitchOffset = 0;
  private rollOffset = 0;

  /**
   * Prenastaví neutrálnu pozíciu na aktuálnu polohu ruky (volať pri stlačení všetkých prstov),
   * aby sa náklon nevzďaľoval od nuly a minimálny pohyb nespúšťal veľký posun/otočenie.
   */
  public recenter(rawImu: any) {
    this.recenterSeq++;
    const imu = normalizeImuSample(rawImu, this.gyroDivisor);
    if (imu.quat && imu.quat.w !== undefined) {
      this.qNeutralInv = quatConjugate(imu.quat);
      this.setRest(imu.quat);
    }
    this.pitchOffset = imu.pitchDeg;
    this.rollOffset = imu.rollDeg;
    this.fPitch = imu.pitchDeg;
    this.fRoll = imu.rollDeg;
    this.posX = 0;
    this.posY = 0;
    this.reachActive.fill(false); this.reachPeak.fill(0); // výchylka sa meria od nového nulového bodu
    this.euroX.reset(0);
    this.euroY.reset(0);
    this.resetPosition(); // kurzor ihneď na stred, aby sa po recentre nešmýkal
  }

  public update(sample: Sample, dtSec: number) {
    const t = sample.ts ?? performance.now();
    const imu = normalizeImuSample(sample.imu, this.gyroDivisor);

    this.fPitch = ema(this.fPitch, imu.pitchDeg, this.alphaOrient);
    this.fRoll = ema(this.fRoll, imu.rollDeg, this.alphaOrient);
    // Ruka sa nastavuje v applyAxisCorr až pri vzorkách, kalibrácia (calibrateNeutral) mohla prísť skôr s predvolenou pravou rukou:
    // poloha (zvyčajná/otočená) sa pri zmene ruky určí znova podľa pravidiel tej správnej
    if (this.rolledHand !== this.screenFlipX) {
      this.rolledHand = this.screenFlipX;
      this.rolledKnown = false;
      if (this.restQuat) this.updateRolled();
    }
    const gyroNow = this.handGyro(imu); // ľavá ruka: v konvencii pravej rukavice (gestá)
    this.fGyroX = ema(this.fGyroX, gyroNow.x, 0.12);
    this.fGyroY = ema(this.fGyroY, gyroNow.y, 0.12);
    this.fGyroZ = ema(this.fGyroZ, gyroNow.z, 0.12);

    // HP on linAcc
    const aX = imu.linAccX;
    const aY = imu.linAccY;
    this.lpLinAccX = ema(this.lpLinAccX, aX, this.lpAlphaHP);
    this.lpLinAccY = ema(this.lpLinAccY, aY, this.lpAlphaHP);
    const hpX = aX - this.lpLinAccX;
    const hpY = aY - this.lpLinAccY;

    const fingerCount = sample.fingers?.count;
    if (typeof fingerCount === 'number') {
      // Kalibrované prsty: stisk = aspoň 4 prsty, uvoľnenie = najviac 2 (jeden-dva prsty zopnú aj pri samotnom pohybe zápästia)
      if (!this.gripActive && fingerCount >= 4) this.gripActive = true;
      else if (this.gripActive && fingerCount <= 2) this.gripActive = false;
    } else {
      // Pôvodné pravidlo (Tetris, presúvanie blokov). Pozor: surové ADC je v tisícoch aj v pokoji, takže |adc|/128 > 0,4 platí stále
      // a stisk je v tomto režime trvalo zapnutý – automatické rozpoznanie polohy a učenie preto bežia len s `sample.fingers`.
      const fingers = (sample.adc || []).slice(1, 5);
      const maxGrip = fingers.length ? Math.max(...fingers.map(normalizeAdc)) : 0;
      if (!this.gripActive && maxGrip > this.pickThreshold) this.gripActive = true;
      else if (this.gripActive && maxGrip < this.releaseThreshold) this.gripActive = false;
    }

    const precision = this.gripActive ? this.precisionScale : 1.0;

  // Quaternion mapovanie kurzora
    // Rozpoznanie otočenej polohy: keď ruka chvíľu stojí (a nedrží), pozrie sa na aktuálne krútenie rukavice; ak sa líši od uloženého
    // stavu, urobí recenter v tejto polohe. Počas pohybu sa stav nemení (pri geste "vpravo" sa krútenie mení o desiatky stupňov).
    const stillNow = Math.abs(this.fGyroX) < 12 && Math.abs(this.fGyroY) < 12 && Math.abs(this.fGyroZ) < 12;
    this.stillMs = stillNow && !this.freezePose ? this.stillMs + dtSec * 1000 : 0;
    if (this.stillMs > 700 && !this.gripActive && imu.quat && imu.quat.w !== undefined) {
      this.stillMs = 0;
      if (this.rolledFor(gravityAngles(imu.quat).rho, this.isRolled) !== this.isRolled) {
        this.recenter(sample.imu); // nový nulový bod v zistenej polohe; ďalej pokračuje tento istý update
      }
    }

    let nx = 0, ny = 0;
    let legacyCorr = true; // staré korekcie osí (natočenie, shear, gains) platia len pre pôvodný model náklonu
    if (imu.quat && imu.quat.w !== undefined) {
      
      let q = imu.quat;
      if (this.profilesSeen !== this.axisProfiles) {
        this.profilesSeen = this.axisProfiles;
        if (this.restQuat) this.selectProfile();
      }
      if (!this.restQuat) { this.qNeutralInv = quatConjugate(q); this.setRest(q); }
      if (this.qNeutralInv) {
        q = quatMultiply(this.qNeutralInv, q);
      }
      this.lastRv = rotVec(q);
      // 'gravity' platí pre obe ruky (ľavá má vlastný smer osi predlaktia). Vstavané osi otočenej polohy (ROLLED_PROFILE) a 3D osi
      // zvyčajnej polohy sú namerané na pravej rukavici, preto len pre pravú (screenFlipX); ľavá v ostatných modeloch ide pôvodným modelom.
      const gravity = !this.activeProfile && this.gravityAxes && !!this.gravProfile;
      const builtin = !this.activeProfile && this.isRolled && !gravity && this.screenFlipX;
      const normal3d = !this.activeProfile && !this.isRolled && this.axes3d && this.screenFlipX && !gravity;
      const prof = this.activeProfile ?? (gravity ? this.gravProfile : builtin ? ROLLED_PROFILE : normal3d ? NORMAL_PROFILE : null);
      if (this.pointerTilt) {
        legacyCorr = false;
        const pa = pointerAngles(imu.quat);
        // pri takmer zvislej osi Z azimut nie je definovaný -> plynulo vypnúť vodorovnú zložku
        const w = Math.max(0, Math.min(1, (pa.xy - 0.2) / 0.2));
        const dAz = wrapPi(pa.az - this.restAz) * w;
        const dEl = pa.el - this.restEl;
        const th = wrapPi(this.restRoll - (this.refRoll ?? this.restRoll)); // o koľko je rukavica otočená oproti základnej polohe
        const rolledGain = Math.hypot(Math.cos(th), Math.sin(th) * this.pointerRolledRatio);
        const sxv = -dAz * this.pointerGainX;              // + = vpravo (azimút klesá)
        const syv = -dEl * this.pointerGainY * rolledGain; // + = dole (výška rastie pri pohybe hore)
        const vx = ((this.screenFlipX ? -1 : 1) * sxv) / this.tiltClamp;
        const vy = ((this.screenFlipY ? -1 : 1) * syv) / this.tiltClamp;
        const mag = Math.hypot(vx, vy);
        const dzr = this.tiltDeadzone / this.tiltClamp;
        if (mag > dzr) {
          const k = Math.min(this.tiltMax, (mag - dzr) / (1 - dzr)) / mag;
          nx = vx * k * precision;
          ny = vy * k * precision;
        }
      } else if (prof) {
        if (builtin || normal3d || gravity) legacyCorr = false; // vstavané osi sú už zarovnané s obrazovkou: bez natočenia, shear a gains
        // osi "vpravo" a "dole" naučené z pohybov v tejto polohe rukavice (promietnutie rotačného vektora)
        let rx: number, ry: number;
        if (gravity) {
          // Model 'gravity': poloha z AKTUÁLNEHO smeru predlaktia vo svete (zvislica = gravitácia), nie z osí zamrznutých pri nulovom bode.
          // Predtým sa osi (eH = -hore, eV = hore × predlaktie) vypočítali v súradniciach senzora len pri recentre/kalibrácii. Po otočení
          // ruky okolo predlaktia (napr. o 90° do "pohára") bez nového nulového bodu – čo sa v otočenej polohe deje stále, lebo stisk ani
          // uvoľnenie vtedy nevynulujú – sa pohyb premietal na staré osi: na záznamoch pose_* bočná odchýlka 0,61 (~31°) v otočenej polohe.
          // Teraz: vpravo/vľavo = zmena azimutu predlaktia (otočenie okolo zvislice), hore/dole = zmena jeho výšky nad vodorovinou.
          // Otočenie ruky okolo predlaktia smer predlaktia nemení, takže kurzor nehýbe a osi platia v každej polohe ruky.
          // Pri malom pohybe od nulového bodu dáva presne to isté ako pôvodné osi (rovnaké znamienka aj mierka, rad).
          const F = this.forearm();
          if (this.restForearmAxis !== F && this.restQuat) {
            const f0 = pointerAngles(this.restQuat, F);
            this.restForearm = { az: f0.az, el: f0.el };
            this.restForearmAxis = F;
          }
          const fa = pointerAngles(imu.quat, F);
          const w = Math.max(0, Math.min(1, (fa.xy - 0.2) / 0.2)); // predlaktie takmer zvislo: azimut nie je definovaný -> vodorovná zložka plynulo 0
          rx = -wrapPi(fa.az - this.restForearm.az) * w;
          ry = -(fa.el - this.restForearm.el);
        } else if (prof.mx && prof.my) {
          const f = profileFeatures(this.lastRv);
          rx = 0; ry = 0;
          for (let i = 0; i < f.length; i++) { rx += prof.mx[i] * f[i]; ry += prof.my[i] * f[i]; }
        } else {
          let eHv = prof.eH, eVv = prof.eV;
          if (builtin && this.autoAxes) {
            if (!this.gripActive) this.autoStep(t);
            const a = this.autoCurrent();
            eHv = a.eH; eVv = a.eV;
          }
          rx = this.lastRv[0] * eHv[0] + this.lastRv[1] * eHv[1] + this.lastRv[2] * eHv[2];
          ry = this.lastRv[0] * eVv[0] + this.lastRv[1] * eVv[1] + this.lastRv[2] * eVv[2];
        }
        const sxv = rx * (rx > 0 ? prof.gains.right : prof.gains.left);
        const syv = ry * (ry > 0 ? prof.gains.down : prof.gains.up);
        const vx = ((this.screenFlipX ? -1 : 1) * sxv) / this.tiltClamp;
        const vy = ((this.screenFlipY ? -1 : 1) * syv) / this.tiltClamp;
        const mag = Math.hypot(vx, vy);
        const dzr = this.tiltDeadzone / this.tiltClamp;
        if (mag > dzr) {
          const k = Math.min(this.tiltMax, (mag - dzr) / (1 - dzr)) / mag;
          nx = vx * k * precision;
          ny = vy * k * precision;
        }
        if (gravity && this.isRolled) {
          // otočená poloha v modeli 'gravity': iné zosilnenie hore/dole a (ľavá ruka) vyrovnanie oblúka – pozri rolledFix
          const fx = this.screenFlipX ? -1 : 1, fy = this.screenFlipY ? -1 : 1;
          const f = rolledFix(this.screenFlipX ? 'right' : 'left');
          const x = fx * nx, y = fy * ny; // súradnice obrazovky (x doprava, y dole)
          nx = fx * (x + f.sx * y + f.qx * y * y);
          ny = fy * (y * (y < 0 ? f.up : f.down) + f.sy * x + f.qy * x * x);
        }
        if (builtin) {
          const fx = this.screenFlipX ? -1 : 1, fy = this.screenFlipY ? -1 : 1;
          const sx0 = fx * nx, sy0 = fy * ny; // súradnice obrazovky (x doprava, y dole)
          const tg = this.rolledTune;
          if (tg.m) {
            // čisto lineárna korekcia (matica 2x2 v súradniciach obrazovky): nezávisí od toho, kde sa nula vynulovala, a zachová kruh ako kruh
            nx = fx * (tg.m[0] * sx0 + tg.m[1] * sy0);
            ny = fy * (tg.m[2] * sx0 + tg.m[3] * sy0);
          } else {
          // zosilnenie vpravo/vľavo plynule cez nulu (bez hrany): zápästie má v otočenej polohe na jednu stranu menší dosah
          const sxg = sx0 + ((tg.right ?? 1) - 1) * smoothPos(sx0) - ((tg.left ?? 1) - 1) * smoothPos(-sx0);
          nx = fx * (sxg + (this.autoAxes && autoAxesShared[this.autoHand()] ? 0 : rolledShearVert()) * sy0); // s naučenými osami sa perekos rieši osami
          const t = this.rolledTune;
          if (t.shear !== 0) nx = fx * (fx * nx + t.shear * sy0);
          ny = fy * ((sy0 - rolledShearRight() * smoothPos(sx0)) * (sy0 > 0 ? t.down : t.up)); // oblúk zápästia je jednostranný (len doprava): lineárne naučené osi ho nevedia nahradiť, preto platí vždy
          }
        }
      } else {
      // To find tilt, rotate the world "up" vector by the INVERSE of device orientation
      // This tells us which way "up" points in the device's local frame
      const qInv = quatConjugate(q);
      const worldUp: Vec3 = [0, 0, 1]; // world frame: Z is up
      const deviceUp = rotateVecByQuat(qInv, worldUp);
      let tiltX = deviceUp[1]; // horizontal
      let tiltY = deviceUp[0]; // vertical
      if (this.angleTilt) {
        const sgn = q.w < 0 ? -1 : 1; // q a -q sú to isté otočenie
        const vx = sgn * q.x, vy = sgn * q.y, vz = sgn * q.z;
        const vn = Math.hypot(vx, vy, vz);
        if (vn > 1e-6) {
          const ang = 2 * Math.atan2(vn, sgn * q.w); // rad, 0..π
          tiltX = (vx / vn) * ang;
          tiltY = -(vy / vn) * ang;
        } else {
          tiltX = 0; tiltY = 0;
        }
      }
      
      // deviceUp now shows where world-up points in device coordinates
      // If device tilts right, deviceUp.y becomes negative (up is to the left in device frame)
      // If device tilts forward, deviceUp.x becomes negative (up is behind in device frame)
      
  if (this.linearTilt) {
    // Vektor náklonu (X,Y) sa škáluje ako celok: smer sa zachová (aj diagonálny), obmedzuje sa len dĺžka
    const vx = tiltX / this.tiltClamp;
    const vy = tiltY / this.tiltClamp;
    const mag = Math.hypot(vx, vy);
    const dzr = this.tiltDeadzone / this.tiltClamp;
    if (mag > dzr) {
      const k = Math.min(this.tiltMax, (mag - dzr) / (1 - dzr)) / mag;
      nx = vx * k * precision;
      ny = vy * k * precision;
    }
  } else {
  // Apply small deadzone to suppress noise
  const dz = this.tiltDeadzone;
  const upX = Math.abs(tiltX) < dz ? 0 : tiltX; // horizontal
  const upY = Math.abs(tiltY) < dz ? 0 : tiltY; // vertical

  // Clamp and shape: scale by tiltClamp (smaller -> more sensitive), then tanh with tiltGain
  const sx = upX / this.tiltClamp;
  const sy = upY / this.tiltClamp;
  const shapedX = Math.tanh(this.tiltGain * sx);
  const shapedY = Math.tanh(this.tiltGain * sy);

  nx = shapedX * precision;
  ny = shapedY * precision;
  }
      }
    } else {
      // Fallback: use pitch/roll (Euler-based) if no quat
      const pitch = Math.abs(this.fPitch - this.pitchOffset) < this.deadzoneDeg ? 0 : this.fPitch - this.pitchOffset;
      const roll = Math.abs(this.fRoll - this.rollOffset) < this.deadzoneDeg ? 0 : this.fRoll - this.rollOffset;

      // Lineárne (predtým tretia mocnina: náklon 10° dal len ~6 % pohybu, takže rukavica bez kvaterniónu kurzorom takmer nehýbala)
      const normTilt = (v: number) => Math.max(-1, Math.min(1, v / this.maxTiltDeg));

      nx = normTilt(roll) * precision;
      ny = normTilt(pitch) * precision;
    }

    if (legacyCorr && this.tiltRotationDeg !== 0 && imu.quat && imu.quat.w !== undefined) {
      const a = (this.tiltRotationDeg * Math.PI) / 180;
      const rx = nx * Math.cos(a) - ny * Math.sin(a);
      const ry = nx * Math.sin(a) + ny * Math.cos(a);
      nx = rx; ny = ry;
    }
    const asym = this.gainRight !== 1 || this.gainLeft !== 1 || this.gainUp !== 1 || this.gainDown !== 1;
    if (legacyCorr && (this.shearUp !== 0 || this.shearRight !== 0 || asym) && imu.quat && imu.quat.w !== undefined) {
      const fx = this.screenFlipX ? -1 : 1, fy = this.screenFlipY ? -1 : 1;
      const sx0 = fx * nx, sy0 = fy * ny; // súradnice obrazovky (x doprava, y dole)
      let sx = sx0 + this.shearUp * Math.min(sy0, 0);
      let sy = sy0 - this.shearRight * Math.max(sx0, 0);
      sx *= sx > 0 ? this.gainRight : this.gainLeft;
      sy *= sy > 0 ? this.gainDown : this.gainUp;
      nx = fx * sx;
      ny = fy * sy;
    }

    if (this.autoReach && imu.quat && imu.quat.w !== undefined) {
      const fx = this.screenFlipX ? -1 : 1, fy = this.screenFlipY ? -1 : 1;
      const sx0 = fx * nx, sy0 = fy * ny; // súradnice obrazovky (x doprava, y dole), po korekciách osí a pred zosilnením polohy
      const g = this.reachStep(sx0, sy0, !this.gripActive);
      nx = fx * sx0 * (sx0 > 0 ? g[0] : g[1]);
      ny = fy * sy0 * (sy0 > 0 ? g[3] : g[2]);
    }

    if (this.responseCurve > 0) {
      const m = Math.min(1, Math.hypot(nx, ny));
      if (m > 1e-6) {
        const c = this.responseCurve;
        const k = (m * (1 - c + c * m)) / m;
        nx *= k; ny *= k;
      }
    }
    nx *= this.posGain;
    ny *= this.posGain;

    // Smoothly move pos towards target normalized tilt
    if (this.oneEuro) {
      this.euroX.minCutoff = this.euroY.minCutoff = this.euroMinCutoff;
      this.euroX.beta = this.euroY.beta = this.euroBeta;
      this.posX = this.euroX.filter(nx, dtSec);
      this.posY = this.euroY.filter(ny, dtSec);
    } else {
      this.posX = ema(this.posX, nx, this.posAlpha);
      this.posY = ema(this.posY, ny, this.posAlpha);
    }
    this.posX = Math.max(-this.posLimit, Math.min(this.posLimit, this.posX));
    this.posY = Math.max(-this.posLimit, Math.min(this.posLimit, this.posY));

    // === Aktualizuj hysteréziu gyroskopu s časovou podmienkou ===
    // Gyroskop musí byť pod thresholdom aspoň gyroReleaseTimeMs pred ďalšou akciou
    if (Math.abs(this.fGyroZ) < this.gyroReleaseThreshold) {
      // Začalo uvoľňovanie - zapiš čas ak ešte nebol
      if (this.gyroZReleasedAt === 0) {
        this.gyroZReleasedAt = t;
      }
      // Skontroluj či už prešiel dostatočne dlhý čas
      if (t - this.gyroZReleasedAt >= this.gyroReleaseTimeMs) {
        this.gyroZWasReleased = true;
      }
    } else {
      // Gyroskop je nad thresholdom - resetuj čas
      this.gyroZReleasedAt = 0;
    }
    
    if (Math.abs(this.fGyroX) < this.gyroReleaseThreshold) {
      if (this.gyroXReleasedAt === 0) {
        this.gyroXReleasedAt = t;
      }
      if (t - this.gyroXReleasedAt >= this.gyroReleaseTimeMs) {
        this.gyroXWasReleased = true;
      }
    } else {
      this.gyroXReleasedAt = 0;
    }
    
    // Gyro Y hysterézia (pre prepínanie blokov)
    if (Math.abs(this.fGyroY) < this.gyroReleaseThreshold) {
      if (this.gyroYReleasedAt === 0) {
        this.gyroYReleasedAt = t;
      }
      if (t - this.gyroYReleasedAt >= this.gyroReleaseTimeMs) {
        this.gyroYWasReleased = true;
      }
    } else {
      this.gyroYReleasedAt = 0;
    }

    let gesture: string | null = null;
    if (t - this.lastGestureTs > this.gestureCooldownMs) {
      if (hpX > 0.9) { gesture = 'flick-right'; this.lastGestureTs = t; }
      else if (hpX < -0.9) { gesture = 'flick-left'; this.lastGestureTs = t; }
      else if (hpY > 1.0) { gesture = 'flick-up'; this.lastGestureTs = t; }
      else if (hpY < -1.0) { gesture = 'flick-down'; this.lastGestureTs = t; }
    }

    // === Plynulá interpolácia grid pozície s hysteréziou ===
    const rawGridX = ((this.posX * 0.5) + 0.5) * (this.gridSize - 1);
    const rawGridY = ((this.posY * 0.5) + 0.5) * (this.gridSize - 1);
    
    this.targetGridX = Math.max(0, Math.min(this.gridSize - 1, rawGridX));
    this.targetGridY = Math.max(0, Math.min(this.gridSize - 1, rawGridY));
    
    // Plynulý prechod k cieľovej pozícii pomocou EMA
    if (this.oneEuro) {
      this.smoothGridX = this.targetGridX; // vyhladenie už urobil One Euro filter
      this.smoothGridY = this.targetGridY;
    } else {
      this.smoothGridX = ema(this.smoothGridX, this.targetGridX, this.gridSmoothAlpha);
      this.smoothGridY = ema(this.smoothGridY, this.targetGridY, this.gridSmoothAlpha);
    }
    
    // Hysterézia: bunka sa zmení až keď vyhladená poloha prejde za hranicu o `cellHysteresis`
    // (0.5 = hranica susednej bunky + rezerva), takže chvenie na hranici bunky nič neprepína.
    let gx = this.lastEmittedGridX;
    let gy = this.lastEmittedGridY;

    if (this.lastEmittedGridX < 0) {
      gx = Math.round(this.smoothGridX);
      gy = Math.round(this.smoothGridY);
    } else {
      const limit = 0.5 + this.cellHysteresis;
      if (Math.abs(this.smoothGridX - gx) > limit) gx = Math.round(this.smoothGridX);
      if (Math.abs(this.smoothGridY - gy) > limit) gy = Math.round(this.smoothGridY);
    }

    gx = Math.max(0, Math.min(this.gridSize - 1, gx));
    gy = Math.max(0, Math.min(this.gridSize - 1, gy));
    this.lastEmittedGridX = gx;
    this.lastEmittedGridY = gy;

    return {
      posNorm: { x: this.posX, y: this.posY },
      grid: { x: gx, y: gy },
      smoothGrid: { x: this.smoothGridX, y: this.smoothGridY },
      grip: this.gripActive,
      precision,
      rolled: this.isRolled,
      rv: this.lastRv,
      restRollDeg: this.restRollDeg,
      profileActive: !!this.activeProfile,
      gesture,
      rotateGesture: Math.abs(this.fGyroZ) > 150 ? (this.fGyroZ > 0 ? 'rotate-cw' : 'rotate-ccw') : null,
      // expose smoothed gyro rates for external mapping (deg/s)
      gyro: { x: this.fGyroX, y: this.fGyroY, z: this.fGyroZ },
      /** gyro tejto vzorky bez vyhladenia (°/s), v konvencii pravej rukavice (pozri handGyro) */
      gyroRaw: gyroNow,
      // === Nové: Flagy pre hysteréziu gyroskopu ===
      gyroZWasReleased: this.gyroZWasReleased,
      gyroXWasReleased: this.gyroXWasReleased,
      gyroYWasReleased: this.gyroYWasReleased,
      snap: this.gripActive ? { snapX: gx, snapY: gy } : null,
    };
  }

  // === Metódy na označenie, že gesto bolo vykonané ===
  public consumeGyroZ() {
    this.gyroZWasReleased = false;
  }
  
  public consumeGyroX() {
    this.gyroXWasReleased = false;
  }
  
  public consumeGyroY() {
    this.gyroYWasReleased = false;
  }

  // === Reset pozície (volať pri zmene levelu) ===
  public resetPosition(gridX?: number, gridY?: number) {
    const x = gridX ?? (this.gridSize - 1) / 2;
    const y = gridY ?? (this.gridSize - 1) / 2;
    this.smoothGridX = x;
    this.smoothGridY = y;
    this.targetGridX = x;
    this.targetGridY = y;
    this.lastEmittedGridX = Math.round(x);
    this.lastEmittedGridY = Math.round(y);
  }

  public calibrateZero(pitchDeg: number, rollDeg: number) {
    this.fPitch = pitchDeg;
    this.fRoll = rollDeg;
  }
}

export default SingleIMUController;
