import { it } from 'vitest';
import { installMemoryStorage } from './src/__tests__/helpers/memoryStorage';
import SingleIMUController from './src/utils/imuController';
import { applyCursorModel } from './src/utils/cursorModel';

type Q = { w: number; x: number; y: number; z: number };
const mul = (a: Q, b: Q): Q => ({
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
});
const axisAngle = (ax: number[], deg: number): Q => { const h = (deg * Math.PI) / 360, s = Math.sin(h); return { w: Math.cos(h), x: ax[0] * s, y: ax[1] * s, z: ax[2] * s }; };
const REST: Q = { w: -0.00079345703125, x: -0.344482421875, y: -0.69818115234375, z: -0.6275634765625 };
const imuOf = (q: Q) => ({ quatW: q.w, quatX: q.x, quatY: q.y, quatZ: q.z, gyroX: 0, gyroY: 0, gyroZ: 0 });

it('probe', () => {
  installMemoryStorage();
  for (const model of ['legacy', 'axes3d', 'gravity'] as const) for (const [name, ax] of [['eH', [-0.567, -0.81, 0.151]], ['eV', [0.806, -0.473, 0.357]], ['x', [1, 0, 0]], ['y', [0, 1, 0]], ['z', [0, 0, 1]]] as const) {
    const c = new SingleIMUController();
    c.gyroDivisor = 1; c.linearTilt = true; c.angleTilt = true; c.precisionScale = 1; c.tiltMax = 4; c.posLimit = 4;
    applyCursorModel(c, model);
    c.oneEuro = false; c.posAlpha = 0.45; c.tiltDeadzone = 0; c.autoReach = false; c.autoAxes = false;
    c.recenter(imuOf(REST));
    let t = 0; const line: string[] = [];
    const run = (deg: number, n: number) => { let o: any; for (let i = 0; i < n; i++) { t += 8; o = c.update({ imu: imuOf(mul(REST, axisAngle(ax as any, deg))), adc: [0, 0, 0, 0, 0, 0], ts: t, fingers: { count: 0 } } as any, 0.008); } return o; };
    for (const d of [0, 10, 20, 0, -20, 0]) { const o = run(d, 200); line.push(`${d}: (${o.posNorm.x.toFixed(3)}, ${o.posNorm.y.toFixed(3)}) g(${o.grid.x},${o.grid.y}) r${o.rolled ? 1 : 0}`); }
    console.log(model, name, line.join(' | '), 'recenters', c.recenterSeq);
  }
});
