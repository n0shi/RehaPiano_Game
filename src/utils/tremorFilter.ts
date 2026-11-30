// Tlmenie trasu ruky pre kurzor (Pentomino, Tetris, presúvanie blokov, menu, skúška kreslenia). Bez Reactu a DOM.
//
// Prečo: na záznamoch (tools/recordings/pose_*) je v pokoji 60–90 % pohybu ruky v pásme 4–14 Hz (tras), pri zámernom pohybe 84–98 %
// pod 2 Hz. Pôvodné vyhladenie kurzora (EMA v kontroléri + EMA kurzora) prepúšťalo zhruba do 12 Hz, teda tras skoro celý.
//
// Princíp (One Euro filter vo dvoch rozmeroch): dolná priepusť, ktorej medzná frekvencia rastie s rýchlosťou ruky. Keď ruka stojí alebo
// sa hýbe pomaly (presné dosadenie bloku, pomalé kreslenie), filter tlmí silno (minCutoff); pri rýchlom zámernom pohybe sa otvorí
// a kurzor ide za rukou bez oneskorenia (beta). Rýchlosť sa počíta ako vektor vyhladený na dCutoff: tras kmitá sem a tam, takže sa
// vo vyhladenej rýchlosti vyruší a filter neotvorí – na rozdiel od veľkosti rýchlosti (alebo filtra po osiach), ktorú tras zdvihne.
// Parametre sú vyladené prehratím záznamov (tools/tremor_eval.ts).

export type TremorConfig = {
  minCutoff: number; // Hz: medzná frekvencia, keď ruka stojí
  beta: number;      // o koľko Hz rastie medzná frekvencia na 1 jednotku rýchlosti (jednotka polohy za sekundu)
  dCutoff: number;   // Hz: vyhladenie odhadu rýchlosti
  maxCutoff?: number; // Hz: horná hranica (pri veľmi rýchlom pohybe)
};

/**
 * Spoločné nastavenie pre kurzor v jednotkách polohy -1..1 (polovica poľa/obrazovky = 1). Vybrané prehratím troch záznamov
 * (tools/tremor_eval.sh) s pridaným trasom 8 px (5 + 9 Hz): chvenie v pokoji 3,8 -> 1,4 px, pri pohybe 5,1 -> 4,1 px, oneskorenie
 * +10 ms (3 -> 13 ms). Silnejšie (beta 10) tlmí v pokoji menej (1,95 px) pri takmer rovnakom oneskorení; minCutoff 0,5–2 mení málo.
 */
export const CURSOR_TREMOR: TremorConfig = { minCutoff: 1.0, beta: 3, dCutoff: 1.0, maxCutoff: 12 };

/**
 * Nastavenie kurzora s doladením bez prebuildu (pre človeka, ktorý sa trasie viac alebo menej):
 *   localStorage.setItem('rehapiano.tremor', '{"beta":2,"minCutoff":0.7}')   a obnoviť stránku   (silnejšie tlmenie = menšie čísla)
 *   localStorage.setItem('rehapiano.tremor', 'off')                           (bez tlmenia)
 */
export function cursorTremorConfig(): TremorConfig | null {
  try {
    const raw = localStorage.getItem('rehapiano.tremor');
    if (raw === 'off') return null;
    if (raw) {
      const o = JSON.parse(raw);
      const cfg = { ...CURSOR_TREMOR };
      for (const k of ['minCutoff', 'beta', 'dCutoff', 'maxCutoff'] as const) if (Number.isFinite(o?.[k]) && o[k] > 0) cfg[k] = o[k];
      return cfg;
    }
  } catch { /* bez localStorage platí predvolené */ }
  return CURSOR_TREMOR;
}

const alpha = (cutoff: number, dt: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));

export class TremorFilter {
  private x: number | null = null;
  private y = 0;
  private vx = 0;
  private vy = 0;
  /**
   * @param cfg parametre filtra
   * @param unit koľko jednotiek vstupu je 1 jednotka polohy (kreslenie v px: polovica plátna), aby rovnaké nastavenie platilo všade
   */
  constructor(public cfg: TremorConfig | null = CURSOR_TREMOR, public unit = 1) {}

  /** Skok na polohu bez vyhladenia (nový nulový bod, zmrazenie kurzora, nový level). */
  reset(p?: { x: number; y: number } | null) {
    if (p) { this.x = p.x; this.y = p.y; } else this.x = null;
    this.vx = 0; this.vy = 0;
  }

  /** Aktuálna medzná frekvencia (Hz) – na ladenie. */
  cutoff(): number {
    if (!this.cfg) return Infinity;
    const { minCutoff, beta, maxCutoff } = this.cfg;
    const c = minCutoff + beta * Math.hypot(this.vx, this.vy);
    return maxCutoff ? Math.min(maxCutoff, c) : c;
  }

  filter(p: { x: number; y: number }, dtSec: number): { x: number; y: number } {
    if (this.x === null || !this.cfg) { this.x = p.x; this.y = p.y; return { x: p.x, y: p.y }; } // 'off': bez tlmenia
    const dt = Math.max(0.001, Math.min(0.1, dtSec));
    const ad = alpha(this.cfg.dCutoff, dt);
    // rýchlosť z rozdielu vstupu a doterajšieho výstupu (ako v One Euro), v jednotkách polohy za sekundu
    this.vx += ad * ((p.x - this.x) / this.unit / dt - this.vx);
    this.vy += ad * ((p.y - this.y) / this.unit / dt - this.vy);
    const a = alpha(this.cutoff(), dt);
    this.x += a * (p.x - this.x);
    this.y += a * (p.y - this.y);
    return { x: this.x, y: this.y };
  }
}
