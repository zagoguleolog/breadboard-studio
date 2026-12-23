/**
 * 实机 — a cable to a real board (阶段 5 RFC §5.1).
 *
 * The panel's first job is to be honest about what it is. The RFC declined phase 5
 * because a browser cannot compile Xtensa and a real board cannot be paused, stepped
 * or replayed; this feature is the useful remainder of that investigation, and it is
 * deliberately not called simulation and not registered as a backend.
 */
import { useEffect, useRef } from 'react';
import { useHardwareStore } from './hardwareStore';
import { BAUD_RATES } from './serial-link';

export function HardwarePanel() {
  const status = useHardwareStore((s) => s.status);
  const lines = useHardwareStore((s) => s.lines);
  const error = useHardwareStore((s) => s.error);
  const baudRate = useHardwareStore((s) => s.baudRate);
  const support = useHardwareStore((s) => s.support);
  const logRef = useRef<HTMLDivElement | null>(null);

  // Follow the tail, the way a serial monitor does.
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  const connected = status === 'connected';

  return (
    <div className="sim-panel hardware" data-testid="hardware-panel">
      <div className="panel-title">Hardware</div>
      <p className="muted small">
        Connect a real board over serial and see what it prints. <b>This is not a simulation</b>: the real board’s pins connect to real parts on your desk. The OLED and sensors simulated on the canvas are not in that circuit, and a real MCU cannot be paused, single-stepped or replayed.
      </p>

      {!support.supported && (
        <p className="hint" data-testid="hardware-unsupported">
          {support.message}
        </p>
      )}

      <section className="sim-section">
        <div className="row">
          <label>
            Baud rate
            <select
              value={baudRate}
              disabled={connected}
              onChange={(e) => useHardwareStore.getState().setBaudRate(Number(e.target.value))}
              data-testid="hardware-baud"
            >
              {BAUD_RATES.map((rate) => (
                <option key={rate} value={rate}>
                  {rate}
                </option>
              ))}
            </select>
          </label>
          {connected ? (
            <button onClick={() => void useHardwareStore.getState().disconnect()} data-testid="hardware-disconnect">
              Disconnect
            </button>
          ) : (
            <button
              className="primary"
              disabled={!support.supported || status === 'connecting'}
              onClick={() => void useHardwareStore.getState().connect()}
              data-testid="hardware-connect"
            >
              {status === 'connecting' ? 'Connecting…' : 'Connect serial port…'}
            </button>
          )}
          <button disabled={!connected} onClick={() => void useHardwareStore.getState().pulseReset()} title="Pulls EN low for about 100 ms. Only boards with an auto-reset circuit respond; a native USB port has no such circuit" data-testid="hardware-reset">
            Reset
          </button>
          <button disabled={!lines.length} onClick={() => useHardwareStore.getState().clear()} data-testid="hardware-clear">
            Clear
          </button>
        </div>
        {error && (
          <p className="error small" data-testid="hardware-error">
            {error}
          </p>
        )}
      </section>

      <section className="sim-section">
        <div className="sim-section-title">
          Serial output <span className="muted">{lines.length ? `${lines.length} lines` : ''}</span>
        </div>
        <div className="sim-serial hardware-console" ref={logRef} data-testid="hardware-console">
          {lines.length === 0 ? (
            <p className="muted small">{connected ? 'Connected, waiting for output from the board.' : 'Not connected yet.'}</p>
          ) : (
            lines.map((line, i) => (
              <div key={`${line.atMs}-${i}`}>
                <span className="muted">[{new Date(line.atMs).toLocaleTimeString()}]</span> {line.text}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
