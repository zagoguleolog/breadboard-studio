import { useStore } from '../store';

export function DslPanel() {
  const dslText = useStore((s) => s.dslText);
  const dirty = useStore((s) => s.dslDirty);
  const errors = useStore((s) => s.dslErrors);
  const revision = useStore((s) => s.design.metadata.revision);
  const st = useStore.getState();
  return (
    <div className="dsl" data-testid="dsl-panel">
      <div className="panel-title">
        Design document (DSL)
        <span className={`muted ${dirty ? 'dirty' : ''}`}> {dirty ? 'Draft modified, not yet applied' : `In sync with canvas · revision ${revision}`}</span>
      </div>
      <p className="muted small">
        Declarative JSON (schema 1.1). Edit the draft, then click “Validate” or “Apply”. An invalid draft never changes the canvas; canvas edits sync here while the draft is unmodified.
      </p>
      <textarea className="dsl-text" value={dslText} onChange={(e) => st.setDslText(e.target.value)} spellCheck={false} data-testid="dsl-text" />
      <div className="row">
        <button onClick={() => { const ok = st.validateDsl(); st.toast(ok ? 'success' : 'error', ok ? 'DSL draft passed schema and structure validation' : 'DSL draft has problems, see below'); }} data-testid="dsl-validate">Validate</button>
        <button className="primary" onClick={st.applyDsl} disabled={!dirty} data-testid="dsl-apply">Apply to canvas</button>
        <button onClick={st.reloadDsl} disabled={!dirty} data-testid="dsl-reload">Discard draft, reload canvas</button>
        <button onClick={() => { void navigator.clipboard?.writeText(dslText); st.toast('info', 'Copied to clipboard'); }}>Copy</button>
      </div>
      {errors.length > 0 && (
        <ul className="dsl-errors" data-testid="dsl-errors">
          {errors.map((e, i) => <li key={i}>{e}</li>)}
        </ul>
      )}
    </div>
  );
}
