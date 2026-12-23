import { useEffect, useRef, useState } from 'react';
import { EXAMPLES, analysisOf, useStore, type AppMode } from '../store';
import { useSimulatorStore } from '../simulator/simulatorStore';
import { exportJsonFile, exportPngFile, exportSvgFile } from '../exporters';
import { SimulatorToolbar } from '../simulator/ui/SimulatorToolbar';
import { WireColorPicker } from './WireColorPicker';
import { wireColor as resolveWireColor } from '@breadboard-studio/render';
import { CopyIcon, FitIcon, PasteIcon, RedoIcon, ReloadIcon, RotateIcon, UndoIcon } from './icons';
import { useTheme, type ThemePreference } from '../theme';
import {
  canUseFileSystemPicker,
  clearProjectSource,
  getProjectSource,
  linkDiskPathByName,
  pickProjectFile,
  readProjectSource,
  setProjectSource,
  subscribeProjectSource
} from '../project-file';

/** 每次点击的缩放倍率。够小才不"跳"，长按可以连续缩放。 */
const ZOOM_STEP_IN = 1.15;
const ZOOM_STEP_OUT = 1 / ZOOM_STEP_IN;
/** 长按多久开始连续缩放，以及连发间隔（ms）。 */
const ZOOM_HOLD_DELAY = 260;
const ZOOM_HOLD_INTERVAL = 55;

/**
 * 缩放按钮：点一下走一步，按住不放则无极连续缩放。
 * 单击仍走 `onClick`，所以键盘（Enter/空格）和读屏器不受影响。
 */
function ZoomButton({
  label,
  factor,
  title,
  testId
}: {
  label: string;
  factor: number;
  title: string;
  testId: string;
}) {
  const delay = useRef<number | null>(null);
  const repeat = useRef<number | null>(null);

  const stop = () => {
    if (delay.current !== null) window.clearTimeout(delay.current);
    if (repeat.current !== null) window.clearInterval(repeat.current);
    delay.current = null;
    repeat.current = null;
  };

  const start = () => {
    stop();
    delay.current = window.setTimeout(() => {
      repeat.current = window.setInterval(() => canvasApi()?.zoomBy(factor), ZOOM_HOLD_INTERVAL);
    }, ZOOM_HOLD_DELAY);
  };

  useEffect(() => stop, []);

  return (
    <button
      onClick={() => canvasApi()?.zoomBy(factor)}
      onPointerDown={(e) => { if (e.button === 0) start(); }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      title={title}
      data-testid={testId}
    >
      {label}
    </button>
  );
}

/**
 * The one control that says which half of the app you are in. Switching back to
 * 搭建 ends a live session (the simulator store watches `mode`), so the label is
 * a promise: in 搭建 the design is always editable, in 仿真 it is always frozen.
 */
function ModeSwitch({ mode }: { mode: AppMode }) {
  // Only 仿真 can hold a session, so the switch never has to show one running on the
  // 搭建 side; `live` is here to tell the user that leaving will end it.
  const live = useSimulatorStore((s) => s.status) !== 'idle';
  const set = (m: AppMode) => useStore.getState().setMode(m);
  return (
    <div className="mode-switch" role="group" aria-label="Mode" data-testid="mode-switch">
      <button
        className={mode === 'build' ? 'active' : ''}
        aria-pressed={mode === 'build'}
        onClick={() => set('build')}
        title={live ? 'Build: end the current simulation session and unfreeze the design' : 'Build: place parts, wire and edit the design'}
        data-testid="mode-build"
      >
        Build
      </button>
      <button
        className={mode === 'sim' ? 'active' : ''}
        aria-pressed={mode === 'sim'}
        onClick={() => set('sim')}
        title="Simulate: run the program, use controls, watch serial and pins (design frozen)"
        data-testid="mode-sim"
      >
        Simulate
      </button>
      <button
        className={mode === 'hardware' ? 'active' : ''}
        aria-pressed={mode === 'hardware'}
        onClick={() => set('hardware')}
        title="Hardware: connect a real board over serial and watch its output. Not a simulation — the real board’s pins connect to real parts on your desk"
        data-testid="mode-hardware"
      >
        Hardware
      </button>
    </div>
  );
}

interface CanvasApi {
  fit: () => void;
  zoomBy: (f: number) => void;
  zoomTo: (z: number) => void;
  rotateBy: (deltaDeg: number) => void;
  rotateTo: (deg: number) => void;
  toggleSolderSide: (boardId?: string) => void;
}

/** 主题三档：浅色 / 深色 / 跟随系统（issue #23）。偏好持久保存在 localStorage。 */
const THEME_OPTIONS: { value: ThemePreference; label: string; title: string }[] = [
  { value: 'light', label: 'Light', title: 'Light theme' },
  { value: 'dark', label: 'Dark', title: 'Dark theme' },
  { value: 'system', label: 'System', title: 'Follow the system theme and switch along with it' }
];

function ThemeSwitch() {
  const { preference, resolved, setPreference } = useTheme();
  return (
    <div className="mode-switch theme-switch" role="group" aria-label="Theme" data-testid="theme-switch" title={`Current theme: ${resolved === 'dark' ? 'Dark' : 'Light'}`}>
      {THEME_OPTIONS.map((o) => (
        <button
          key={o.value}
          className={preference === o.value ? 'active' : ''}
          aria-pressed={preference === o.value}
          onClick={() => setPreference(o.value)}
          title={o.title}
          data-testid={`theme-${o.value}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function canvasApi(): CanvasApi | undefined {
  return (window as unknown as { __bbsCanvas?: CanvasApi }).__bbsCanvas;
}

/**
 * Outside-click + Esc dismissal for a toolbar popover.
 *
 * Esc is stopped in the capture phase **only when the popover owns the focus or
 * the event came from inside it** — that is what keeps Esc from clearing the
 * canvas selection while the popover is the thing being dismissed. It must not
 * swallow Esc app-wide: the code editor, artwork editor and library detail all
 * handle Esc themselves.
 */
function useDismissablePopover(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const owns = (node: Node | null) => Boolean(node && ref.current?.contains(node));
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (owns(e.target as Node | null) || owns(document.activeElement)) e.stopPropagation();
      onClose();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, onClose]);
  return ref;
}

/**
 * 「视图」popover (issue #37). Everything that changes what the canvas *shows* —
 * and nothing that changes the design — lives here instead of sitting in the main
 * bar next to the editing actions. Stays open while you flip several switches.
 */
function ViewMenu({ open, onToggle, onClose }: { open: boolean; onToggle: () => void; onClose: () => void }) {
  const showHoleLabels = useStore((s) => s.showHoleLabels);
  const showPinLabels = useStore((s) => s.showPinLabels);
  const connectivityHighlight = useStore((s) => s.connectivityHighlight);
  const dimUnhighlighted = useStore((s) => s.dimUnhighlighted);
  const st = useStore.getState();
  const ref = useDismissablePopover(open, onClose);

  return (
    <div className="menu-wrap" ref={ref}>
      <button
        className={open ? 'active' : ''}
        onClick={onToggle}
        aria-expanded={open}
        aria-controls="view-popover"
        title="View: which helper information the canvas shows (does not change design data)"
        data-testid="view-menu"
      >
        View ▾
      </button>
      {open && (
        <div className="menu view-popover" id="view-popover" role="group" aria-label="View">
          <div className="menu-label">Show</div>
          <label className="view-row" title="Label the hole number next to each hole">
            <input type="checkbox" checked={showHoleLabels} onChange={st.toggleHoleLabels} data-testid="toggle-hole-labels" />Hole labels
          </label>
          <label className="view-row" title="Label pin names next to component pins">
            <input type="checkbox" checked={showPinLabels} onChange={st.togglePinLabels} data-testid="toggle-pin-labels" />Pin names
          </label>
          <label className="view-row" title="Highlight holes in the same conduction group when a hole/component is selected">
            <input type="checkbox" checked={connectivityHighlight} onChange={st.toggleConnectivityHighlight} data-testid="toggle-connectivity" />Connectivity highlight
          </label>
          <label className="view-row" title="Dim unrelated wires when a component or hole is selected, keeping only the directly connected ones">
            <input type="checkbox" checked={dimUnhighlighted} onChange={st.toggleDimUnhighlighted} data-testid="toggle-dim" />Focus selection
          </label>
          <div className="menu-sep" />
          <button className="view-row view-action" onClick={() => canvasApi()?.toggleSolderSide()} title="Flip all perfboards together (affects display and hit-testing only, not design data; flip a single board in the right-hand Properties panel)" data-testid="toggle-solder-side">
            Flip all (component side / solder side)
          </button>
          <div className="menu-label">The current side is shown at the bottom-left of the canvas</div>
        </div>
      )}
    </div>
  );
}

/**
 * 接线选项 popover. The 12-colour palette plus the routing select used to sit
 * inline and pushed the bar ~480px past a 1280 viewport in wire mode, so they
 * moved into a contextual popover: the option that belongs to the active tool,
 * one click away, with the current colour shown on the button itself.
 */
function WireOptionsMenu({ open, onToggle, onClose }: { open: boolean; onToggle: () => void; onClose: () => void }) {
  const colour = useStore((s) => s.wireColor);
  const wireRoute = useStore((s) => s.wireRoute);
  const st = useStore.getState();
  const ref = useDismissablePopover(open, onClose);
  // 同一个解析函数，画布画什么色按钮就显示什么色（含未知名字的兜底色）。
  const hex = resolveWireColor(colour);
  return (
    <div className="menu-wrap" ref={ref}>
      <button
        className={open ? 'active' : ''}
        onClick={onToggle}
        aria-expanded={open}
        aria-controls="wire-options-popover"
        title="Wiring options: wire color and routing"
        data-testid="wire-options"
      >
        <span className="swatch" style={{ background: hex }} data-testid="wire-options-swatch" />
        Wiring options ▾
      </button>
      {open && (
        <div className="menu wire-options-popover" id="wire-options-popover" role="group" aria-label="Wiring options">
          <div className="menu-label">Wire color</div>
          <WireColorPicker value={colour} onChange={st.setWireColor} testId="wire-color" />
          <div className="menu-sep" />
          <div className="menu-label">Routing</div>
          <select value={wireRoute} onChange={(e) => st.setWireRoute(e.target.value as 'flat' | 'elevated')} data-testid="wire-route">
            <option value="flat">Rigid jumper (paths do not overlap)</option>
            <option value="elevated">Dupont wire (may overlap/cross)</option>
          </select>
        </div>
      )}
    </div>
  );
}

export function Toolbar() {
  const design = useStore((s) => s.design);
  const tool = useStore((s) => s.tool);
  const past = useStore((s) => s.past.length);
  const future = useStore((s) => s.future.length);
  const showHoleLabels = useStore((s) => s.showHoleLabels);
  // 针脚名 / 导通高亮 / 聚焦选中 由 ViewMenu 订阅，线色与走线方式由 WireOptionsMenu 订阅。
  // 工具栏本体只剩 showHoleLabels（导出 SVG/PNG 要用）——所以勾「孔号」时它确实会重渲染。
  const storage = useStore((s) => s.storage);
  const mode = useStore((s) => s.mode);
  const selectedCount = useStore((s) => s.selectedIds.length);
  const hasClipboard = useStore((s) => !!s.clipboard);
  const canRestore = useStore((s) => s.canRestorePrevious);
  const st = useStore.getState();
  // R1.1：焊接工具只在画布里有洞洞板时出现——放到洞洞板才有"焊接"这件事（analysisOf 按设计缓存，开销可忽略）。
  const hasPerfboard = design.boards.some((b) => analysisOf(design).model.boards.get(b.id)?.def.render.style === 'perfboard');
  const [menu, setMenu] = useState<null | 'project' | 'export' | 'view' | 'wire'>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [projectSource, setProjectSourceState] = useState(getProjectSource);

  useEffect(() => subscribeProjectSource(setProjectSourceState), []);

  // 离开接线工具就关掉它的 popover：否则「开面板 → 按 v → 按 w」会让面板在没点过的情况下自己出现。
  useEffect(() => {
    if (tool !== 'wire') setMenu((m) => (m === 'wire' ? null : m));
  }, [tool]);

  const rememberSource = async (name: string, handle: FileSystemFileHandle | null) => {
    const diskPath = (await linkDiskPathByName(name)) ?? getProjectSource()?.diskPath ?? null;
    setProjectSource({ name, handle, diskPath });
  };

  const applyImportedText = async (
    text: string,
    link?: { name: string; handle: FileSystemFileHandle | null }
  ) => {
    const r = st.importJson(text);
    if (r.ok && link) await rememberSource(link.name, link.handle);
    return r.ok;
  };

  const onImportFile = async (f: File | undefined) => {
    if (!f) return;
    const text = await f.text();
    await applyImportedText(text, { name: f.name, handle: null });
  };

  const onImportClick = async () => {
    setMenu(null);
    if (canUseFileSystemPicker()) {
      try {
        const picked = await pickProjectFile();
        if (!picked) return;
        await applyImportedText(picked.text, { name: picked.name, handle: picked.handle });
        return;
      } catch (e) {
        st.toast('error', `Could not open file: ${(e as Error).message}`);
        return;
      }
    }
    fileRef.current?.click();
  };

  const onReloadFromDisk = async () => {
    setMenu(null);
    try {
      const again = await readProjectSource();
      if (again) {
        await applyImportedText(again.text, {
          name: again.name,
          handle: projectSource?.handle ?? null
        });
        if (again.diskPath) {
          setProjectSource({
            name: again.name,
            handle: projectSource?.handle ?? null,
            diskPath: again.diskPath
          });
        }
        return;
      }
      // No silent disk link yet: one more pick establishes it, then ↻ works alone.
      if (!projectSource) {
        st.toast('info', 'Import a .breadboard.json first, then use Reload.');
        return;
      }
      if (canUseFileSystemPicker()) {
        const picked = await pickProjectFile();
        if (!picked) return;
        await applyImportedText(picked.text, { name: picked.name, handle: picked.handle });
        return;
      }
      fileRef.current?.click();
    } catch (e) {
      st.toast('error', `Reload failed: ${(e as Error).message}`);
    }
  };

  const canReload = !!projectSource;

  // Short label, full story in the tooltip: the bar is for glancing at, and the
  // old full timestamp ate ~120px of it (issue #37).
  const storageShort = storage.state === 'saved' ? 'Saved locally' : storage.state === 'idle' ? 'Not saved' : '⚠ Not saved';
  const storageTitle =
    storage.state === 'saved'
      ? `Saved locally at ${new Date(storage.at).toLocaleTimeString()}`
      : storage.state === 'idle'
        ? 'Not yet written to local storage'
        : storage.message;

  return (
    <div className="toolbar" onMouseLeave={() => setMenu(null)}>
      {/* 左区 · 应用级：项目与导出。跟具体工具、模式无关。 */}
      <div className="zone zone-app">
        <div className="brand">
          <strong>Breadboard Studio</strong>
          <span className="muted">v0.1</span>
        </div>
        <div className="menu-wrap">
          <button className={menu === 'project' ? 'active' : ''} aria-expanded={menu === 'project'} onClick={() => setMenu(menu === 'project' ? null : 'project')} data-testid="menu-project">
            Project ▾
          </button>
          {menu === 'project' && (
            <div className="menu" role="menu">
              <button onClick={() => { clearProjectSource(); st.newProject(); setMenu(null); }} data-testid="menu-new">New empty project</button>
              <div className="menu-label">Examples</div>
              {EXAMPLES.map((e) => (
                <button key={e.key} onClick={() => { clearProjectSource(); st.loadExample(e.key); setMenu(null); }} data-testid={`example-${e.key}`}>
                  {e.name}
                </button>
              ))}
              <div className="menu-sep" />
              <button onClick={() => { void onImportClick(); }} data-testid="menu-import">Import .breadboard.json…</button>
              <button
                disabled={!canReload}
                onClick={() => { void onReloadFromDisk(); }}
                title={canReload ? `Re-read “${projectSource?.name}” from disk` : 'Import a project first'}
                data-testid="menu-reload"
              >
                {projectSource?.name ? `Reload “${projectSource.name}”` : 'Reload from disk'}
              </button>
              <button onClick={() => { exportJsonFile(design); setMenu(null); }} data-testid="menu-export-json">Export .breadboard.json</button>
              <button disabled={!canRestore} onClick={() => { clearProjectSource(); st.restorePrevious(); setMenu(null); }} data-testid="menu-restore">Restore previous project</button>
            </div>
          )}
          <input ref={fileRef} type="file" accept=".json,application/json" hidden data-testid="import-input" onChange={(e) => { void onImportFile(e.target.files?.[0]); e.target.value = ''; }} />
          <button
            className="icon-btn"
            disabled={!canReload}
            onClick={() => { void onReloadFromDisk(); }}
            title={
              canReload
                ? `Reload “${projectSource?.name}” from disk`
                : 'Import a .breadboard.json first, then Reload refreshes it'
            }
            aria-label="Reload project from disk"
            data-testid="reload-project"
          >
            <ReloadIcon />
          </button>
        </div>
        <div className="menu-wrap">
          <button className={menu === 'export' ? 'active' : ''} aria-expanded={menu === 'export'} onClick={() => setMenu(menu === 'export' ? null : 'export')} data-testid="menu-export">
            Export ▾
          </button>
          {menu === 'export' && (
            <div className="menu">
              <button onClick={() => { exportSvgFile(design, { showHoleLabels }); setMenu(null); }} data-testid="export-svg">SVG (with legend)</button>
              <button onClick={() => { void exportPngFile(design, { showHoleLabels }).catch((e) => st.toast('error', `PNG export failed: ${(e as Error).message}`)); setMenu(null); }} data-testid="export-png">PNG (2×)</button>
              <button onClick={() => { exportJsonFile(design); setMenu(null); }}>.breadboard.json</button>
              <div className="menu-label">SVG/PNG include the hole-label toggle, legend and unverified badges</div>
            </div>
          )}
        </div>
      </div>
      <span className="sep" />
      {/* 中区 · 编辑上下文：唯一随模式变化的一段，位置不变，工具栏因此不跳动。
          仿真不渲染任何写设计的动作，所以这里没有需要事后拒绝的按钮。 */}
      <div className="zone zone-tools">
        {mode === 'build' ? (
          <>
            <div className="tool-group" role="group" aria-label="Tools">
              <button className={tool === 'select' ? 'active' : ''} onClick={() => st.setTool('select')} title="Select/Move (V)" data-testid="tool-select">Select</button>
              <button className={tool === 'wire' ? 'active' : ''} onClick={() => st.setTool('wire')} title="Wire (W)" data-testid="tool-wire">Wire</button>
              {hasPerfboard && <button className={tool === 'solder' ? 'active' : ''} onClick={() => st.setTool('solder')} title="Solder (S): hover a pad to see its state, drag between two pads to create a solder bridge" data-testid="tool-solder">Solder</button>}
              <button className={tool === 'pan' ? 'active' : ''} onClick={() => st.setTool('pan')} title="Pan (H / Space-drag)" data-testid="tool-pan">Pan</button>
            </div>
            {tool === 'wire' && <WireOptionsMenu open={menu === 'wire'} onToggle={() => setMenu(menu === 'wire' ? null : 'wire')} onClose={() => setMenu((m) => (m === 'wire' ? null : m))} />}
            <span className="sep" />
            <button className="icon-btn" onClick={st.undo} disabled={!past} title="Undo (⌘Z)" aria-label="Undo" data-testid="undo"><UndoIcon /></button>
            <button className="icon-btn" onClick={st.redo} disabled={!future} title="Redo (⇧⌘Z)" aria-label="Redo" data-testid="redo"><RedoIcon /></button>
            <span className="sep" />
            <button className="icon-btn" onClick={st.copySelection} disabled={!selectedCount} title="Copy selected components/breadboards (⌘C)" aria-label="Copy" data-testid="copy"><CopyIcon /></button>
            <button className="icon-btn" onClick={() => st.pasteClipboard(null)} disabled={!hasClipboard} title="Paste (⌘V pastes at the hole under the pointer; the button pastes below and to the right of the original)" aria-label="Paste" data-testid="paste"><PasteIcon /></button>
          </>
        ) : mode === 'sim' ? (
          <SimulatorToolbar />
        ) : (
          <span className="muted small" data-testid="hardware-hint">Hardware: connect a real board to watch its output; the canvas is read-only</span>
        )}
      </div>
      <span className="spacer" />
      {/* 右区 · 视图与状态：模式无关，所以它在三种模式下都在同一个位置。 */}
      <div className="zone zone-view">
        <ViewMenu open={menu === 'view'} onToggle={() => setMenu(menu === 'view' ? null : 'view')} onClose={() => setMenu((m) => (m === 'view' ? null : m))} />
        <div className="zoom-cluster" role="group" aria-label="Zoom">
          <ZoomButton label="−" factor={ZOOM_STEP_OUT} title="Zoom out (hold to keep zooming)" testId="zoom-out" />
          <ZoomButton label="+" factor={ZOOM_STEP_IN} title="Zoom in (hold to keep zooming)" testId="zoom-in" />
        </div>
        <button
          className="icon-btn"
          onClick={() => canvasApi()?.rotateBy(90)}
          onContextMenu={(e) => { e.preventDefault(); canvasApi()?.rotateBy(-90); }}
          title="Rotate view 90° (right-click rotates the other way; display only, design data unchanged)"
          aria-label="Rotate view"
          data-testid="rotate-view"
        >
          <RotateIcon />
        </button>
        <button className="icon-btn" onClick={() => canvasApi()?.fit()} title="Fit all (F)" aria-label="Fit all" data-testid="fit"><FitIcon /></button>
        <ModeSwitch mode={mode} />
        <ThemeSwitch />
        <span className={`storage ${storage.state}`} title={storageTitle} data-testid="storage-status">{storageShort}</span>
      </div>
    </div>
  );
}
