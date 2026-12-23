import { useState } from 'react';
import type { RuleResult } from '@breadboard-studio/core';
import { analysisOf, useStore } from '../store';

const SEV_LABEL: Record<RuleResult['severity'], string> = { error: 'Error', warning: 'Warning', needs_review: 'Needs review', info: 'Info' };

export function Validation() {
  const design = useStore((s) => s.design);
  const st = useStore.getState();
  const a = analysisOf(design);
  const [filter, setFilter] = useState<Record<RuleResult['severity'], boolean>>({ error: true, warning: true, needs_review: true, info: true });
  const [collapsed, setCollapsed] = useState(false);
  const s = a.summary;
  const list = a.results.filter((r) => filter[r.severity]);

  return (
    <div className={`validation ${collapsed ? 'collapsed' : ''}`} data-testid="validation">
      <div className="validation-head" onClick={() => setCollapsed(!collapsed)}>
        <span className="panel-title">Validation</span>
        <span className="counts">
          <button className={`chip error ${filter.error ? 'on' : ''}`} onClick={(e) => { e.stopPropagation(); setFilter({ ...filter, error: !filter.error }); }} data-testid="count-error">Errors {s.error}</button>
          <button className={`chip warning ${filter.warning ? 'on' : ''}`} onClick={(e) => { e.stopPropagation(); setFilter({ ...filter, warning: !filter.warning }); }} data-testid="count-warning">Warnings {s.warning}</button>
          <button className={`chip needs_review ${filter.needs_review ? 'on' : ''}`} onClick={(e) => { e.stopPropagation(); setFilter({ ...filter, needs_review: !filter.needs_review }); }} data-testid="count-review">Needs review {s.needs_review}</button>
          <button className={`chip info ${filter.info ? 'on' : ''}`} onClick={(e) => { e.stopPropagation(); setFilter({ ...filter, info: !filter.info }); }}>Info {s.info}</button>
        </span>
        <span className="muted note">{s.error === 0 ? 'No errors. No errors does not mean it is verified safe to power on: items needing review must be checked by hand.' : 'There are errors: warnings disappear automatically once they are fixed.'}</span>
        <span className="muted">{collapsed ? 'Expand ▴' : 'Collapse ▾'}</span>
      </div>
      {!collapsed && (
        <ul className="results" data-testid="results">
          {list.length === 0 && <li className="muted">No results for the current filter.</li>}
          {list.map((r, i) => (
            <li key={`${r.code}-${i}`} className={`result ${r.severity}`} onClick={() => st.setHighlight(r.endpoints ?? [], r.objects)} data-testid={`result-${r.code}`} title={r.suggestion}>
              <span className={`tag ${r.severity}`}>{SEV_LABEL[r.severity]}{r.blocking ? '·blocking' : ''}</span>
              <code className="code">{r.code}</code>
              <span className="msg">{r.message}</span>
              {r.endpoints?.length ? <span className="eps">{r.endpoints.join(' ')}</span> : null}
              {r.suggestion && <span className="sug">→ {r.suggestion}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
