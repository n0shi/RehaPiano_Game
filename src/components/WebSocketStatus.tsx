import { useState, useEffect, ReactNode } from 'react';
import { Badge } from './ui/badge';
import { useConfig } from '../config/ConfigContext';
import { useCalibration } from '../context/CalibrationContext';
import { useModal } from '../context/ModalContext';
import { detectFingers } from '../utils/fingerCalibration';
import { ReconnectingSocket } from '../utils/reconnectingSocket';
import { SampleClock } from '../utils/sampleClock';

interface WebSocketStatusProps {
  renderCalibrationButton?: (connected: boolean) => ReactNode;
  hideCalibrationButton?: boolean;
  showCalibratedLabel?: boolean; // ak true a kalibrované, zobraziť zelený neklikateľný štítok; inak zobraziť tlačidlo Rekalibrovať v hre
}

export function WebSocketStatus({ renderCalibrationButton, hideCalibrationButton, showCalibratedLabel = true }: WebSocketStatusProps) {
  const [connected, setConnected] = useState(false);
  const { isCalibrated, resetCalibration, requestCalibration, showCalibrationModal } = useCalibration();
  const { isModalOpen } = useModal();
  // useConfig vracia objekt AppConfig priamo
  const cfg = useConfig();

  useEffect(() => {
    // Ak nie je poskytnuté URL, zostať odpojený
    if (!cfg.WEBSOCKET_URL) {
      setConnected(false);
      return;
    }

    // Spojenie sa po strate samo obnovuje (utils/reconnectingSocket.ts): reštart streamera ani odpojenie rukavice
    // už nevyžadujú obnovenie stránky.
    // dt medzi vzorkami podľa hodín streamera (utils/sampleClock.ts), každé zariadenie zvlášť
    const clock = new SampleClock();
    const setStatus = (v: boolean) => {
      clock.reset(); // po novom spojení sa čas streamera mohol začať odznova
      console.log(v ? 'Pripojený k streameru' : 'Odpojený od streamera, skúšam sa pripojiť znova');
      setConnected(v);
      // Nastaviť globálny stav a odoslať event pre ostatné komponenty
      (window as any).__wsConnected = v;
      window.dispatchEvent(new CustomEvent('ws-connection-change', { detail: { connected: v } }));
    };
    const socket = new ReconnectingSocket({
      url: cfg.WEBSOCKET_URL,
      onStatus: setStatus,
      onMessage: (data) => {
        try {
          const parsed = typeof data === 'string' ? JSON.parse(data) : (data as any);
          // Ak ide o vzorku zo senzora, znovu ju vysielame ako window event tak,
          // aby hry/komponenty mohli počúvať IMU/tensometer aktualizácie bez priameho
          // vlastníctva socketu.
          // očakávaný tvar: { kind: 'sample', adc: [...], imu: { gyroX, gyroY, gyroZ }, ... }
          if (parsed && typeof parsed === 'object' && (parsed.kind === 'sample' || parsed.adc)) {
            const evtDetail = {
              adc: parsed.adc || [],
              imu: parsed.imu || { gyroX: 0, gyroY: 0, gyroZ: 0 },
              // ktorá ruka (zariadenie) vzorku poslala: 'left' | 'right' (podľa nej sa volia osi a zrkadlenie ruky)
              hand: parsed.hand,
              port: parsed.port,
              // s od predchádzajúcej vzorky tohto zariadenia podľa hodín streamera (null = prvá vzorka); hry ho čítajú cez sampleDt
              dt: clock.dt(parsed, performance.now()),
              // stav prstov podľa kalibrácie človeka (alebo pôvodného pevného prahu); počíta sa raz na vzorku kvôli hysteréze a driftu
              fingers: detectFingers(parsed.adc, parsed.hand, cfg),
            };
            window.dispatchEvent(new CustomEvent('imu-sample', { detail: evtDetail }));
          }
        } catch (err) {
          console.warn('Nečitateľné WS dáta', err);
        }
      },
    });

    return () => socket.dispose();
  }, [cfg.WEBSOCKET_URL]);

  if (isModalOpen) return null;

  return (
    <div className="fixed top-4 right-4 z-50 flex flex-col items-end gap-2">
      {renderCalibrationButton && renderCalibrationButton(connected)}
      
      <div
        className="px-2.5 py-0.5 text-xs font-medium rounded-full transition-colors flex items-center justify-center gap-1.5 bg-black text-white"
        style={{ minWidth: 120, width: 120, height: '28px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      >
        <div
          className={`w-2 h-2 rounded-full ${connected ? 'bg-green-400' : 'bg-red-400'}`}
        />
        {connected ? 'WS pripojený' : 'WS odpojený'}
      </div>
      
      {/* Tlačidlo kalibrácie - pod WS badge (skryté v menu ak je požadované) */}
      {connected && !hideCalibrationButton && (
        isCalibrated && showCalibratedLabel ? (
          <div
            className={'px-2.5 py-0.5 text-sm font-medium rounded-full transition-colors flex items-center justify-center gap-1.5 bg-green-100 text-green-800'}
            style={{ minWidth: 120, width: 120, height: '28px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'default' }}
          >
            <div className={'w-2 h-2 rounded-full bg-green-500'} />
            Kalibrované
          </div>
        ) : (
          // Ak je kalibračný modal už otvorený, skryť tlačidlo Rekalibrovať
          !showCalibrationModal ? (
            <button
              onClick={() => requestCalibration()}
              className={'px-3 py-1 text-sm font-medium rounded-full transition-colors flex items-center gap-1.5 bg-blue-100 hover:bg-blue-200 text-blue-800'}
            >
              <div className={'w-2 h-2 rounded-full bg-blue-500'} />
              Rekalibrovať
            </button>
          ) : null
        )
      )}
    </div>
  );
}
