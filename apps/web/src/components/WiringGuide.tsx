import { buildSteps } from '@breadboard-studio/core';
import { WIRE_COLORS } from '@breadboard-studio/render';
import { analysisOf, useStore } from '../store';

/**
 * The wire-by-wire assembly guide. It used to be a toolbar mode of its own, which
 * collided with the 搭建/仿真 mode switch; it is now simply a 搭建 panel, and the
 * canvas highlights the current wire exactly while this tab is open.
 */
export function WiringGuide() {
  const design = useStore((s) => s.design);
  const step = useStore((s) => s.buildStep);
  const st = useStore.getState();
  const a = analysisOf(design);
  const done = design.view?.build_done ?? [];
  const steps = buildSteps(a.model, a.connectivity, done);
  const cur = steps[step];
  const doneCount = steps.filter((s) => s.complete).length;
  return (
    <div className="build" data-testid="build-panel">
      <div className="panel-title">Wiring guide <span className="muted">{doneCount}/{steps.length} done</span></div>
      <p className="muted small">Connect wires one by one in number order. This is guidance only: ticking “done” does not mean the physical connection conducts — check with a multimeter. Lengths exclude insertion depth and bend allowance.</p>
      {cur ? (
        <div className={`step-card ${cur.complete ? 'done' : ''}`} data-testid="build-current">
          <div className="step-head">
            <span className="wire-no" style={{ borderColor: WIRE_COLORS[cur.color] ?? cur.color }}>{cur.index}</span>
            <b>{cur.name}</b>
            <span className="muted">{cur.color}{cur.route === 'elevated' ? ' · Dupont wire' : ' · rigid jumper'}{cur.length_mm !== null ? ` · ~${cur.length_mm} mm` : ''}</span>
          </div>
          <div className="step-body">
            <div><span className="muted">From</span> <b>{cur.from}</b> <span className="muted">{cur.from_label}</span></div>
            <div><span className="muted">To</span> <b>{cur.to ?? '(draft, no end)'}</b> <span className="muted">{cur.to_label}</span></div>
            {cur.net && <div><span className="muted">Net</span> {cur.net}</div>}
          </div>
          <div className="row">
            <button onClick={() => st.setBuildStep(Math.max(0, step - 1))} disabled={step === 0} data-testid="build-prev">Previous</button>
            <button className="primary" onClick={() => { st.toggleBuildDone(cur.wire_id); if (step < steps.length - 1) st.setBuildStep(step + 1); }} data-testid="build-done">{cur.complete ? 'Unmark done' : 'Mark done, next'}</button>
            <button onClick={() => st.setBuildStep(Math.min(steps.length - 1, step + 1))} disabled={step >= steps.length - 1} data-testid="build-next">Next</button>
          </div>
        </div>
      ) : (
        <p className="muted">No wires yet.</p>
      )}
      <ol className="step-list">
        {steps.map((s, i) => (
          <li key={s.wire_id} className={`${i === step ? 'current' : ''} ${s.complete ? 'done' : ''}`} onClick={() => st.setBuildStep(i)}>
            <input type="checkbox" checked={s.complete} onChange={() => st.toggleBuildDone(s.wire_id)} onClick={(e) => e.stopPropagation()} />
            <span className="wire-no small" style={{ borderColor: WIRE_COLORS[s.color] ?? s.color }}>{s.index}</span>
            <span>{s.from} → {s.to ?? '?'}</span>
            <span className="muted">{s.color}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
