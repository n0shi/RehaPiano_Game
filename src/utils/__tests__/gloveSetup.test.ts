// UNIT: nastavenie kontrolérov rukavice – cache korekcie osí (utils/axisCalibration.ts) a tlmenie trasu pre obe ruky (utils/gloveCursor.ts).
// Prečo: applyAxisCorr beží pri každej vzorke, takže cache nesmie vrátiť starú korekciu; ľavá rukavica má vlastné osi a model pohybu,
// tlmenie trasu kurzora (utils/tremorFilter.ts) však musí dostať rovnako ako pravá.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { installMemoryStorage } from '../../__tests__/helpers/memoryStorage';
import { loadAxisCorr, saveAxisCorr, clearAxisCorr, DEFAULT_AXIS_CORR } from '../axisCalibration';
import { GloveCursor } from '../gloveCursor';
import { setUserScope } from '../userScope';

beforeEach(() => {
  installMemoryStorage();
  setUserScope(null);
});

describe('cache korekcie osí', () => {
  it('opakované čítanie nerobí JSON.parse, kým sa uložený text nezmení', () => {
    saveAxisCorr('right', { rot: 10, shearUp: 0, shearRight: 0 });
    loadAxisCorr('right');
    const spy = vi.spyOn(JSON, 'parse');
    for (let i = 0; i < 100; i++) loadAxisCorr('right');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('uloženie, zmazanie, iný používateľ aj ručná zmena v localStorage sa prejavia hneď', () => {
    expect(loadAxisCorr('right')).toEqual(DEFAULT_AXIS_CORR.right);
    saveAxisCorr('right', { rot: 10, shearUp: 0, shearRight: 0 });
    expect(loadAxisCorr('right').rot).toBe(10);
    setUserScope('u2');
    expect(loadAxisCorr('right')).toEqual(DEFAULT_AXIS_CORR.right);
    setUserScope(null);
    expect(loadAxisCorr('right').rot).toBe(10);
    localStorage.setItem('rehapiano.axisCalibration.v1', JSON.stringify({ right: { rot: 33, shearUp: 0, shearRight: 0 } }));
    expect(loadAxisCorr('right').rot).toBe(33);
    clearAxisCorr('right');
    expect(loadAxisCorr('right')).toEqual(DEFAULT_AXIS_CORR.right);
  });
});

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
// zvyčajná poloha rukavice: predlaktie vodorovne (ľavá ako v leftHand.test.ts, pravá zrkadlovo)
const REST: Record<'left' | 'right', Q> = {
  left: mul(axisAngle([0, 1, 0], 90), axisAngle([0, 0, 1], -130)),
  right: mul(axisAngle([0, 1, 0], 90), axisAngle([0, 0, 1], 50)),
};

/** RMS polohy kurzora (x), keď sa ruka v pokoji trasie 8 Hz okolo zvislice (±0,6°). */
function restJitter(hand: 'left' | 'right'): number {
  const g = new GloveCursor();
  g.ctrl.calibrateNeutral(REST[hand]);
  const xs: number[] = [];
  for (let i = 0; i < 1000; i++) {
    const q = mul(axisAngle([0, 0, 1], 0.6 * Math.sin(2 * Math.PI * 8 * i * 0.008)), REST[hand]);
    const st = g.step({
      sample: { imu: { quatW: q.w, quatX: q.x, quatY: q.y, quatZ: q.z }, adc: [], fingers: { count: 0 } } as any,
      hand, hold: false, dt: 0.008, now: i * 8,
    });
    if (i > 200) xs.push(st.position.x);
  }
  const m = xs.reduce((s, v) => s + v, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, v) => s + (v - m) ** 2, 0) / xs.length);
}

describe('tlmenie trasu: ľavá ruka rovnako ako pravá', () => {
  it('chvenie kurzora pri trase 8 Hz klesne aspoň 3× pre obe ruky', () => {
    for (const hand of ['left', 'right'] as const) {
      localStorage.setItem('rehapiano.tremor', 'off');
      const off = restJitter(hand);
      localStorage.removeItem('rehapiano.tremor');
      const on = restJitter(hand);
      expect(off, hand).toBeGreaterThan(0.002); // tras je na kurzore vidieť (test meria niečo)
      expect(on / off, hand).toBeLessThan(1 / 3);
    }
  });
});
