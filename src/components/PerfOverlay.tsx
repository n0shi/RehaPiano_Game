// Indikátor plynulosti pre testerov: FPS, čas snímky, dlhé úlohy a tok vzoriek z rukavice. Zapína/vypína sa klávesou F8
// (stav sa pamätá v prehliadači). Pomáha rozlíšiť, či "laguje" kreslenie (nízke FPS, dlhé snímky) alebo dáta z rukavice
// (málo vzoriek za sekundu, dlhé medzery medzi nimi). Posledný riadok ukazuje stav rukavice: ktorá ruka posiela dáta, koľko prstov
// je stlačených, či je stisk ruky zapnutý (trvalo zapnutý stisk zastaví kurzor) a či rukavica posiela kvaternión.
//
// Hodnoty sa zapisujú priamo do DOM (bez stavu Reactu), aby samotné meranie hru neprekresľovalo.
import { useEffect, useRef, useState } from 'react';

const STORAGE_KEY = 'rehapiano.perfOverlay';
const TOGGLE_KEY = 'F8';
const WINDOW_MS = 1000;     // FPS a časy snímok za poslednú sekundu
const LONG_FRAME_MS = 50;   // snímka dlhšia ako toto je viditeľné trhnutie (pri 60 Hz sú 3 snímky)
const LONG_WINDOW_MS = 10000;

function readEnabled(): boolean {
  try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch { return false; }
}

export function PerfOverlay() {
  const [enabled, setEnabled] = useState(readEnabled);
  const textRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== TOGGLE_KEY) return;
      e.preventDefault();
      setEnabled((v) => {
        try { localStorage.setItem(STORAGE_KEY, v ? '0' : '1'); } catch { /* ignore */ }
        return !v;
      });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const frames: number[] = [];   // časy začiatkov snímok
    const longFrames: number[] = [];
    const samples: number[] = [];  // časy príchodu vzoriek z rukavice (prehliadač)
    let maxGap = 0, lastSample = 0;
    const longTasks: number[] = [];
    let observer: PerformanceObserver | null = null;
    try {
      // dlhé úlohy hlavného vlákna (> 50 ms): počas nich prehliadač nekreslí ani nespracúva vzorky (Chrome/Edge)
      observer = new PerformanceObserver((list) => { for (const e of list.getEntries()) longTasks.push(e.startTime); });
      observer.observe({ type: 'longtask', buffered: false } as PerformanceObserverInit);
    } catch { observer = null; }

    let glove = { hand: '?', count: -1, grip: false, cal: false, quat: false };
    const onSample = (ev: Event) => {
      const d = (ev as CustomEvent).detail;
      if (d) {
        const f = d.fingers;
        glove = {
          hand: d.hand === 'left' ? 'ľavá' : d.hand === 'right' ? 'pravá' : '?',
          count: typeof f?.count === 'number' ? f.count : -1,
          grip: !!f?.grip,
          cal: !!f?.calibrated,
          quat: d.imu?.quatW !== undefined,
        };
      }
      const t = performance.now();
      if (lastSample) maxGap = Math.max(maxGap, t - lastSample);
      lastSample = t;
      samples.push(t);
    };
    window.addEventListener('imu-sample', onSample);

    let raf = 0, prev = 0, shownAt = 0, maxFrame = 0;
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      if (prev) {
        const d = t - prev;
        maxFrame = Math.max(maxFrame, d);
        if (d > LONG_FRAME_MS) longFrames.push(t);
      }
      prev = t;
      frames.push(t);
      while (frames.length && frames[0] < t - WINDOW_MS) frames.shift();
      while (samples.length && samples[0] < t - WINDOW_MS) samples.shift();
      while (longFrames.length && longFrames[0] < t - LONG_WINDOW_MS) longFrames.shift();
      while (longTasks.length && longTasks[0] < t - LONG_WINDOW_MS) longTasks.shift();
      if (t - shownAt < 250) return; // text sa obnoví 4× za sekundu
      shownAt = t;
      const n = frames.length;
      const avg = n > 1 ? (frames[n - 1] - frames[0]) / (n - 1) : 0;
      const el = textRef.current;
      if (el) {
        el.textContent =
          `FPS        ${n}\n` +
          `snímka     ${avg.toFixed(1)} ms (max ${maxFrame.toFixed(0)})\n` +
          `trhnutia   ${longFrames.length} / 10 s (> ${LONG_FRAME_MS} ms)\n` +
          (observer ? `dlhé úlohy ${longTasks.length} / 10 s\n` : '') +
          `rukavica   ${samples.length} vz./s (medzera max ${maxGap.toFixed(0)} ms)\n` +
          (samples.length
            ? `ruka       ${glove.hand} | prsty ${glove.count < 0 ? '?' : glove.count}/5 ${glove.cal ? '(kalibr.)' : '(pevný prah)'} | stisk ${glove.grip ? 'ÁNO' : 'nie'} | kvat. ${glove.quat ? 'áno' : 'NIE'}`
            : 'ruka       žiadne dáta');
        el.dataset.bad = n < 45 || maxFrame > 100 ? 'true' : 'false';
      }
      maxFrame = 0; maxGap = 0;
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('imu-sample', onSample);
      observer?.disconnect();
    };
  }, [enabled]);

  if (!enabled) return null;
  return (
    <pre
      ref={textRef}
      aria-hidden
      className="fixed bottom-2 left-2 z-[9999] pointer-events-none rounded-md bg-black/75 px-2 py-1 font-mono text-[11px] leading-4 text-green-300 data-[bad=true]:text-red-300"
    />
  );
}
