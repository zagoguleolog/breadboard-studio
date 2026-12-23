import { useMemo, useState } from 'react';
import { STATUS_LABELS, simulationBlockers, type SimCommand } from '@breadboard-studio/sim';
import { analysisOf, useStore } from '../../store';
import { useSimulatorStore } from '../simulatorStore';

/**
 * Debug-only override for the simulation pre-flight (docs/SIMULATOR_RUNTIME_PLAN.md §9.5).
 * It lives in localStorage and nowhere else: it must never reach the design document,
 * so a shared or exported project can never carry "start anyway" with it.
 */
export const SIM_FORCE_START_KEY = 'bbs.sim.force-start';

export function readForceStart(): boolean {
  try {
    return localStorage.getItem(SIM_FORCE_START_KEY) === '1';
  } catch {
    return false; // private mode / storage disabled: never force by accident
  }
}

function writeForceStart(value: boolean): void {
  try {
    if (value) localStorage.setItem(SIM_FORCE_START_KEY, '1');
    else localStorage.removeItem(SIM_FORCE_START_KEY);
  } catch {
    // storage is a convenience here; the in-memory state still drives this session
  }
}

/** Run / pause / step / reset / stop plus the status light (docs §11.1). Rendered inside the main toolbar. */
export function SimulatorToolbar() {
  const status = useSimulatorStore((s) => s.status);
  const allowed = useSimulatorStore((s) => s.allowed);
  const forceStarted = useSimulatorStore((s) => s.forceStarted);
  const design = useStore((s) => s.design);
  const [force, setForce] = useState(readForceStart);
  const can = (command: SimCommand) => allowed.includes(command);

  // The same two codes the controller pre-flight uses; `analysisOf` is memoised per document.
  const blockers = useMemo(() => simulationBlockers(analysisOf(design).results), [design]);
  const blockerCodes = [...new Set(blockers.map((b) => b.code))];

  const onRun = () => {
    const st = useStore.getState();
    // Running is a 仿真 activity: if anything ever triggers it from elsewhere, the
    // mode follows, so the frozen design and the transport arrive together.
    st.setMode('sim');
    // The store forwards this straight to `SimulatorController.run(design, opts)`.
    const run = useSimulatorStore.getState().run as (opts?: { forceStart?: boolean }) => Promise<void>;
    void run({ forceStart: force });
  };

  const onToggleForce = (next: boolean) => {
    setForce(next);
    writeForceStart(next);
  };

  return (
    <div className="tool-group sim-controls" role="group" aria-label="Simulate">
      {/* Labels collapse to the icon on narrow toolbars (see .sim-label in styles.css) so the toolbar stays on one row. */}
      <button onClick={onRun} disabled={!can('run')} title="Run simulation" aria-label="Run" data-testid="sim-run">▶<span className="sim-label"> Run</span></button>
      <button onClick={() => void sim().pause()} disabled={!can('pause')} title="Pause" aria-label="Pause" data-testid="sim-pause">⏸<span className="sim-label"> Pause</span></button>
      <button onClick={() => void sim().step()} disabled={!can('step')} title="Step one event" aria-label="Step" data-testid="sim-step">⏭<span className="sim-label"> Step</span></button>
      <button onClick={() => void sim().reset()} disabled={!can('reset')} title="Reset: prepare the same program again" aria-label="Reset" data-testid="sim-reset">↻<span className="sim-label"> Reset</span></button>
      <button onClick={() => void sim().stop()} disabled={!can('stop')} title="Stop and edit: end the session and allow editing the design" aria-label="Stop and edit" data-testid="sim-stop">■<span className="sim-label"> Stop</span></button>
      <span className={`sim-status sim-status-${status}`} title={`Simulation status: ${STATUS_LABELS[status]}`} data-testid="sim-status">{STATUS_LABELS[status]}</span>
      {(blockers.length > 0 || forceStarted) && (
        <>
          <span className="sim-blockers" title={blockers.map((b) => b.message).join('\n') || 'The design is fixed; untick this and the next run will restore the normal checks.'} data-testid="sim-blockers">
            ⛔ {blockers.length} electrical blockers{blockerCodes.length ? ` (${blockerCodes.join(', ')})` : ''}
          </span>
          <label className="toggle sim-force-toggle" title="Debugging only: skips the pre-start check for power-to-ground shorts and voltage conflicts. This switch is stored only in this browser and is not written to the design file.">
            <input type="checkbox" checked={force} onChange={(e) => onToggleForce(e.target.checked)} data-testid="sim-force-start" />
            Debug only: force start
          </label>
        </>
      )}
      {forceStarted && (
        <div className="sim-force-banner" role="alert" data-testid="sim-force-banner">
          ⛔ Simulation force-started: the design has electrical errors ({blockerCodes.join(', ') || 'power_ground_short / voltage_conflict'}). A real circuit wired this way may be damaged, and the simulation results cannot be trusted.
        </div>
      )}
    </div>
  );
}

/** Fresh store snapshot: the command handlers must not close over a stale one. */
function sim() {
  return useSimulatorStore.getState();
}
