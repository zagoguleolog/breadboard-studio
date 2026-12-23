import { useMemo, useState } from 'react';
import { builtinCatalog } from '@breadboard-studio/catalog';
import { MODULE_COLUMNS, MODULE_ROWS, SPLICE_DEFAULTS, SPLICE_LIMITS, SPLICE_MODULE_ID, SPLICE_STRIP_ID, clampSpliceSpec, planSplice, spliceSummary, type SpliceSpec } from '../splice-board';

/**
 * 「拼装面包板」：不新造定义，直接用目录里可拼接的 300 孔中间接线板 + 电源条
 * 按 attach_to 拼出来 —— 拼出来的每一块都是标准件，之后照样能单独选中、移动、删掉。
 * 中间接线板本身不带电源轨，电源是拼在整块上下两侧的独立电源条。
 */
export function SpliceBoardDialog({ onClose, onCreate }: { onClose: () => void; onCreate: (spec: SpliceSpec) => void }) {
  const [across, setAcross] = useState(SPLICE_DEFAULTS.across);
  const [down, setDown] = useState(SPLICE_DEFAULTS.down);
  const [sideStrips, setSideStrips] = useState(SPLICE_DEFAULTS.sideStrips);
  const spec: SpliceSpec = { across, down, sideStrips };
  const shown = clampSpliceSpec(spec);
  const summary = spliceSummary(spec);
  const plan = useMemo(() => planSplice(spec), [across, down, sideStrips]);

  const holes = useMemo(() => {
    const catalog = builtinCatalog();
    const moduleHoles = countHoles(catalog.getBoard(`${SPLICE_MODULE_ID}@1`));
    const stripHoles = countHoles(catalog.getBoard(`${SPLICE_STRIP_ID}@1`));
    return summary.modules * moduleHoles + summary.strips * stripHoles;
  }, [summary.modules, summary.strips]);

  return (
    <div className="model-detail-layer" onPointerDown={onClose} data-testid="splice-board-layer">
      <article className="model-detail-card" role="dialog" aria-modal="false" aria-labelledby="splice-board-title" onPointerDown={(e) => e.stopPropagation()} data-testid="splice-board-card">
        <button className="model-detail-close" onClick={onClose} aria-label="Close" title="Close">×</button>
        <div className="model-detail-body">
          <span className="model-kind">Breadboard</span>
          <h2 id="splice-board-title">Assemble breadboard</h2>
          <p className="muted">
            Build it from the <b>joinable</b> standard parts in the library: each <code>breadboard_400_terminal</code> is {MODULE_COLUMNS} columns × {MODULE_ROWS} rows and by itself has <b>no power rails</b>; power comes from separate <code>breadboard_power_strip_25</code> (+/−, 25 holes each) joined above and below the whole block. Parts snap to hole pitch automatically, horizontally on the <code>right</code> side and vertically on the <code>bottom</code>. Each assembled piece is an independent standard part that you can select, move or delete on its own.
          </p>
          <div className="board-form">
            <label className="field">
              <span>Boards across ({MODULE_COLUMNS} columns each)</span>
              <select value={across} onChange={(e) => setAcross(Number(e.target.value))} data-testid="splice-across">
                {range(SPLICE_LIMITS.across.min, SPLICE_LIMITS.across.max).map((n) => (
                  <option key={n} value={n}>{n} boards · {n * MODULE_COLUMNS} columns</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Boards down ({MODULE_ROWS} rows each)</span>
              <select value={down} onChange={(e) => setDown(Number(e.target.value))} data-testid="splice-down">
                {range(SPLICE_LIMITS.down.min, SPLICE_LIMITS.down.max).map((n) => (
                  <option key={n} value={n}>{n} boards · {n * MODULE_ROWS} rows</option>
                ))}
              </select>
            </label>
            <label className="inline-check">
              <input type="checkbox" checked={sideStrips} onChange={(e) => setSideStrips(e.target.checked)} data-testid="splice-side-strips" />
              Add a power strip on the top and bottom (each column {SPLICE_STRIP_ID.replace('breadboard_', '')}, +/− 25 holes each)
            </label>
          </div>
          <dl className="model-facts">
            <div><dt>Resulting wiring area</dt><dd>{summary.columns} columns × {summary.rows} rows</dd></div>
            <div><dt>Parts used</dt><dd>{summary.modules} terminal boards{summary.strips ? ` + ${summary.strips} power strips` : ' (no power)'}</dd></div>
            <div><dt>Total holes</dt><dd>{holes}</dd></div>
            <div><dt>Operations</dt><dd>{plan.length} × add_board (auto-snap)</dd></div>
          </dl>
          <p className="muted" style={{ fontSize: 11 }}>
            Side-by-side boards are separated by their own plastic edges (about 3 hole pitches), so they do not form 60 continuous hole columns — they are two boards.
            {shown.sideStrips && ' Power strips are added only at the very top and bottom, with none in between.'}
          </p>
        </div>
        <div className="model-detail-actions">
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={() => onCreate(spec)} data-testid="splice-create">Assemble</button>
        </div>
      </article>
    </div>
  );
}

function range(min: number, max: number): number[] {
  return Array.from({ length: max - min + 1 }, (_, i) => min + i);
}

function countHoles(def: { terminal_blocks: { columns: number; rows: string[] }[]; rails: { holes: number }[] } | undefined): number {
  if (!def) return 0;
  return def.terminal_blocks.reduce((n, b) => n + b.columns * b.rows.length, 0) + def.rails.reduce((n, r) => n + r.holes, 0);
}
