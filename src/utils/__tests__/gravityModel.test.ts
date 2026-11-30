// UNIT: model kurzora 'gravity' (utils/imuController.ts). Prečo: ruka sa počas hry otáča okolo predlaktia (zvyčajná poloha <-> "pohár")
// a nulový bod sa pri tom často neobnoví. Smery kurzora preto nesmú závisieť od toho, v akej polohe ruky sa nula nastavila.
import { describe, it, expect, beforeEach } from 'vitest';
import { installMemoryStorage } from '../../__tests__/helpers/memoryStorage';
import SingleIMUController, { FOREARM_AXIS } from '../imuController';
import { applyCursorModel } from '../cursorModel';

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
// zvyčajná poloha pravej rukavice (zo záznamu)
const REST: Q = { w: -0.00079345703125, x: -0.344482421875, y: -0.69818115234375, z: -0.6275634765625 };
const rot = (v: number[], q: Q) => { const r = mul(mul(q, { w: 0, x: v[0], y: v[1], z: v[2] }), { w: q.w, x: -q.x, y: -q.y, z: -q.z }); return [r.x, r.y, r.z]; };

function ctrl() {
  const c = new SingleIMUController();
  c.gyroDivisor = 1; c.linearTilt = true; c.angleTilt = true; c.precisionScale = 1; c.tiltMax = 4; c.posLimit = 4;
  c.tiltDeadzone = 0; c.posAlpha = 1; c.freezePose = true; // bez vyhladenia a bez automatického vynulovania
  applyCursorModel(c, 'gravity');
  return c;
}
/** Výstup kontroléra (súradnice obrazovky pravej ruky) pre otočenie ruky `q`. */
function pos(c: SingleIMUController, q: Q) {
  let o: any;
  for (let i = 0; i < 3; i++) o = c.update({ imu: imuOf(q), adc: [], fingers: { count: 0 } } as any, 0.008);
  return { x: -o.posNorm.x, y: o.posNorm.y };
}
const up = [0, 0, 1];
/** vodorovná os kolmá na predlaktie (vo svete) v polohe q */
const across = (q: Q) => { const f = rot(FOREARM_AXIS as unknown as number[], q); const h = [-f[1], f[0], 0]; return h; };

beforeEach(() => {
  installMemoryStorage();
  // tu sa testujú osi, nie zosilnenie otočenej polohy (rolledFix): to sa vypne
  localStorage.setItem('rehapiano.rolledFix', '{"left":{"up":1,"down":1,"sy":0},"right":{"up":1,"down":1}}');
});

describe('model gravity', () => {
  it('otočenie ruky okolo predlaktia kurzorom nehýbe', () => {
    const c = ctrl(); c.recenter(imuOf(REST));
    for (const deg of [30, 60, 90]) {
      const p = pos(c, mul(REST, axisAngle(FOREARM_AXIS, deg)));
      expect(Math.hypot(p.x, p.y)).toBeLessThan(1e-6);
    }
  });

  it('po otočení ruky o 90° bez nového nulového bodu idú smery rovnako ako s ním', () => {
    const rolled = mul(REST, axisAngle(FOREARM_AXIS, 90));
    const moves: Record<string, Q> = {
      vodorovne: axisAngle(up, 10),            // otočenie okolo zvislice
      zvislo: axisAngle(across(rolled), 10),   // okolo vodorovnej osi kolmej na predlaktie
    };
    for (const [name, m] of Object.entries(moves)) {
      const stale = ctrl(); stale.recenter(imuOf(REST));     // nula ostala v zvyčajnej polohe
      const fresh = ctrl(); fresh.recenter(imuOf(rolled));   // nula v otočenej polohe
      const a = pos(stale, mul(m, rolled)), b = pos(fresh, mul(m, rolled));
      expect(a.x, name).toBeCloseTo(b.x, 6);
      expect(a.y, name).toBeCloseTo(b.y, 6);
    }
  });

  it('vodorovný pohyb ide vodorovne a zvislý zvislo (aj v otočenej polohe)', () => {
    for (const base of [REST, mul(REST, axisAngle(FOREARM_AXIS, 90))]) {
      const c = ctrl(); c.recenter(imuOf(REST));
      const h = pos(c, mul(axisAngle(up, 10), base));
      const v = pos(c, mul(axisAngle(across(base), 10), base));
      expect(Math.abs(h.y)).toBeLessThan(0.02 * Math.abs(h.x));
      expect(Math.abs(v.x)).toBeLessThan(0.02 * Math.abs(v.y));
      expect(Math.abs(h.x)).toBeGreaterThan(0.1);
      expect(Math.abs(v.y)).toBeGreaterThan(0.1);
    }
  });
});
