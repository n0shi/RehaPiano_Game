// UNIT: stisk ruky z tenzometrov (utils/fingerCalibration.ts). Prečo: pri ľavej rukavici ohnuté zápästie drží tenzometre vysoko aj po
// otvorení ruky – stisk ostal "zaseknutý". Uvoľnenie sa preto pozná aj podľa rýchleho poklesu sily; pomalé povolenie stisk nezruší.
import { describe, it, expect, beforeEach } from 'vitest';
import { installMemoryStorage } from '../../__tests__/helpers/memoryStorage';
import { computeFingerCal, saveFingerCal, detectFingers, clearFingerCal } from '../fingerCalibration';

const N = 200;
const rows = (v: number) => Array.from({ length: N }, (_, k) => Array(5).fill(v + ((k % 7) - 3) * 10));
const adc = (v: number) => [0, v, v, v, v, v];

beforeEach(() => {
  installMemoryStorage();
  clearFingerCal();
  // pokoj 0, krúženie zápästím do 800 (40 % stisku), stisk 2000
  saveFingerCal('left', computeFingerCal(rows(0), rows(800), rows(2000)));
});

/** Stisk na úrovni `from`, potom prechod na `to` za `ms`; vráti stav stisku na konci. */
function squeezeThen(from: number, to: number, ms: number) {
  let t = 0, st = detectFingers(adc(from), 'left', {}, t);
  for (; t < 500; t += 8) st = detectFingers(adc(from), 'left', {}, t);
  expect(st.grip).toBe(true);
  for (let k = 0; k <= ms; k += 8) st = detectFingers(adc(from + ((to - from) * k) / Math.max(1, ms)), 'left', {}, t + k);
  for (let k = 0; k < 300; k += 8) st = detectFingers(adc(to), 'left', {}, t + ms + k);
  return st;
}

describe('uvoľnenie stisku', () => {
  it('otvorenie ruky, keď zápästie drží tenzometre nad prahom uvoľnenia: stisk sa uvoľní', () => {
    // 900 je nad prahom uvoľnenia (prst by ostal "stlačený"), ale je to rýchly pokles z 2000 = otvorená ruka
    expect(squeezeThen(2000, 900, 150).grip).toBe(false);
  });

  it('pomalé povolenie stisku (silno, potom pohodlne) stisk nezruší', () => {
    expect(squeezeThen(2000, 1300, 2000).grip).toBe(true);
  });

  it('po uvoľnení poklesom sa stisk sám znova nezapne; nový stisk (nárast sily) áno', () => {
    expect(squeezeThen(2000, 1150, 150).grip).toBe(false); // prsty ostávajú nad prahom zopnutia (ohnuté zápästie)
    let s2 = detectFingers(adc(1150), 'left', {}, 20000);
    for (let k = 0; k < 500; k += 8) s2 = detectFingers(adc(1150), 'left', {}, 20000 + k);
    expect(s2.grip).toBe(false);
    for (let k = 0; k < 200; k += 8) s2 = detectFingers(adc(2000), 'left', {}, 21000 + k);
    expect(s2.grip).toBe(true);
  });
});
