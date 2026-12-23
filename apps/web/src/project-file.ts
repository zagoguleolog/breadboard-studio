/**
 * Keep a link to the last imported .breadboard.json so Reload re-reads it.
 *
 * Priority when reloading:
 * 1. Chromium `FileSystemFileHandle` (same path, no dialog)
 * 2. Dev server `/__bbs/project-file` by remembered absolute path or basename
 * 3. Otherwise Reload asks the user to pick the file again
 */

export type ProjectSource = {
  name: string;
  /** Present when Import used `showOpenFilePicker`. */
  handle: FileSystemFileHandle | null;
  /** Absolute path from pnpm `dev` resolve (works without a Chromium file handle). */
  diskPath: string | null;
};

type Listener = (source: ProjectSource | null) => void;

const SESSION_KEY = 'breadboard-studio.v1.projectSource';

let source: ProjectSource | null = null;
const listeners = new Set<Listener>();

function session(): Storage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

function persistMeta(next: ProjectSource | null): void {
  const s = session();
  if (!s) return;
  try {
    if (!next) {
      s.removeItem(SESSION_KEY);
      return;
    }
    s.setItem(SESSION_KEY, JSON.stringify({ name: next.name, diskPath: next.diskPath }));
  } catch {
    // private mode / quota — in-memory link still works for this tab
  }
}

function restoreMeta(): ProjectSource | null {
  const s = session();
  if (!s) return null;
  try {
    const raw = s.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { name?: string; diskPath?: string | null };
    if (!parsed.name || typeof parsed.name !== 'string') return null;
    return { name: parsed.name, handle: null, diskPath: parsed.diskPath ?? null };
  } catch {
    return null;
  }
}

source = restoreMeta();

export function getProjectSource(): ProjectSource | null {
  return source;
}

export function setProjectSource(next: ProjectSource | null): void {
  source = next;
  persistMeta(next);
  for (const fn of listeners) fn(source);
}

export function clearProjectSource(): void {
  setProjectSource(null);
}

export function subscribeProjectSource(fn: Listener): () => void {
  listeners.add(fn);
  fn(source);
  return () => {
    listeners.delete(fn);
  };
}

export function canUseFileSystemPicker(): boolean {
  return typeof window !== 'undefined' && typeof window.showOpenFilePicker === 'function';
}

const OPEN_OPTS: OpenFilePickerOptions = {
  multiple: false,
  types: [
    {
      description: 'Breadboard design',
      accept: { 'application/json': ['.json', '.breadboard.json'] }
    }
  ]
};

/** Open via the system picker and return text + handle. Throws / returns null on cancel. */
export async function pickProjectFile(): Promise<{ text: string; name: string; handle: FileSystemFileHandle } | null> {
  const open = window.showOpenFilePicker;
  if (typeof open !== 'function') return null;
  try {
    const [handle] = await open(OPEN_OPTS);
    const file = await handle.getFile();
    const text = await file.text();
    return { text, name: file.name || handle.name, handle };
  } catch (e) {
    if (e instanceof DOMException && (e.name === 'AbortError' || e.name === 'NotAllowedError')) return null;
    throw e;
  }
}

type DevRead = { ok: true; path: string; name: string; text: string } | { ok: false; error: string };

async function fetchDevProject(query: string): Promise<DevRead | null> {
  try {
    const res = await fetch(`/__bbs/project-file?${query}`);
    if (res.status === 404) return null;
    const body = (await res.json()) as DevRead;
    return body;
  } catch {
    return null;
  }
}

/** After Import: try to bind a disk path via the `dev` middleware (by file name). */
export async function linkDiskPathByName(name: string): Promise<string | null> {
  const body = await fetchDevProject(`name=${encodeURIComponent(name)}`);
  if (body && body.ok) return body.path;
  return null;
}

/**
 * Re-read the linked file. Order: File System handle → `dev` path → `dev` name.
 * Returns null if nothing can be read silently (caller may open a picker).
 */
export async function readProjectSource(): Promise<{ text: string; name: string; diskPath?: string | null } | null> {
  const cur = source;
  if (!cur) return null;

  if (cur.handle) {
    const handle = cur.handle;
    const perm = await handle.queryPermission({ mode: 'read' });
    if (perm !== 'granted') {
      const next = await handle.requestPermission({ mode: 'read' });
      if (next !== 'granted') return null;
    }
    const file = await handle.getFile();
    return { text: await file.text(), name: file.name || handle.name, diskPath: cur.diskPath };
  }

  if (cur.diskPath) {
    const body = await fetchDevProject(`path=${encodeURIComponent(cur.diskPath)}`);
    if (body && body.ok) return { text: body.text, name: body.name, diskPath: body.path };
  }

  const byName = await fetchDevProject(`name=${encodeURIComponent(cur.name)}`);
  if (byName && byName.ok) {
    setProjectSource({ ...cur, diskPath: byName.path });
    return { text: byName.text, name: byName.name, diskPath: byName.path };
  }

  return null;
}
