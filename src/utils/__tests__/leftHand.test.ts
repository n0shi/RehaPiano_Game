// UNIT: ľavá rukavica (utils/imuController.ts, fingerCalibration.ts). Prečo: záznamy sú len z pravej rukavice a väčšina konštánt je
// nameraná na nej; ľavá je zrkadlová. Tieto testy strážia, že ľavá ruka nedostane osi/hranice pravej a že funguje aj tenzometer,
// ktorý pri stisku klesá.
import { describe, it, expect, beforeEach } from 'vitest';
import { installMemoryStorage } from '../../__tests__/helpers/memoryStorage';
import SingleIMUController, { LEFT_FOREARM_AXIS as FOREARM_AXIS } from '../imuController';
import { applyCursorModel } from '../cursorModel';
import { applyAxisCorr } from '../axisCalibration';
import { computeFingerCal, saveFingerCal, detectFingers, clearFingerCal } from '../fingerCalibration';

type Q = { w: number; x: number; y: number; z: number };
const mul = (a: Q, b: Q): Q => ({
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
});
const axisAngle = (ax: readonly number[], deg: number): Q => {
  const n = Math.hypot(ax[0], ax[1], ax[2]);
  const h = (deg * Math.PI) / 360, s = Math.sin(h) / n;
  return { w: Math.cos(h), x: ax[0] * s, y: ax[1] * s, z: ax[2] * s };
};
const imuOf = (q: Q) => ({ quatW: q.w, quatX: q.x, quatY: q.y, quatZ: q.z });
// Ľavá rukavica v zvyčajnej polohe: predlaktie (os Z senzora) vodorovne, "hore" v rovine X/Y senzora pod iným uhlom ako pri pravej
const REST_L: Q = mul(axisAngle([0, 1, 0], 90), axisAngle([0, 0, 1], -130));

function leftCtrl(model: 'gravity' | 'legacy' = 'gravity', ref: Q = REST_L) {
  const c = new SingleIMUController();
  c.gyroDivisor = 1; c.linearTilt = true; c.angleTilt = true; c.precisionScale = 1; c.tiltMax = 4; c.posLimit = 4;
  c.tiltDeadzone = 0; c.posAlpha = 1; c.freezePose = true;
  applyCursorModel(c, model);
  applyAxisCorr(c, 'left');
  c.calibrateNeutral(ref);
  return c;
}
/** Poloha na obrazovke pre ľavú ruku (zrkadlenie ako v gloveCursor: x, -y). */
function pos(c: SingleIMUController, q: Q) {
  let o: any;
  for (let i = 0; i < 3; i++) o = c.update({ imu: imuOf(q), adc: [], fingers: { count: 0 } } as any, 0.008);
  return { x: o.posNorm.x, y: -o.posNorm.y, out: o };
}

beforeEach(() => { installMemoryStorage(); clearFingerCal(); });

describe('ľavá ruka: pohyb (model gravity)', () => {
  it('kurzor sa hýbe vodorovne aj zvislo, smery sú správne', () => {
    const c = leftCtrl();
    const right = pos(c, mul(axisAngle([0, 0, 1], -10), REST_L)); // otočenie v smere hodín pri pohľade zhora = doprava
    expect(right.x).toBeGreaterThan(0.1);
    expect(Math.abs(right.y)).toBeLessThan(0.02);
    // "dole" podľa pôvodného mapovania ľavej ruky: otočenie okolo +Y senzora
    const down = pos(c, mul(REST_L, axisAngle([0, 1, 0], 10)));
    expect(down.y).toBeGreaterThan(0.1);
  });

  it('otočenie ruky okolo predlaktia kurzorom nehýbe a smery ostanú', () => {
    const c = leftCtrl();
    const rolled = mul(REST_L, axisAngle(FOREARM_AXIS, 90));
    expect(Math.hypot(pos(c, rolled).x, pos(c, rolled).y)).toBeLessThan(1e-6);
    const right = pos(c, mul(axisAngle([0, 0, 1], -10), rolled));
    expect(right.x).toBeGreaterThan(0.1);
    expect(Math.abs(right.y)).toBeLessThan(0.02);
  });

  it('ručné prepnutie smeru osi predlaktia otočí len hore/dole', () => {
    const c = leftCtrl();
    const q = mul(REST_L, axisAngle([0, 1, 0], 10));
    const before = pos(c, q).y;
    const sign = Math.sign((c['forearm']() as number[])[2]) * Math.sign(FOREARM_AXIS[2]); // smer určený z kalibrácie
    localStorage.setItem('rehapiano.leftForearmSign', sign > 0 ? '-1' : '1');               // ručne opačný
    const c2 = leftCtrl('gravity', { ...REST_L }); // nová kalibrácia (smer osi sa určuje pri kalibrácii)
    expect(Math.sign(pos(c2, q).y)).toBe(-Math.sign(before));
  });
});

describe('ľavá ruka: otočená poloha', () => {
  it('zvyčajná poloha z kalibrácie nie je "otočená" a otočenie o ~90° (oboma smermi) je', () => {
    const c = leftCtrl('legacy');
    c.freezePose = false;
    expect(pos(c, REST_L).out.rolled).toBe(false);
    for (const deg of [90, -90]) {
      const d = leftCtrl('legacy'); d.freezePose = false;
      const q = mul(REST_L, axisAngle(FOREARM_AXIS, deg));
      let o: any;
      for (let i = 0; i < 120; i++) o = d.update({ imu: imuOf(q), adc: [], fingers: { count: 0 } } as any, 0.008); // ~1 s v pokoji
      expect(o.rolled, `${deg}°`).toBe(true);
    }
  });
});

describe('ľavá ruka: gestá (gyro v konvencii pravej rukavice)', () => {
  it('otáčanie okolo predlaktia ide do gyro Z, náklon zápästia do uhlopriečky X/Y', () => {
    const c = leftCtrl();
    const F = c['forearm']() as number[];
    const twist = c.gyroOf({ ...imuOf(REST_L), gyroX: F[0] * 100, gyroY: F[1] * 100, gyroZ: F[2] * 100 });
    expect(twist.z).toBeCloseTo(100 * Math.hypot(F[0], F[1], F[2]), 6);
    expect(Math.hypot(twist.x, twist.y)).toBeLessThan(1e-6);
    // okolo vodorovnej osi naprieč predlaktím (hore × predlaktie, v súradniciach senzora) = náklon zápästia
    const cq = { w: REST_L.w, x: -REST_L.x, y: -REST_L.y, z: -REST_L.z };
    const r = mul(mul(cq, { w: 0, x: 0, y: 0, z: 1 }), REST_L);
    const up = [r.x, r.y, r.z];
    const hx = up[1] * F[2] - up[2] * F[1], hy = up[2] * F[0] - up[0] * F[2], hz = up[0] * F[1] - up[1] * F[0];
    const hn = Math.hypot(hx, hy, hz);
    const flex = c.gyroOf({ ...imuOf(REST_L), gyroX: (100 * hx) / hn, gyroY: (100 * hy) / hn, gyroZ: (100 * hz) / hn });
    expect(Math.abs(flex.z)).toBeLessThan(1e-6);
    expect(Math.abs((flex.y - flex.x) / Math.SQRT2)).toBeCloseTo(100, 3); // celé ide do osi prevratu
    expect(Math.abs((flex.x + flex.y) / Math.SQRT2)).toBeLessThan(1e-6);
  });
});

describe('ľavá ruka: tenzometre, ktoré pri stisku klesajú', () => {
  const N = 200;
  const rows = (v: number, jitter = 30) => Array.from({ length: N }, (_, k) => Array(5).fill(v + ((k % 7) - 3) * (jitter / 3)));
  it('kalibrácia aj rozpoznanie stisku fungujú rovnako ako pri rastúcom signáli', () => {
    saveFingerCal('left', computeFingerCal(rows(0), rows(-400, 300), rows(-3000), rows(-2500)));
    const adc = (v: number) => [0, v, v, v, v, v];
    let st = detectFingers(adc(0), 'left', {}, 0);
    expect(st.count).toBe(0);
    expect(st.grip).toBe(false);
    st = detectFingers(adc(-3000), 'left', {}, 10);
    expect(st.count).toBe(5);
    expect(st.grip).toBe(true);
    st = detectFingers(adc(-150), 'left', {}, 20);
    expect(st.grip).toBe(false);
    st = detectFingers(adc(600), 'left', {}, 30); // výchylka opačným smerom (pohyb zápästia) nie je stisk
    expect(st.count).toBe(0);
  });
});

describe('rukavica bez kvaterniónu', () => {
  it('náklon 10° pohne kurzorom zreteľne (predtým tretia mocnina: ~6 %)', () => {
    const c = new SingleIMUController();
    c.gyroDivisor = 1; c.posAlpha = 1;
    c.recenter({ pitch: 0, roll: 0, yaw: 0 });
    let o: any;
    for (let i = 0; i < 60; i++) o = c.update({ imu: { pitch: 10, roll: 0, yaw: 0 }, adc: [], fingers: { count: 0 } } as any, 0.008);
    expect(Math.abs(o.posNorm.y)).toBeGreaterThan(0.25);
  });
});

describe('otočená poloha (model gravity): zosilnenie hore/dole a sklon', () => {
  it('pohyb hore má väčšie zosilnenie ako dole a kurzor v nule neskočí', async () => {
    const { ROLLED_FIX } = await import('../imuController');
    expect(ROLLED_FIX.left.up).toBeGreaterThan(1);
    expect(ROLLED_FIX.left.down).toBeLessThan(1);
    expect(ROLLED_FIX.right.up).toBe(ROLLED_FIX.left.up);
    // ručné doladenie
    localStorage.setItem('rehapiano.rolledFix', '{"left":{"sy":0.3}}');
    const c = leftCtrl(); c.freezePose = false;
    const rolled = mul(REST_L, axisAngle(FOREARM_AXIS, 90));
    let o: any;
    for (let i = 0; i < 120; i++) o = c.update({ imu: imuOf(rolled), adc: [], fingers: { count: 0 } } as any, 0.008); // rozpozná otočenú polohu a vynuluje
    expect(o.rolled).toBe(true);
    expect(Math.hypot(o.posNorm.x, o.posNorm.y)).toBeLessThan(1e-6);
  });
});
