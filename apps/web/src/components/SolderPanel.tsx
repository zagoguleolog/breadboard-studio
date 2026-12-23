import { useMemo } from 'react';
import type { SolderBridgeInstance } from '@breadboard-studio/schema';
import { isSolderableBoard, parseAddress, type Op } from '@breadboard-studio/core';
import { analysisOf, useStore } from '../store';

/**
 * R1.2：右栏「焊接」面板。焊接工作流的后台视图——不需要切换工具也能看：
 * 选中焊盘的详情（含占用者说明 R1.5）、焊接进度、待焊清单、已有焊锡桥。
 * 只在设计里有洞洞板时挂载（App 控制），所以这里不处理空目录的情况。
 */
export function SolderPanel() {
  const design = useStore((s) => s.design);
  const selectedHole = useStore((s) => s.selectedHole);
  const { select, selectHole, setTool, setWireDraft, apply } = useStore.getState();

  const model = analysisOf(design).model;

  /** 洞洞板上的所有引脚（元件.引脚 → 焊盘地址），按元件排序保证清单稳定。 */
  const pads = useMemo(() => {
    const list: { comp: string; compName: string; pin: string; hole: string }[] = [];
    for (const pc of [...model.components.values()].sort((a, b) => a.instance.id.localeCompare(b.instance.id, undefined, { numeric: true }))) {
      for (const p of pc.pins) {
        if (!p.hole) continue;
        if (!isSolderableBoard(model, p.hole.board_id)) continue;
        list.push({ comp: pc.instance.id, compName: pc.instance.name || pc.instance.id, pin: p.name, hole: `${p.hole.board_id}.${p.hole.hole}` });
      }
    }
    return list;
  }, [model]);

  /** 已焊 = 焊盘上有导线或焊锡桥碰到（插进去只是"放好"，接上才算焊完）。 */
  const solderedCount = pads.filter((x) => {
    const hs = model.holes.get(x.hole);
    return !!hs && (hs.wires.length > 0 || hs.bridges.length > 0);
  }).length;
  const pending = pads.filter((x) => {
    const hs = model.holes.get(x.hole);
    return !!hs && hs.wires.length === 0 && hs.bridges.length === 0;
  });

  const bridges: SolderBridgeInstance[] = design.solder_bridges ?? [];

  /** 选中焊盘是否在洞洞板上（在才显示详情；板外端子走属性面板）。 */
  const holeOwner = selectedHole ? parseAddress(selectedHole)?.owner : undefined;
  const holeOnPerfboard = !!(holeOwner && model.boards.get(holeOwner) && isSolderableBoard(model, holeOwner));
  const hs = selectedHole && holeOnPerfboard ? model.holes.get(selectedHole) : undefined;

  const statusText = (() => {
    if (!hs) return null;
    if (hs.bridges.length) return `Bridged (${hs.bridges.join(', ')})`;
    if (hs.status === 'occupied') return hs.component_id && hs.pin ? `Soldered (${hs.component_id}.${hs.pin})` : 'Soldered';
    if (hs.wires.length) return `Wired (${hs.wires.join(', ')})`;
    if (hs.status === 'blocked') return 'Blocked by part body';
    return 'Free';
  })();

  return (
    <div className="panel-body" data-testid="solder-panel">
      {selectedHole && holeOnPerfboard && (
        <section className="panel-section" data-testid="solder-selected">
          <h3>Selected pad</h3>
          <div className="solder-hole-head">
            <strong>{selectedHole}</strong>
            <span className={`solder-status solder-status-${hs?.status ?? 'free'}`}>{statusText}</span>
          </div>
          {/* R1.5：点到已占用焊盘时说明占用者——不是报错，是"这里插着谁"。 */}
          {hs?.component_id && (
            <button
              className="solder-link"
              onClick={() => select([hs.component_id!])}
              data-testid="solder-occupier"
            >
              Occupied by: {hs.component_id}.{hs.pin ?? '?'} (click to select the component)
            </button>
          )}
          <div className="solder-actions">
            <button onClick={() => { setTool('wire'); setWireDraft({ from: { hole: selectedHole } }); }}>Start wire from this hole</button>
            <button onClick={() => { select([]); selectHole(null); }}>Clear selection</button>
          </div>
        </section>
      )}

      <section className="panel-section" data-testid="solder-progress">
        <h3>Soldering progress</h3>
        {pads.length === 0 ? (
          <p className="solder-empty">No components are inserted into a perfboard.</p>
        ) : (
          <>
            <div className="solder-progress-row">
              <span>{solderedCount}/{pads.length} pins connected</span>
              <span>{Math.round((solderedCount / pads.length) * 100)}%</span>
            </div>
            <div className="solder-progress-bar" role="progressbar" aria-valuenow={solderedCount} aria-valuemin={0} aria-valuemax={pads.length}>
              <div className="solder-progress-fill" style={{ width: `${(solderedCount / pads.length) * 100}%` }} />
            </div>
          </>
        )}
      </section>

      <section className="panel-section" data-testid="solder-pending">
        <h3>To solder{solderedCount < pads.length ? ` (${pads.length - solderedCount})` : ''}</h3>
        {pending.length === 0 ? (
          <p className="solder-empty">{pads.length ? 'All pins are connected.' : 'Insert components into a perfboard and the list will appear here.'}</p>
        ) : (
          <ul className="solder-list">
            {pending.map((x) => (
              <li key={`${x.comp}.${x.pin}`}>
                <button
                  className="solder-link"
                  onClick={() => { select([x.comp]); selectHole(x.hole); }}
                  title="Locate and highlight this pad and its component"
                  data-testid={`solder-pending-${x.comp}-${x.pin}`}
                >
                  {x.compName}.{x.pin} → {x.hole}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel-section" data-testid="solder-bridges">
        <h3>Solder bridges{bridges.length ? ` (${bridges.length})` : ''}</h3>
        {bridges.length === 0 ? (
          <p className="solder-empty">No solder bridges yet. Switch to the “Solder” tool and drag between two adjacent pads to bridge them.</p>
        ) : (
          <ul className="solder-list">
            {bridges.map((b) => {
              const rb = model.bridges.get(b.id);
              return (
                <li key={b.id}>
                  <button className="solder-link" onClick={() => { select([]); selectHole(b.a); }} title="Locate and highlight one end of the bridge">
                    {b.a} ↔ {b.b}
                    {rb && !rb.adjacent ? ' (non-adjacent)' : ''}
                  </button>
                  <button
                    className="solder-remove"
                    onClick={() => apply([{ op: 'remove_solder_bridge', id: b.id }] as Op[], 'Remove solder bridge')}
                    title="Remove this solder bridge"
                    aria-label={`Remove solder bridge ${b.a} ↔ ${b.b}`}
                    data-testid={`solder-remove-${b.id}`}
                  >
                    ✕
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
