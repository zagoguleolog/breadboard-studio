import { useEffect, useState } from 'react';
import type { JsonValue, WireEndpoint, WireRoute } from '@breadboard-studio/schema';
import { accessibleHolesForPin, attachBoardPosition, conductiveSet, groupHoles, netOfAddress, umToMm, type Op } from '@breadboard-studio/core';
import { analysisOf, useStore } from '../store';
import { ArtworkEditor } from './ArtworkEditor';
import { WireColorPicker } from './WireColorPicker';

/**
 * 画布视图动作（翻面等）走 Toolbar 同一套 window 桥接，属性面板才能只翻"选中的这块板"
 * （R2.6 第 2 条：选中该板后右键/属性面板翻面）。
 */
function canvasApi(): { toggleSolderSide?: (boardId?: string) => void } | undefined {
  return (window as unknown as { __bbsCanvas?: { toggleSolderSide?: (boardId?: string) => void } }).__bbsCanvas;
}

function TextField({ label, value, onCommit, placeholder, multiline, testId }: { label: string; value: string; onCommit: (v: string) => void; placeholder?: string; multiline?: boolean; testId?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => {
    if (v !== value) onCommit(v);
  };
  return (
    <label className="field">
      <span>{label}</span>
      {multiline ? (
        <textarea value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} placeholder={placeholder} rows={2} data-testid={testId} />
      ) : (
        <input value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} placeholder={placeholder} data-testid={testId} />
      )}
    </label>
  );
}

function optionLabel(value: JsonValue): string {
  if (value === 'white') return 'White';
  if (value === 'blue') return 'Blue';
  if (value === 'upright') return 'Upright';
  if (value === 'flat') return 'Flat';
  if (value === 'off') return 'Off';
  if (value === 'red') return 'Red';
  if (value === 'green') return 'Green';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function JsonField({ label, value, onCommit, hint, options }: { label: string; value: JsonValue | undefined; onCommit: (v: JsonValue) => void; hint?: string; options?: JsonValue[] }) {
  const text = value === undefined ? '' : JSON.stringify(value);
  const [v, setV] = useState(text);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setV(text);
    setErr(null);
  }, [text]);
  const commit = () => {
    if (v === text) return;
    if (v.trim() === '') {
      onCommit(null);
      return;
    }
    try {
      onCommit(JSON.parse(v) as JsonValue);
      setErr(null);
    } catch {
      setErr('Not valid JSON (quote strings, e.g. "GND")');
    }
  };
  return (
    <label className="field">
      <span title={hint}>{label}</span>
      {options ? (
        <select value={text} onChange={(e) => onCommit(JSON.parse(e.target.value) as JsonValue)} data-testid={`prop-${label}`}>
          {options.map((option) => {
            const encoded = JSON.stringify(option);
            return <option key={encoded} value={encoded}>{optionLabel(option)}</option>;
          })}
        </select>
      ) : (
        <input value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} className={err ? 'invalid' : ''} data-testid={`prop-${label}`} />
      )}
      {err && <em className="error">{err}</em>}
      {hint && !err && <em className="hint-text">{hint}</em>}
    </label>
  );
}

/**
 * Booleans get a checkbox, not the JSON text box. A switch's closed state (and
 * any future inverted/latched flag) is something you toggle while looking at the
 * canvas; having to type `true` to close a switch is a puzzle, and `TRUE`/`1`
 * would be rejected as invalid JSON.
 */
function BoolField({ label, value, onCommit, hint }: { label: string; value: JsonValue | undefined; onCommit: (v: JsonValue) => void; hint?: string }) {
  return (
    <label className="field">
      <span title={hint}>{label}</span>
      <input type="checkbox" checked={value === true} onChange={(e) => onCommit(e.target.checked)} data-testid={`prop-${label}`} />
      {hint && <em className="hint-text">{hint}</em>}
    </label>
  );
}

const legacyRgb: Record<string, [number, number, number]> = {
  off: [0, 0, 0],
  red: [255, 0, 0],
  green: [0, 255, 0],
  blue: [0, 0, 255],
  white: [255, 255, 255]
};

function rgbChannels(value: JsonValue | undefined): [number, number, number] {
  if (Array.isArray(value) && value.length === 3 && value.every((channel) => typeof channel === 'number')) {
    return value.map((channel) => Math.max(0, Math.min(255, Math.round(channel as number)))) as [number, number, number];
  }
  return typeof value === 'string' && legacyRgb[value] ? legacyRgb[value] : [0, 0, 0];
}

function rgbHex(channels: [number, number, number]): string {
  return `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

function RgbField({ label, value, onCommit, hint }: { label: string; value: JsonValue | undefined; onCommit: (v: JsonValue) => void; hint?: string }) {
  const channels = rgbChannels(value);
  const [draft, setDraft] = useState(channels.map(String));
  const valueKey = JSON.stringify(value);
  useEffect(() => setDraft(rgbChannels(value).map(String)), [valueKey]);
  const commit = () => {
    const next = draft.map((channel) => Math.max(0, Math.min(255, Math.round(Number(channel) || 0)))) as [number, number, number];
    setDraft(next.map(String));
    if (JSON.stringify(next) !== JSON.stringify(value)) onCommit(next);
  };
  const setHex = (hex: string) => {
    const next: [number, number, number] = [
      Number.parseInt(hex.slice(1, 3), 16),
      Number.parseInt(hex.slice(3, 5), 16),
      Number.parseInt(hex.slice(5, 7), 16)
    ];
    setDraft(next.map(String));
    onCommit(next);
  };
  return (
    <div className="field">
      <span title={hint}>{label}</span>
      <div className="rgb-field">
        {(['R', 'G', 'B'] as const).map((channel, index) => (
          <label key={channel}>
            <span>{channel}</span>
            <input
              type="number"
              min={0}
              max={255}
              step={1}
              value={draft[index]}
              aria-label={`${label} ${channel}`}
              onChange={(e) => setDraft((current) => current.map((item, i) => i === index ? e.target.value : item))}
              onBlur={commit}
              onKeyDown={(e) => e.key === 'Enter' && commit()}
            />
          </label>
        ))}
        <input type="color" value={rgbHex(channels)} aria-label={`${label} color picker`} onChange={(e) => setHex(e.target.value)} />
      </div>
      {hint && <em className="hint-text">{hint}</em>}
    </div>
  );
}

function schemaProps(schema: Record<string, JsonValue> | undefined): [string, Record<string, JsonValue>][] {
  const props = schema?.properties;
  if (!props || typeof props !== 'object' || Array.isArray(props)) return [];
  return Object.entries(props as Record<string, Record<string, JsonValue>>);
}

const JOIN_SIDE_LABELS = {
  top: '↑ Attach above',
  left: '← Attach left',
  right: 'Attach right →',
  bottom: '↓ Attach below'
} as const;

const JOINED_SIDE_PHRASES = {
  top: 'above',
  left: 'to the left of',
  right: 'to the right of',
  bottom: 'below'
} as const;

function BoardJoinControls({ boardId }: { boardId: string }) {
  const design = useStore((s) => s.design);
  const model = analysisOf(design).model;
  const board = model.boards.get(boardId);
  const others = design.boards.filter((candidate) => candidate.id !== boardId && model.boards.get(candidate.id)?.def.render.style !== 'perfboard');
  const otherIds = others.map((candidate) => candidate.id).join('\0');
  const currentJoin = (() => {
    if (!board) return null;
    for (const other of model.boards.values()) {
      if (other.instance.id === boardId || other.def.render.style === 'perfboard') continue;
      for (const side of ['top', 'left', 'right', 'bottom'] as const) {
        const expected = attachBoardPosition(other, board.def, board.transform.rotation, side, 0, true);
        if (Math.hypot(expected[0] - board.transform.position[0], expected[1] - board.transform.position[1]) <= 2) {
          return { target: other.instance.id, side };
        }
      }
    }
    return null;
  })();
  const [targetId, setTargetId] = useState(currentJoin?.target ?? others[0]?.id ?? '');
  const [gapMm, setGapMm] = useState(0);
  const [gridAlign, setGridAlign] = useState(true);
  useEffect(() => {
    setTargetId(currentJoin?.target ?? others[0]?.id ?? '');
  }, [boardId, otherIds]);

  if (!board || board.def.render.style === 'perfboard') return null;

  const join = (side: keyof typeof JOIN_SIDE_LABELS) => {
    const selected = model.boards.get(boardId);
    const target = model.boards.get(targetId);
    if (!selected || !target) return;
    const position = attachBoardPosition(target, selected.def, selected.transform.rotation, side, Math.round(gapMm * 1000), gridAlign);
    const result = useStore.getState().apply([{ op: 'move_board', id: boardId, position_um: position }], 'Join breadboards');
    if (result.ok) useStore.getState().toast('success', `${boardId} attached ${JOINED_SIDE_PHRASES[side]} ${targetId}`);
  };

  return (
    <section className="board-join-card" data-testid="board-join-panel">
      <div className="board-join-title">Breadboard joining</div>
      {currentJoin && <p className="join-status">Joined: {boardId} is {JOINED_SIDE_PHRASES[currentJoin.side]} {currentJoin.target}</p>}
      {others.length ? (
        <>
          <label className="field">
            <span>Base breadboard</span>
            <select value={targetId} onChange={(e) => setTargetId(e.target.value)} data-testid="board-join-target">
              {others.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.id} · {model.boards.get(candidate.id)?.def.name ?? candidate.model}</option>)}
            </select>
          </label>
          <div className="row board-join-options">
            <label className="field"><span>Mechanical gap (mm)</span><input type="number" min={0} step={0.1} value={gapMm} onChange={(e) => setGapMm(Math.max(0, Number(e.target.value) || 0))} data-testid="board-join-gap" /></label>
            <label className="toggle"><input type="checkbox" checked={gridAlign} onChange={(e) => setGridAlign(e.target.checked)} data-testid="board-join-grid" />Align hole grid</label>
          </div>
          <div className="board-join-actions">
            {(Object.keys(JOIN_SIDE_LABELS) as (keyof typeof JOIN_SIDE_LABELS)[]).map((side) => (
              <button key={side} onClick={() => join(side)} data-testid={`board-join-${side}`}>{JOIN_SIDE_LABELS[side]}</button>
            ))}
          </div>
        </>
      ) : (
        <p className="muted">Add another breadboard from the Parts library on the left first.</p>
      )}
      <p className="muted">You can also drag a board to another board’s edge to snap it. Mechanical joining does not connect the power rails electrically; use jumper wires.</p>
    </section>
  );
}

function AutoWireSelection({ ids }: { ids: string[] }) {
  const design = useStore((s) => s.design);
  const [route, setRoute] = useState<'auto' | WireRoute>('auto');
  const [globalOpt, setGlobalOpt] = useState(true);
  const st = useStore.getState();
  const selectedComponents = ids.filter((id) => design.components.some((c) => c.id === id));
  const ignored = ids.filter((id) => !selectedComponents.includes(id));
  const model = analysisOf(design).model;
  const rankedHosts = [...selectedComponents].sort((a, b) => {
    const score = (id: string) => {
      const pins = model.components.get(id)?.pins ?? [];
      const hasSignals = pins.some((p) => ['gpio', 'analog', 'i2c_sda', 'i2c_scl', 'signal_in', 'signal_out'].includes(p.meta.role));
      const hasSupply = pins.some((p) => p.meta.role === 'power_out');
      return (hasSignals ? 2 : 0) + (hasSupply ? 1 : 0);
    };
    return score(b) - score(a);
  });
  const signature = rankedHosts.join('\0');
  const [host, setHost] = useState(rankedHosts[0] ?? '');
  useEffect(() => {
    if (!rankedHosts.includes(host)) setHost(rankedHosts[0] ?? '');
  }, [signature, host, rankedHosts]);
  const peripherals = selectedComponents.filter((id) => id !== host);

  const run = () => {
    if (!host || !peripherals.length) return;
    const result = st.apply([{ op: 'auto_wire', host, components: peripherals, options: { route, optimize: globalOpt ? 'global' : 'greedy' } }], 'Auto-wire');
    if (!result.ok) return;
    const plan = result.reports.find((r) => r.op === 'auto_wire')?.plan;
    if (!plan) return;
    const all = [...plan.connections, ...plan.bridges];
    const flat = all.filter((w) => w.route === 'flat').length;
    const dupont = all.length - flat;
    const errors = result.results.filter((r) => r.severity === 'error').length;
    const details = [
      ...plan.config_changes.map((c) => `Config changed for ${c.id}: ${c.reason} (needs review)`),
      ...plan.unresolved.map((u) => `Not connected ${u.component}.${u.pin}: ${u.reason}`),
      ...plan.skipped.filter((k) => k.code !== 'already_connected' && k.code !== 'pin_nc' && k.code !== 'board_ignored').map((k) => `Skipped ${k.component}${k.pin ? `.${k.pin}` : ''}: ${k.reason}`),
      ...(errors ? [`Validation found ${errors} errors (e.g. I²C address conflicts); see the validation panel at the bottom`] : [])
    ].slice(0, 8);
    const kinds = [flat ? `${flat} rigid jumpers` : '', dupont ? `${dupont} Dupont wires` : ''].filter(Boolean).join(', ');
    const o = plan.optimization;
    const mm = (um: number) => `${(um / 1000).toFixed(0)} mm`;
    const gain = o.global_objective_um === null ? 0 : o.greedy_objective_um - o.global_objective_um;
    const optText = o.global_objective_um === null ? `Greedy plan, objective ${mm(o.objective_um)}` : `Global optimization ${o.elapsed_ms} ms: objective ${mm(o.objective_um)}${gain > 0 ? ` (${((gain / Math.max(o.greedy_objective_um, 1)) * 100).toFixed(1)}% less than greedy)` : ' (same as greedy)'}${o.exhaustive ? ', exhaustive' : ''}`;
    const busText = plan.i2c_buses.length > 1 ? `, I²C uses ${plan.i2c_buses.length} buses` : '';
    st.toast(plan.unresolved.length || errors ? 'info' : 'success', `Auto-wiring done: added ${kinds || '0 wires'}${plan.bridges.length ? ` (including ${plan.bridges.length} power-rail feeder/bridge wires)` : ''}${busText}${plan.unresolved.length ? `, ${plan.unresolved.length} pins not connected` : ''}. ${optText}`, details);
  };

  return (
    <section className="autowire-card" data-testid="autowire-panel">
      <div className="autowire-title">Auto-wire</div>
      <p className="muted">Choose the MCU/power board, then the other selected components are connected by pin role; power, GND, I²C and GPIO are assigned automatically.</p>
      <label className="field">
        <span>Host board (connection hub)</span>
        <select value={host} onChange={(e) => setHost(e.target.value)} data-testid="autowire-host">
          {rankedHosts.map((id) => <option key={id} value={id}>{id} · {model.components.get(id)?.def.name ?? id}</option>)}
        </select>
      </label>
      <label className="field">
        <span>Wire type and routing</span>
        <select value={route} onChange={(e) => setRoute(e.target.value as 'auto' | WireRoute)} data-testid="autowire-route">
          <option value="auto">Auto (rigid jumpers for short runs; Dupont wires across boards, to cables and for long runs)</option>
          <option value="flat">All rigid jumpers (flush to the board, no shared paths)</option>
          <option value="elevated">All Dupont wires (straight across, crossing allowed)</option>
        </select>
      </label>
      <label className="toggle"><input type="checkbox" checked={globalOpt} onChange={(e) => setGlobalOpt(e.target.checked)} data-testid="autowire-global" />Global optimization (exhaustively searches net topology and power-rail combinations; never worse than per-pin greedy)</label>
      <p className="muted">Devices with the same I²C address are not put on one bus: if the host has a free controller a second bus is enabled, otherwise the module’s other address option is used. Such changes are listed for review because firmware and jumpers must follow.</p>
      <p className="muted">Power and GND use the rails first (feed the nearest rail, then bridge across segments/boards as needed); I²C daisy-chains along the components; signal lines get free GPIOs. Results are generated from pin roles, not electrical simulation.</p>
      <p className="muted">To be connected: {peripherals.length ? peripherals.join(', ') : 'select at least one more component'}</p>
      {ignored.length > 0 && <p className="muted">Breadboards or wires are not included: {ignored.join(', ')}</p>}
      <button className="primary" disabled={!host || !peripherals.length} onClick={run} data-testid="autowire-run">Auto-wire</button>
    </section>
  );
}

export function Properties() {
  const design = useStore((s) => s.design);
  const selectedIds = useStore((s) => s.selectedIds);
  const selectedHole = useStore((s) => s.selectedHole);
  const st = useStore.getState();
  const [artworkFor, setArtworkFor] = useState<string | null>(null);
  const a = analysisOf(design);
  const model = a.model;
  const apply = (ops: Op[], label: string) => st.apply(ops, label);
  const setProp = (id: string, path: string, value: JsonValue) => apply([{ op: 'update_property', id, path, value }], 'Edit property');

  if (selectedHole) {
    const group = groupHoles(model, selectedHole);
    const set = conductiveSet(model, a.connectivity, selectedHole);
    const net = netOfAddress(model, a.connectivity, selectedHole);
    const state = model.holes.get(selectedHole);
    return (
      <div className="props" data-testid="props-hole">
        <div className="panel-title">Hole {selectedHole}</div>
        <p>Status: {state?.status === 'free' ? 'free' : state?.status === 'occupied' ? `occupied by ${state.component_id}.${state.pin}` : `covered by the body of ${state?.component_id}`}{state?.wires.length ? `; wires ${state.wires.join(', ')}` : ''}</p>
        <p>On-board conduction group ({group.length} holes): {group.map((h) => h.split('.')[1]).join(' ')}</p>
        <p>
          Actual net: {net ? <b>{net.name}</b> : '(not wired)'}, {set.holes.length} holes, {set.pins.length} pins
          {set.pins.length > 0 && <span className="muted">: {set.pins.join(', ')}</span>}
        </p>
        <button onClick={() => { st.setTool('wire'); st.setWireDraft({ from: { hole: selectedHole } }); }} disabled={state?.status !== 'free' || !!state?.wires.length}>
          Start wire from this hole
        </button>
      </div>
    );
  }

  if (selectedIds.length > 1) {
    return (
      <div className="props">
        <div className="panel-title">Selected {selectedIds.length} objects</div>
        <p className="muted">{selectedIds.join(', ')}</p>
        <AutoWireSelection ids={selectedIds} />
        <div className="row">
          <button onClick={st.rotateSelection}>Rotate 90°</button>
          <button onClick={st.duplicateSelection}>Duplicate</button>
          <button onClick={st.toggleLockSelection}>Lock/unlock</button>
          <button className="danger" onClick={st.deleteSelection}>Delete</button>
        </div>
      </div>
    );
  }

  const id = selectedIds[0];
  const board = id ? design.boards.find((b) => b.id === id) : undefined;
  const comp = id ? design.components.find((c) => c.id === id) : undefined;
  const wire = id ? design.wires.find((w) => w.id === id) : undefined;

  if (board) {
    const pb = model.boards.get(board.id);
    return (
      <div className="props" data-testid="props-board">
        <div className="panel-title">Board {board.id}</div>
        <p className="muted">{pb?.def.name} · {board.model}</p>
        <TextField label="Name" value={board.name ?? ''} onCommit={(v) => setProp(board.id, 'name', v)} testId="prop-name" />
        <div className="row">
          <label className="field"><span>X (mm)</span><input type="number" step={0.01} value={umToMm(board.position_um[0])} onChange={(e) => apply([{ op: 'move_board', id: board.id, position_um: [Math.round(Number(e.target.value) * 1000), board.position_um[1]] }], 'Move')} /></label>
          <label className="field"><span>Y (mm)</span><input type="number" step={0.01} value={umToMm(board.position_um[1])} onChange={(e) => apply([{ op: 'move_board', id: board.id, position_um: [board.position_um[0], Math.round(Number(e.target.value) * 1000)] }], 'Move')} /></label>
          <label className="field"><span>Rotation</span>
            <select value={board.rotation_deg} onChange={(e) => apply([{ op: 'rotate_board', id: board.id, rotation_deg: Number(e.target.value) as 0 }], 'Rotate')}>
              {[0, 90, 180, 270].map((r) => <option key={r} value={r}>{r}°</option>)}
            </select>
          </label>
        </div>
        <label className="toggle"><input type="checkbox" checked={!!board.locked} onChange={(e) => setProp(board.id, 'locked', e.target.checked)} data-testid="prop-board-locked" />Locked</label>
        {/* R2.6：单块洞洞板翻面（面包板不参与，R2.2）*/}
        {pb?.def.render.style === 'perfboard' && (
          <button onClick={() => canvasApi()?.toggleSolderSide?.(board.id)} title="Flip only this board (view state, not written to the design file)" data-testid="flip-board">
            Flip: component side ↔ solder side
          </button>
        )}
        <TextField label="Notes" value={board.notes ?? ''} onCommit={(v) => setProp(board.id, 'notes', v)} multiline />
        {pb && <p className="muted">{pb.def.status_notes}</p>}
        <BoardJoinControls boardId={board.id} />
        <div className="row">
          <button onClick={st.duplicateSelection}>Duplicate</button>
          <button className="danger" onClick={st.deleteSelection}>Delete (including its components and wires)</button>
        </div>
      </div>
    );
  }

  if (comp) {
    const pc = model.components.get(comp.id);
    const def = pc?.def;
    const params = pc?.resolved.params ?? {};
    const config = pc?.resolved.config ?? {};
    return (
      <div className="props" data-testid="props-component">
        <div className="panel-title">Component {comp.id}</div>
        <p className="muted">{def?.name} · {comp.model}</p>
        <TextField label="Name" value={comp.name ?? ''} onCommit={(v) => setProp(comp.id, 'name', v)} testId="prop-name" />
        <div className="row">
          <label className="field"><span>Placement</span>
            <span className="static">{comp.placement.kind === 'board' ? `${comp.placement.board_id}.${comp.placement.anchor_hole} (anchor ${comp.placement.anchor_pin})` : `Off-board (${umToMm(comp.placement.position_um[0])}, ${umToMm(comp.placement.position_um[1])}) mm`}</span>
          </label>
          <label className="field"><span>Rotation</span>
            <select value={comp.placement.rotation_deg} onChange={(e) => apply([{ op: 'rotate_component', id: comp.id, rotation_deg: Number(e.target.value) as 0 }], 'Rotate')} data-testid="prop-rotation">
              {[0, 90, 180, 270].map((r) => <option key={r} value={r}>{r}°</option>)}
            </select>
          </label>
        </div>
        {comp.placement.kind === 'board' && (
          <div className="row">
            <label className="field"><span>Anchor hole</span>
              <input defaultValue={comp.placement.anchor_hole} key={comp.placement.anchor_hole} onBlur={(e) => e.target.value !== (comp.placement as { anchor_hole: string }).anchor_hole && apply([{ op: 'move_component', id: comp.id, placement: { ...comp.placement, anchor_hole: e.target.value } as never }], 'Move')} data-testid="prop-anchor-hole" />
            </label>
            <label className="field"><span>Anchor pin</span>
              <select value={comp.placement.anchor_pin} onChange={(e) => apply([{ op: 'move_component', id: comp.id, placement: { ...comp.placement, anchor_pin: e.target.value } as never }], 'Move')}>
                {pc?.pins.filter((p) => p.kind === 'header').map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
              </select>
            </label>
          </div>
        )}
        <label className="toggle"><input type="checkbox" checked={!!comp.locked} onChange={(e) => setProp(comp.id, 'locked', e.target.checked)} data-testid="prop-locked" />Locked</label>
        <div className="row">
          <button onClick={() => setArtworkFor(comp.model)} data-testid="prop-edit-artwork">Edit appearance drawing…</button>
          {design.embedded_catalog?.components?.some((d) => `${d.id}@${d.version}` === comp.model) && <span className="muted">This project uses a custom drawing</span>}
        </div>
        {artworkFor && <ArtworkEditor modelRef={artworkFor} onClose={() => setArtworkFor(null)} />}
        {def && schemaProps(def.params_schema).length > 0 && (
          <details open>
            <summary>Parameters (size/pinout/status)</summary>
            {schemaProps(def.params_schema).map(([k, sch]) => (
              sch.type === 'boolean'
                ? <BoolField key={k} label={typeof sch.title === 'string' ? sch.title : k} value={params[k]} hint={typeof sch.description === 'string' ? sch.description : undefined} onCommit={(v) => setProp(comp.id, `params.${k}`, v)} />
                : <JsonField key={k} label={typeof sch.title === 'string' ? sch.title : k} value={params[k]} options={Array.isArray(sch.enum) ? sch.enum : undefined} hint={typeof sch.description === 'string' ? sch.description : undefined} onCommit={(v) => setProp(comp.id, `params.${k}`, v)} />
            ))}
          </details>
        )}
        {def && schemaProps(def.config_schema).length > 0 && (
          <details open>
            <summary>Configuration (electrical/display)</summary>
            {schemaProps(def.config_schema).map(([k, sch]) => (
              sch.type === 'boolean' ? (
                <BoolField key={k} label={typeof sch.title === 'string' ? sch.title : k} value={config[k]} hint={typeof sch.description === 'string' ? sch.description : undefined} onCommit={(v) => setProp(comp.id, `config.${k}`, v)} />
              ) : sch['x-ui'] === 'rgb' ? (
                <RgbField key={k} label={typeof sch.title === 'string' ? sch.title : k} value={config[k]} hint={typeof sch.description === 'string' ? sch.description : undefined} onCommit={(v) => setProp(comp.id, `config.${k}`, v)} />
              ) : (
                <JsonField key={k} label={typeof sch.title === 'string' ? sch.title : k} value={config[k]} options={Array.isArray(sch.enum) ? sch.enum : undefined} hint={typeof sch.description === 'string' ? sch.description : undefined} onCommit={(v) => setProp(comp.id, `config.${k}`, v)} />
              )
            ))}
          </details>
        )}
        {pc && (
          <details open>
            <summary>Pins → holes ({pc.pins.length})</summary>
            <table className="pins">
              <tbody>
                {pc.pins.map((p) => {
                  const holeAddr = p.hole ? `${p.hole.board_id}.${p.hole.hole}` : null;
                  const acc = holeAddr ? accessibleHolesForPin(model, comp.id, p.name) : [];
                  const net = netOfAddress(model, a.connectivity, `${comp.id}.${p.name}`);
                  return (
                    <tr key={p.name}>
                      <td><code>{p.name}</code></td>
                      <td className="muted">{p.meta.role}</td>
                      <td>{holeAddr ? holeAddr.split('.')[1] : pc.onBoard ? <span className="error">Off-grid</span> : 'Terminal'}</td>
                      <td className="muted">{holeAddr ? (acc.length ? `Free holes: ${acc.map((h) => h.split('.')[1]).join(' ')}` : 'No exposed holes') : ''}</td>
                      <td>{net ? <span className="net">{net.name}</span> : ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {pc.blockedHoles.length > 0 && <p className="muted">Body covers {pc.blockedHoles.length} holes.</p>}
          </details>
        )}
        <TextField label="Notes" value={comp.notes ?? ''} onCommit={(v) => setProp(comp.id, 'notes', v)} multiline />
        {def?.sources.length ? (
          <p className="muted">
            Sources: {def.sources.map((s, i) => (s.url ? <a key={i} href={s.url} target="_blank" rel="noreferrer">{s.title}</a> : <span key={i}>{s.title}</span>))}
          </p>
        ) : null}
        <div className="row">
          <button onClick={st.rotateSelection}>Rotate 90° (R)</button>
          <button onClick={st.duplicateSelection}>Duplicate</button>
          <button className="danger" onClick={st.deleteSelection}>Delete</button>
        </div>
      </div>
    );
  }

  if (wire) {
    const rw = model.wires.get(wire.id);
    const epText = (e?: WireEndpoint) => (e ? (e.hole ?? e.terminal ?? '') : '');
    const setEndpoint = (which: 'from' | 'to', text: string) => {
      const t = text.trim();
      if (!t) {
        if (which === 'to') apply([{ op: 'update_wire', id: wire.id, patch: { to: null } }], 'Edit endpoint');
        return;
      }
      const parsed = t.split('.');
      const owner = parsed[0] ?? '';
      const ep: WireEndpoint = design.boards.some((b) => b.id === owner) ? { hole: t } : { terminal: t };
      apply([{ op: 'update_wire', id: wire.id, patch: { [which]: ep } }], 'Edit endpoint');
    };
    return (
      <div className="props" data-testid="props-wire">
        <div className="panel-title">Wire {wire.id}</div>
        <TextField label="Name" value={wire.name ?? ''} onCommit={(v) => setProp(wire.id, 'name', v)} testId="prop-name" />
        <div className="row">
          <div className="field"><span>Color</span>
            <WireColorPicker value={wire.color} onChange={(c) => setProp(wire.id, 'color', c)} testId="prop-color" />
          </div>
          <label className="field"><span>Routing</span>
            <select value={wire.route} onChange={(e) => setProp(wire.id, 'route', e.target.value)}>
              <option value="flat">Rigid jumper (paths do not overlap)</option>
              <option value="elevated">Dupont wire (may overlap/cross)</option>
            </select>
          </label>
        </div>
        <TextField label="Start (board.hole or comp.pin)" value={epText(wire.from)} onCommit={(v) => setEndpoint('from', v)} testId="prop-from" />
        <TextField label="End" value={epText(wire.to)} onCommit={(v) => setEndpoint('to', v)} placeholder="Leave empty = dangling draft" testId="prop-to" />
        <p className="muted">
          Estimated length {rw ? (rw.length_um / 1000).toFixed(1) : '?'} mm (polyline length; excludes insertion depth, bends and connector slack) · path {wire.path_mode === 'auto' ? 'auto' : `manual (${wire.waypoints_um.length} waypoints)`}
          {wire.path_mode === 'manual' && <button onClick={() => apply([{ op: 'update_wire', id: wire.id, patch: { path_mode: 'auto', waypoints_um: [] } }], 'Reset path')}>Reset to auto</button>}
        </p>
        <p className="muted">Double-click a segment to add a waypoint, drag a waypoint to adjust, double-click a waypoint to delete it.</p>
        <label className="toggle"><input type="checkbox" checked={!!wire.locked} onChange={(e) => setProp(wire.id, 'locked', e.target.checked)} />Locked</label>
        <TextField label="Notes" value={wire.notes ?? ''} onCommit={(v) => setProp(wire.id, 'notes', v)} multiline />
        <div className="row">
          <button className="danger" onClick={st.deleteSelection}>Delete</button>
        </div>
      </div>
    );
  }

  // Nothing selected: project + net intents + constraints
  return (
    <div className="props" data-testid="props-project">
      <div className="panel-title">Project</div>
      <TextField label="Name" value={design.metadata.name} onCommit={(v) => apply([{ op: 'set_metadata', patch: { name: v } }], 'Rename')} testId="prop-project-name" />
      <TextField label="Description" value={design.metadata.description ?? ''} onCommit={(v) => apply([{ op: 'set_metadata', patch: { description: v } }], 'Edit description')} multiline />
      <p className="muted">revision {design.metadata.revision} · schema {design.schema_version} · catalog {Object.entries(design.catalog_versions).map(([k, v]) => `${k}@${v}`).join(', ')}</p>
      <details open>
        <summary>Net intents ({design.net_intents.length})</summary>
        <p className="muted">Declare endpoints that should be connected; the engine only checks them and never creates wires.</p>
        {design.net_intents.map((n) => (
          <div key={n.id} className="intent">
            <TextField label={`${n.id} name`} value={n.name} onCommit={(v) => apply([{ op: 'update_net_intent', id: n.id, patch: { name: v } }], 'Edit net')} />
            <TextField label="Endpoints (comma-separated)" value={n.endpoints.join(', ')} onCommit={(v) => apply([{ op: 'update_net_intent', id: n.id, patch: { endpoints: v.split(/[,\s]+/).filter(Boolean) } }], 'Edit net')} />
            <button className="danger small" onClick={() => apply([{ op: 'remove_net_intent', id: n.id }], 'Delete net')}>Delete</button>
          </div>
        ))}
        <button onClick={() => {
          let n = 1;
          while (design.net_intents.some((x) => x.id === `net_${n}`)) n++;
          apply([{ op: 'add_net_intent', net_intent: { id: `net_${n}`, name: `NET${n}`, endpoints: [] } }], 'Add net');
        }} data-testid="add-intent">+ Net intent</button>
      </details>
      <details>
        <summary>Constraints ({design.constraints.length})</summary>
        {design.constraints.map((c) => (
          <div key={c.id} className="intent">
            <code>{c.id}</code> {c.type} {'a' in c ? `${c.a} ⟂ ${c.b}` : 'text' in c ? c.text : `max ${c.max_um} µm`}
            <button className="danger small" onClick={() => apply([{ op: 'remove_constraint', id: c.id }], 'Delete constraint')}>Delete</button>
          </div>
        ))}
      </details>
      <p className="muted">Click an object on the canvas to see its properties; click a hole to see its conduction group.</p>
    </div>
  );
}
