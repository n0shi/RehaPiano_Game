// UNIT: tlmenie trasu kurzora (utils/tremorFilter.ts). Prečo: tras ruky (4–14 Hz) sa má na kurzore stratiť, ale zámerný pohyb
// (pod 2 Hz) nesmie zaostávať a kurzor po skoku (nový nulový bod) nesmie "dobiehať".
import { describe, it, expect, beforeEach } from 'vitest';
import { installMemoryStorage } from '../../__tests__/helpers/memoryStorage';
import { TremorFilter, CURSOR_TREMOR, cursorTremorConfig } from '../tremorFilter';

const DT = 0.008;
const rms = (a: number[]) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);

beforeEach(() => installMemoryStorage());

describe('TremorFilter', () => {
  it('ruka v pokoji s trasom 8 Hz: chvenie kurzora klesne aspoň 3×', () => {
    const f = new TremorFilter(CURSOR_TREMOR);
    f.reset({ x: 0, y: 0 });
    const out: number[] = [];
    for (let i = 0; i < 1000; i++) {
      const t = i * DT, v = 0.01 * Math.sin(2 * Math.PI * 8 * t);
      const q = f.filter({ x: v, y: 0.5 * v }, DT);
      if (i > 200) out.push(Math.hypot(q.x, q.y));
    }
    expect(rms(out)).toBeLessThan((0.01 * Math.hypot(1, 0.5)) / Math.SQRT2 / 3);
  });

  it('zámerný pohyb cez polovicu poľa: kurzor dôjde do cieľa a zaostáva len málo', () => {
    const f = new TremorFilter(CURSOR_TREMOR);
    f.reset({ x: 0, y: 0 });
    let q = { x: 0, y: 0 }, maxLag = 0;
    for (let i = 0; i <= 62; i++) { // 0,5 s, rýchlosť 2 jednotky/s
      const x = Math.min(1, i * DT * 2);
      q = f.filter({ x, y: 0 }, DT);
      maxLag = Math.max(maxLag, x - q.x);
    }
    expect(maxLag).toBeLessThan(0.12); // < ~1 bunka Pentomina počas rýchleho presunu
    for (let i = 0; i < 60; i++) q = f.filter({ x: 1, y: 0 }, DT);
    expect(q.x).toBeGreaterThan(0.99);
  });

  it('reset: kurzor skočí bez dobiehania', () => {
    const f = new TremorFilter(CURSOR_TREMOR);
    f.filter({ x: 0, y: 0 }, DT);
    f.reset({ x: 0.7, y: -0.3 });
    expect(f.filter({ x: 0.7, y: -0.3 }, DT)).toEqual({ x: 0.7, y: -0.3 });
  });

  it('jednotka vstupu (px): rovnaké správanie ako v jednotkách polohy', () => {
    const a = new TremorFilter(CURSOR_TREMOR), b = new TremorFilter(CURSOR_TREMOR, 540);
    a.reset({ x: 0, y: 0 }); b.reset({ x: 0, y: 0 });
    for (let i = 0; i < 100; i++) {
      const v = Math.sin(i / 7) * 0.3;
      const p = a.filter({ x: v, y: 0 }, DT), q = b.filter({ x: v * 540, y: 0 }, DT);
      expect(q.x / 540).toBeCloseTo(p.x, 9);
    }
  });

  it('doladenie v localStorage a vypnutie (off)', () => {
    localStorage.setItem('rehapiano.tremor', '{"beta":2,"minCutoff":0.7,"bad":5}');
    expect(cursorTremorConfig()).toEqual({ ...CURSOR_TREMOR, beta: 2, minCutoff: 0.7 });
    localStorage.setItem('rehapiano.tremor', 'off');
    const f = new TremorFilter(cursorTremorConfig());
    f.filter({ x: 0, y: 0 }, DT);
    expect(f.filter({ x: 0.4, y: 0.1 }, DT)).toEqual({ x: 0.4, y: 0.1 });
  });
});
