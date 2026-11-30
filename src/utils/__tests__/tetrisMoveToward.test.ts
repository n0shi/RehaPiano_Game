// Tetris: presun bloku rukou ide k cieľu po bunkách (Tetris.moveToward). Prečo: predtým sa blok preniesol priamo na cieľovú
// bunku a kontrolovala sa len tá, takže pri rýchlom pohybe ruky "preskočil" cez stĺpec uložených blokov.
import { describe, it, expect } from 'vitest';
import { Tetris } from '../../components/tetris/game/Tetris';
import { Piece } from '../../components/tetris/game/Piece';
import { COLS, ROWS } from '../../components/tetris/game/constants';

const fresh = () => {
  const t = new Tetris(['#000']);
  const p = new Piece('O');
  p.x = 0; p.y = 5;
  t.active = p;
  return t;
};

describe('Tetris.moveToward', () => {
  it('dôjde na voľný cieľ', () => {
    const t = fresh();
    t.moveToward(4, 9);
    expect(t.active!.x).toBe(4);
    expect(t.active!.y).toBe(9);
  });

  it('nepreskočí cez stĺpec uložených blokov', () => {
    const t = fresh();
    for (let y = 0; y < ROWS; y++) t.board[y][5] = '#f00'; // stena v stĺpci 5 cez celú výšku
    const startX = t.active!.x;
    t.moveToward(COLS - 3, 5);
    const xs = t.active!.blocks.map(([x]) => x);
    expect(Math.max(...xs)).toBeLessThan(5);
    expect(t.active!.x).toBeGreaterThan(startX); // došiel až k stene
  });

  it('pri prekážke v jednej osi pokračuje v druhej', () => {
    const t = fresh();
    for (let y = 0; y < ROWS; y++) t.board[y][4] = '#f00';
    t.moveToward(8, 12);
    expect(t.active!.y).toBe(12);
  });
});

// Presun rukou mapuje kurzor na ľavý horný okraj bloku (Tetris.moveEdgeToward). Prečo: cieľom bol počiatok tvaru, kurzor nejde pod
// bunku 0 a zvislé I (bunky v x+2) či T/L/J/S/Z po otočení (x+1) sa tak k ľavej stene nedostali; po otočení pri stene blok odskočil.
describe('Tetris.moveEdgeToward (ľavá stena)', () => {
  const at = (kind: string, rot: number, x: number) => {
    const t = new Tetris(['#000']);
    const p = new Piece(kind);
    p.rot = rot; p.x = x; p.y = 5;
    t.active = p;
    return t;
  };
  const left = (t: Tetris) => Math.min(...t.active!.blocks.map(([x]) => x));

  it.each([['I', 1], ['T', 1], ['L', 1], ['J', 1], ['S', 1], ['Z', 1]])('%s rot%i dôjde až k ľavej stene', (kind, rot) => {
    const t = at(kind as string, rot as number, 4);
    t.moveEdgeToward(0, t.activeEdge!.y);
    expect(left(t)).toBe(0);
  });

  it('otočenie pri ľavej stene: blok ostane pri stene (kurzor stále na bunke 0)', () => {
    for (const kind of ['I', 'T', 'L', 'J', 'S', 'Z']) {
      const t = at(kind, 0, 0);
      expect(left(t)).toBe(0);
      for (let i = 0; i < 4; i++) {
        expect(t.rotate()).toBe(true);
        t.moveEdgeToward(0, t.activeEdge!.y); // ďalšia vzorka rukavice s kurzorom pri ľavom okraji
        expect(left(t)).toBe(0);
      }
    }
  });

  it('pravá stena sa nezhorší: okraj bloku dôjde k stene', () => {
    const t = at('I', 1, 0);
    t.moveEdgeToward(COLS - 1, t.activeEdge!.y);
    expect(Math.max(...t.active!.blocks.map(([x]) => x))).toBe(COLS - 1);
  });
});
