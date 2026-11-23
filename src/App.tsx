import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useCalibration } from './context/CalibrationContext';
import { GameBoard } from './components/GameBoard';
import { PentominoGame } from './components/PentominoGame';
import { TetrisGame } from './components/TetrisGame';
import { Puzzle, Shapes, Hand, Blocks } from 'lucide-react';
import { Settings, Plus, Minus } from 'lucide-react';
import { WebSocketStatus } from './components/WebSocketStatus';
import { MenuCursor } from './components/MenuCursor';
import { PerfOverlay } from './components/PerfOverlay';
import { ShapeTraceModal } from './components/ShapeTraceModal';
import { AuthScreen } from './components/AuthScreen';
import { AccountBadge } from './components/AccountPanel';
import { useAuth } from './context/AuthContext';
import {
  FingerCalibration,
  LEFT_HAND_KEYS,
  LEFT_HAND_NAMES,
  RIGHT_HAND_KEYS,
  RIGHT_HAND_NAMES,
} from './types/game';
import './animations.css';

type Screen = 'menu' | 'gameSelection' | 'game';
type GameType = 'original' | 'energy' | 'pentomino' | 'tetris';

const LEVEL_OPTIONS = [5, 10, 15]; // dostupné počty úrovní (Pentomino má 15)
const NO_CALIBRATIONS: FingerCalibration[] = []; // prahy prstov sú v utils/fingerCalibration (detail.fingers), nie tu
const getLevelDescription = (level: number) => {
  switch (level) {
    case 5: return 'Krátka relácia';
    case 10: return 'Stredná relácia';
    case 15: return 'Dlhá relácia';
    case 20: return 'Intenzívna relácia';
    default: return '';
  }
};

// Výber hry. Komponent je mimo App: definovaný vnútri App bol pri každom prekreslení App nový typ komponentu, takže sa celý
// znovu pripájal a zvolený počet úrovní sa vracal na predvolený (napr. po návrate zo "Skúšky kreslenia" alebo po kalibrácii).
// Zvolené počty úrovní preto drží App (platia aj pre klávesové skratky L / P).
type HandType = 'left' | 'right';
type GameMenuProps = {
  onSelectGame: (game: 'pattern' | 'pentominoes' | 'tetris', maxLevels: number) => void;
  hand: HandType;
  onChangeSettings: () => void;
  dual?: boolean;
  patternLevelIndex: number;
  setPatternLevelIndex: (i: number) => void;
  pentoLevelIndex: number;
  setPentoLevelIndex: (i: number) => void;
};
// Karta hry je "tlačidlo" (div s role="button"), lebo obsahuje tlačidlá +/-: <button> v <button> nie je platné HTML.
const cardKeys = (go: () => void) => (e: React.KeyboardEvent) => {
  if (e.target !== e.currentTarget) return;
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); }
};
function GameMenu({ onSelectGame, hand, onChangeSettings, dual = false, patternLevelIndex, setPatternLevelIndex, pentoLevelIndex, setPentoLevelIndex }: GameMenuProps) {
  // Scaling logic
  const [scale, setScale] = useState(1);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleResize = () => {
      if (!contentRef.current) return;
      const padding = 48;
      const availableHeight = window.innerHeight - padding;
      const contentHeight = 900; // Increased to ensure fit
      const availableWidth = window.innerWidth - padding;
      const contentWidth = 1200;

      const scaleH = Math.min(1, availableHeight / contentHeight);
      const scaleW = Math.min(1, availableWidth / contentWidth);
      
      setScale(Math.min(scaleH, scaleW));
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  return (
    <div className="fixed inset-0 h-screen w-screen flex items-center justify-center bg-gradient-to-br from-blue-50 via-purple-50 to-pink-50 overflow-hidden">
      <div 
        ref={contentRef}
        className="max-w-7xl w-full transition-transform duration-200 ease-out origin-center flex flex-col items-center"
        style={{ transform: `scale(${scale})` }}
      >
        <div className="grid md:grid-cols-3 gap-6">
          <div className="md:col-span-3 mb-8 bg-white rounded-2xl shadow-xl p-6">
            <div className="flex items-center justify-between flex-wrap gap-4">
              <div className="flex items-center gap-3">
                <div className="bg-blue-100 w-10 h-10 rounded-lg flex items-center justify-center">
                  <Hand className="w-5 h-5 text-blue-600" />
                </div>
                <div>
                  <p className="text-slate-600 text-md">Aktívna ruka</p>
                  <p className="text-slate-800 flex items-center gap-2 text-lg font-bold">
                    {dual ? 'Obe ruky' : hand === 'left' ? 'Ľavá' : 'Pravá'}
                  </p>
                </div>
              </div>

              <button
                onClick={onChangeSettings}
                className="flex items-center gap-2 px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl transition-colors"
              >
                <Settings className="w-4 h-4" />
                <span>Zmeniť ruku</span>
              </button>
            </div>
          </div>
          <div
            role="button"
            tabIndex={dual ? -1 : 0}
            aria-disabled={dual}
            onClick={() => { if (!dual) onSelectGame('pattern', LEVEL_OPTIONS[patternLevelIndex]); }}
            onKeyDown={cardKeys(() => { if (!dual) onSelectGame('pattern', LEVEL_OPTIONS[patternLevelIndex]); })}
            title={dual ? 'Režim dvoch rúk je zatiaľ len pre Pentomino' : undefined}
            className={`bg-white rounded-2xl shadow-xl p-8 hover:shadow-2xl transition-all hover:scale-105 text-left group cursor-pointer ${dual ? 'opacity-40 pointer-events-none' : ''}`}
          >
            <div className="bg-blue-100 w-16 h-16 rounded-xl flex items-center justify-center mb-6 group-hover:bg-blue-200 transition-colors">
              <Puzzle className="w-8 h-8 text-blue-600" />
            </div>
            <h2 className="text-slate-800 mb-3 font-semibold">Presúvanie blokov</h2>
            <p className="text-slate-600 mb-4">
              Skladajte obrazy z tetrisových blokov. Každý blok má svoju farbu a pozíciu.
              Umiestnené bloky sa stávajú prekážkami.
            </p>
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-blue-500"></div>
                <p className="text-slate-600">Postupné zvyšovanie obtiažnosti</p>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-green-500"></div>
                <p className="text-slate-600">Každý prst ovláda iný blok</p>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-orange-500"></div>
                <p className="text-slate-600">Tetrisové bloky</p>
              </div>
            </div>
            <div className="mt-6 pt-6 border-t border-slate-200">
              <div className="bg-blue-50 rounded-xl p-4 mb-4">
                <div className="text-center mb-3">
                  <span className="text-2xl font-bold text-slate-800">{LEVEL_OPTIONS[patternLevelIndex]}</span>
                  <p className="text-xs text-slate-600">{getLevelDescription(LEVEL_OPTIONS[patternLevelIndex])}</p>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    onClick={(e) => { e.stopPropagation(); if (patternLevelIndex > 0) setPatternLevelIndex(patternLevelIndex - 1); }}
                    disabled={patternLevelIndex === 0}
                    className="w-10 h-10 rounded-lg flex items-center justify-center transition-all bg-blue-600 hover:bg-blue-700 disabled:opacity-30 disabled:bg-blue-300 text-white shadow-md flex-shrink-0"
                  >
                    <Minus className="w-4 h-4" />
                  </button>
                  <div className="flex-1">
                    <div className="relative h-2 bg-slate-200 rounded-full">
                      <div className="absolute h-full bg-blue-600 rounded-full transition-all duration-300" style={{ width: `${((patternLevelIndex) / (LEVEL_OPTIONS.length - 1)) * 100}%` }} />
                    </div>
                  </div>
                  <button
                    onClick={(e) => { e.stopPropagation(); if (patternLevelIndex < LEVEL_OPTIONS.length - 1) setPatternLevelIndex(patternLevelIndex + 1); }}
                    disabled={patternLevelIndex === LEVEL_OPTIONS.length - 1}
                    className="w-10 h-10 rounded-lg flex items-center justify-center transition-all bg-blue-600 hover:bg-blue-700 disabled:opacity-30 disabled:bg-blue-300 text-white shadow-md flex-shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
                <div className="flex justify-between mt-1" style={{ paddingLeft: '52px', paddingRight: '52px' }}>
                  {LEVEL_OPTIONS.map((level, idx) => (
                    <span key={level} className={`text-xs transition-colors ${idx === patternLevelIndex ? 'text-blue-600 font-bold' : 'text-slate-400'}`}>{level}</span>
                  ))}
                </div>
              </div>
              <p className="text-blue-600 text-center">Kliknite pre štart →</p>
            </div>
          </div>

          <div
            role="button"
            tabIndex={0}
            onClick={() => onSelectGame('pentominoes', LEVEL_OPTIONS[pentoLevelIndex])}
            onKeyDown={cardKeys(() => onSelectGame('pentominoes', LEVEL_OPTIONS[pentoLevelIndex]))}
            className="bg-white rounded-2xl shadow-xl p-8 hover:shadow-2xl transition-all hover:scale-105 text-left group cursor-pointer"
          >
            <div className="bg-purple-100 w-16 h-16 rounded-xl flex items-center justify-center mb-6 group-hover:bg-purple-200 transition-colors">
              <Shapes className="w-8 h-8 text-purple-600" />
            </div>
            <h2 className="text-slate-800 mb-3 font-semibold">Pentomino</h2>
            <p className="text-slate-600 mb-4">
              Vyplňte cieľovú oblasť pentomino dielikmi. Obtiažnosť tvarov sa zvyšuje.
              Rotujte a umiestňujte ich bez medzier.
            </p>
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-purple-500"></div>
                <p className="text-slate-600">12 unikátnych pentomino tvarov</p>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-blue-500"></div>
                <p className="text-slate-600">Vyplňte cieľovú oblasť úplne</p>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-orange-500"></div>
                <p className="text-slate-600">Rastúca veľkosť oblasti</p>
              </div>
            </div>
            <div className="mt-6 pt-6 border-t border-slate-200">
              <div className="bg-purple-50 rounded-xl p-4 mb-4">
                <div className="text-center mb-3">
                  <span className="text-2xl font-bold text-slate-800">{LEVEL_OPTIONS[pentoLevelIndex]}</span>
                  <p className="text-xs text-slate-600">{getLevelDescription(LEVEL_OPTIONS[pentoLevelIndex])}</p>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    onClick={(e) => { e.stopPropagation(); if (pentoLevelIndex > 0) setPentoLevelIndex(pentoLevelIndex - 1); }}
                    disabled={pentoLevelIndex === 0}
                    className="w-10 h-10 rounded-lg flex items-center justify-center transition-all bg-purple-600 hover:bg-purple-700 disabled:opacity-30 disabled:bg-purple-300 text-white shadow-md flex-shrink-0"
                  >
                    <Minus className="w-4 h-4" />
                  </button>
                  <div className="flex-1">
                    <div className="relative h-2 bg-slate-200 rounded-full">
                      <div className="absolute h-full bg-purple-600 rounded-full transition-all duration-300" style={{ width: `${((pentoLevelIndex) / (LEVEL_OPTIONS.length - 1)) * 100}%` }} />
                    </div>
                  </div>
                  <button
                    onClick={(e) => { e.stopPropagation(); if (pentoLevelIndex < LEVEL_OPTIONS.length - 1) setPentoLevelIndex(pentoLevelIndex + 1); }}
                    disabled={pentoLevelIndex === LEVEL_OPTIONS.length - 1}
                    className="w-10 h-10 rounded-lg flex items-center justify-center transition-all bg-purple-600 hover:bg-purple-700 disabled:opacity-30 disabled:bg-purple-300 text-white shadow-md flex-shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
                <div className="flex justify-between mt-1" style={{ paddingLeft: '52px', paddingRight: '52px' }}>
                  {LEVEL_OPTIONS.map((level, idx) => (
                    <span key={level} className={`text-xs transition-colors ${idx === pentoLevelIndex ? 'text-purple-600 font-bold' : 'text-slate-400'}`}>{level}</span>
                  ))}
                </div>
              </div>
              <p className="text-purple-600 text-center">Kliknite pre štart →</p>
            </div>
          </div>

          <div
            className={`bg-white rounded-2xl shadow-xl p-8 text-left hover:shadow-2xl transition-all hover:scale-105 ${dual ? 'opacity-40 pointer-events-none' : ''}`}
            title={dual ? 'Režim dvoch rúk je zatiaľ len pre Pentomino' : undefined}
          >
            <div className="bg-green-100 hover:bg-green-200 w-16 h-16 rounded-xl flex items-center justify-center mb-6">
              <Blocks className="w-8 h-8 text-green-600" />
            </div>
            <h2 className="text-slate-800 mb-3 font-semibold">Tetris</h2>
            <p className="text-slate-600 mb-4">
              Klasická hra Tetris ovládana pomocou ruky.
              Použite pohyb ruky a stisk prstov na ovládanie.
              2 úrovne obtiažnosti pre rôznorodosť tréningu.
            </p>
            <div className="space-y-2 mb-4">
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-green-500"></div>
                <p className="text-slate-600">Trénovanie jemnej motoriky</p>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-blue-500"></div>
                <p className="text-slate-600">2 úrovne obtiažnosti</p>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-orange-500"></div>
                <p className="text-slate-600">Napínavé momenty</p>
              </div>
            </div>
            <div className="mt-6 pt-6 border-t border-slate-200">
              <div className="flex flex-col gap-3">
                <button
                  onClick={() => onSelectGame('tetris', 1)}
                  className="px-4 py-3 bg-green-100 hover:bg-green-200 text-green-800 rounded-xl transition-all hover:scale-105 font-medium text-left flex items-center justify-between group"
                >
                  <div>
                    <span className="block font-bold">Úroveň 1</span>
                    <span className="text-xs text-green-600">Bez gravitácie</span>
                  </div>
                  <span className="opacity-0 group-hover:opacity-100 transition-opacity">→</span>
                </button>
                <button
                  onClick={() => onSelectGame('tetris', 2)}
                  className="px-4 py-3 bg-green-100 hover:bg-green-200 text-green-800 rounded-xl transition-all hover:scale-105 font-medium text-left flex items-center justify-between group"
                >
                  <div>
                    <span className="block font-bold">Úroveň 2</span>
                    <span className="text-xs text-green-600">S gravitáciou</span>
                  </div>
                  <span className="opacity-0 group-hover:opacity-100 transition-opacity">→</span>

                </button>

                <p className="text-green-600 text-center">Vyberte úroveň pre štart →</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [screen, setScreen] = useState<Screen>('menu');
  const [useLeftHand, setUseLeftHand] = useState(true);
  const [gameType, setGameType] = useState<GameType>('original');
  const { setActiveHand, isCalibrated, startDualMode, handMode } = useCalibration();
  const dualHands = handMode === 'dual';
  // Zvolený počet úrovní na kartách (index do LEVEL_OPTIONS); platí pre klik aj pre klávesy L / P
  const [patternLevelIndex, setPatternLevelIndex] = useState(1);
  const [pentoLevelIndex, setPentoLevelIndex] = useState(1);
  // Počet úrovní spustenej hry (Tetris: číslo úrovne 1/2)
  const [levelsCount, setLevelsCount] = useState<number>(LEVEL_OPTIONS[1]);
  const [showShapeTrace, setShowShapeTrace] = useState(false);
  // Hrať sa dá až po prihlásení a voľbe záznamu dát; po odhlásení sa aplikácia vráti na začiatok
  const { sessionStarted } = useAuth();
  useEffect(() => {
    if (!sessionStarted) { setScreen('menu'); setShowShapeTrace(false); }
  }, [sessionStarted]);
  // klávesové skratky menu neplatia pri písaní do poľa formulára (profil, prihlásenie)
  const typing = (e: KeyboardEvent) => !!(e.target as HTMLElement | null)?.closest?.('input, textarea, select');

  const fingerKeys = useLeftHand ? LEFT_HAND_KEYS : RIGHT_HAND_KEYS;
  const fingerNames = useLeftHand ? LEFT_HAND_NAMES : RIGHT_HAND_NAMES;

  // Klávesové skratky v menu
  useEffect(() => {
    if (screen !== 'menu' || !sessionStarted) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (typing(e)) return;
      const key = e.key.toLowerCase();

      if (key === 'l') {
        setUseLeftHand(true);
        setActiveHand('left');
        setScreen('gameSelection');
      } else if (key === 'r') {
        setUseLeftHand(false);
        setActiveHand('right');
        setScreen('gameSelection');
      } else if (key === 'd') {
        setUseLeftHand(false);
        startDualMode();
        setScreen('gameSelection');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [screen, setActiveHand, startDualMode, sessionStarted]);

  // Klávesové skratky pre výber hry (počet úrovní podľa voľby na karte)
  useEffect(() => {
    if (screen !== 'gameSelection' || !sessionStarted) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (typing(e)) return;
      const key = e.key.toLowerCase();

      if (key === 'l' && !dualHands) {
        // Pattern / original
        setGameType('original');
        setLevelsCount(LEVEL_OPTIONS[patternLevelIndex]);
        setScreen('game');
      } else if (key === 'p') {
        // Pentomino puzzle
        setGameType('pentomino');
        setLevelsCount(LEVEL_OPTIONS[pentoLevelIndex]);
        setScreen('game');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [screen, dualHands, sessionStarted, patternLevelIndex, pentoLevelIndex]);

  const handleHandSelection = (leftHand: boolean) => {
    setUseLeftHand(leftHand);
    setActiveHand(leftHand ? 'left' : 'right');
    setScreen('gameSelection');
  };

  // Obe ruky naraz (Pentomino): kalibrujú sa obe ruky, ovládanie robia spolu
  const handleDualSelection = () => {
    setUseLeftHand(false);
    startDualMode();
    setScreen('gameSelection');
  };

  // Stabilná funkcia: hry ju majú v závislostiach effectov (nová funkcia pri každom prekreslení App by ich spúšťala znova)
  const handleBackToMenu = useCallback(() => {
    setScreen('gameSelection');
  }, []);

  if (!sessionStarted) {
    // WebSocketStatus ostáva pripojený (drží spojenie s rukavicou), hra sa sprístupní až po prihlásení
    return (
      <>
        <WebSocketStatus hideCalibrationButton />
        <PerfOverlay />
        <AuthScreen />
      </>
    );
  }

  return (
    <>
      <PerfOverlay />
      <WebSocketStatus
        hideCalibrationButton={screen === 'menu' || (screen === 'gameSelection' && !isCalibrated)}
        showCalibratedLabel={screen === 'gameSelection'}
      />

      {(screen === 'menu' || screen === 'gameSelection') && !showShapeTrace && (
        <MenuCursor screen={screen} leftHand={useLeftHand} />
      )}

      {(screen === 'menu' || screen === 'gameSelection') && !showShapeTrace && <AccountBadge />}

      {(screen === 'menu' || screen === 'gameSelection') && !showShapeTrace && (
        <button
          onClick={() => setShowShapeTrace(true)}
          className="fixed bottom-4 left-4 z-40 px-4 py-2 rounded-xl bg-white/90 hover:bg-white shadow-md text-slate-700 font-medium"
        >
          ✏️ Skúška kreslenia
        </button>
      )}

      {showShapeTrace && (
        <ShapeTraceModal leftHand={useLeftHand} onClose={() => setShowShapeTrace(false)} />
      )}

      {screen === 'menu' && (
        <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 via-purple-50 to-pink-50 p-4 overflow-auto" style={{ fontFamily: '\'Poppins\', ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial' }}>
          <div className="max-w-4xl w-full">
            {/* Header */}
            <div className="text-center mb-12">
              <h1 className="text-4xl font-bold text-slate-800 mb-3">Rehabilitačný systém hier</h1>
            </div>

            {/* Hand Selection */}
            <div className="bg-white rounded-3xl shadow-2xl p-8">
              <div className="flex items-center gap-3 mb-6">
                <div className="bg-blue-100 w-12 h-12 rounded-xl flex items-center justify-center">
                  <Hand className="w-6 h-6 text-blue-600" />
                </div>
                <div>
                  <h2 className="text-2xl font-semibold text-slate-800">Výber ruky</h2>
                  <p className="text-slate-600">Ktorou rukou budete trénovať?</p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-4">
                {/* Left Hand */}
                <button
                  onClick={() => handleHandSelection(true)}
                  className="relative p-8 rounded-2xl border-2 border-slate-200 hover:border-blue-300 hover:shadow-md transition-all hover:scale-105"
                >
                  <div className="flex flex-col items-center gap-4">
                    <div className="text-6xl">🤚</div>
                    <div className="text-center">
                      <p className="text-xl font-semibold text-slate-800 mb-1">ĽAVÁ</p>
                    </div>
                  </div>
                </button>

                {/* Right Hand */}
                <button
                  onClick={() => handleHandSelection(false)}
                  className="relative p-8 rounded-2xl border-2 border-slate-200 hover:border-blue-300 hover:shadow-md transition-all hover:scale-105"
                >
                  <div className="flex flex-col items-center gap-4">
                    <div className="text-6xl transform scale-x-[-1]">✋</div>
                    <div className="text-center">
                      <p className="text-xl font-semibold text-slate-800 mb-1">PRAVÁ</p>
                    </div>
                  </div>
                </button>

                {/* Both Hands (Pentomino) */}
                <button
                  onClick={handleDualSelection}
                  className="relative p-8 rounded-2xl border-2 border-slate-200 hover:border-purple-300 hover:shadow-md transition-all hover:scale-105"
                >
                  <div className="flex flex-col items-center gap-4">
                    <div className="text-6xl">🙌</div>
                    <div className="text-center">
                      <p className="text-xl font-semibold text-slate-800 mb-1">OBE RUKY</p>
                      <p className="text-sm text-slate-500">len Pentomino</p>
                    </div>
                  </div>
                </button>
              </div>
            </div>

            {/* Info Section */}
            <div className="mt-8 bg-blue-50 rounded-2xl p-6">
              <div className="flex items-start gap-3">
                <div className="bg-blue-100 w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5">
                  <svg className="w-5 h-5 text-blue-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </div>
                <div className="flex-1">
                  <p className="font-bold text-lg text-blue-900 mb-2">Informácie o tréningu</p>
                  <ul className="space-y-1 text-blue-700 text-lg">
                    <li>• Každá hra je navrhnutá pre rehabilitáciu jednej ruky</li>
                    <li>• Používa sa rehabilitačné zariadenie RehaPiáno</li>
                    <li>• Obtiažnosť sa postupne zvyšuje s každým levelom</li>
                    <li>• Môžete kedykoľvek prepnúť medzi hrami</li>
                    <li>• Vaše nastavenia budú zachované počas celej relácie</li>
                  </ul>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {screen === 'gameSelection' && (
        <GameMenu
          hand={useLeftHand ? 'left' : 'right'}
          dual={dualHands}
          patternLevelIndex={patternLevelIndex}
          setPatternLevelIndex={setPatternLevelIndex}
          pentoLevelIndex={pentoLevelIndex}
          setPentoLevelIndex={setPentoLevelIndex}
          onChangeSettings={() => setScreen('menu')}
          onSelectGame={(game, maxLevels) => {
            if (game === 'pattern') setGameType('original');
            if (game === 'pentominoes') setGameType('pentomino');
            if (game === 'tetris') setGameType('tetris');
            setLevelsCount(maxLevels);
            setScreen('game');
          }}
        />
      )}

      {screen === 'game' && gameType === 'original' && (
        <GameBoard
          useLeftHand={useLeftHand}
          fingerKeys={fingerKeys}
          fingerNames={fingerNames}
          calibrations={NO_CALIBRATIONS}
          onBackToMenu={handleBackToMenu}
          maxLevels={levelsCount}
        />
      )}

      {screen === 'game' && gameType === 'pentomino' && (
        <PentominoGame
          dualHands={dualHands}
          useLeftHand={useLeftHand}
          fingerKeys={fingerKeys}
          fingerNames={fingerNames}
          calibrations={NO_CALIBRATIONS}
          onBackToMenu={handleBackToMenu}
          maxLevels={levelsCount}
        />
      )}

      {screen === 'game' && gameType === 'tetris' && (
        <TetrisGame
          onBackToMenu={handleBackToMenu}
          level={levelsCount} // Using levelsCount as level selector for Tetris (1 or 2)
          useLeftHand={useLeftHand}
        />
      )}
    </>
  );
}
