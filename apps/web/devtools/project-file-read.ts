/**
 * Dev-only: resolve / re-read a .breadboard.json under known workspace roots
 * so the UI Reload button works after a plain file-input import (no File
 * System Access handle) — typical when Studio runs inside an embedded browser.
 */
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, join, normalize, sep } from 'node:path';

export type ReadOk = { ok: true; path: string; name: string; text: string };
export type ReadErr = { ok: false; status: 400 | 403 | 404; error: string };
export type ReadOutcome = ReadOk | ReadErr;

const NAME_OK = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/;

function underRoot(absFile: string, absRoot: string): boolean {
  const file = normalize(absFile);
  const root = normalize(absRoot.endsWith(sep) ? absRoot : absRoot + sep);
  return file === normalize(absRoot) || file.startsWith(root);
}

function safeReal(p: string): string | null {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

function walkJson(dir: string, depth: number, out: string[]): void {
  if (depth < 0 || !existsSync(dir)) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkJson(p, depth - 1, out);
    else if (e.isFile() && e.name.endsWith('.json')) out.push(p);
  }
}

export function resolveProjectByName(name: string, roots: string[]): ReadOutcome {
  if (!NAME_OK.test(name)) return { ok: false, status: 400, error: 'Invalid file name' };
  const hits: string[] = [];
  for (const root of roots) {
    const realRoot = safeReal(root);
    if (!realRoot || !statSync(realRoot).isDirectory()) continue;
    const direct = join(realRoot, name);
    if (existsSync(direct) && statSync(direct).isFile()) {
      const abs = safeReal(direct);
      if (abs && underRoot(abs, realRoot)) hits.push(abs);
      continue;
    }
    const found: string[] = [];
    walkJson(realRoot, 3, found);
    for (const f of found) {
      if (basename(f) !== name) continue;
      const abs = safeReal(f);
      if (abs && underRoot(abs, realRoot)) hits.push(abs);
    }
  }
  const uniq = [...new Set(hits)];
  if (uniq.length === 0) return { ok: false, status: 404, error: `No ${name} under workspace design folders` };
  if (uniq.length > 1) {
    return {
      ok: false,
      status: 400,
      error: `Several files named ${name}; open via path. Candidates: ${uniq.join(' | ')}`
    };
  }
  return readProjectPath(uniq[0]!, roots);
}

export function readProjectPath(path: string, roots: string[]): ReadOutcome {
  if (!path || typeof path !== 'string') return { ok: false, status: 400, error: 'Missing path' };
  const abs = safeReal(path);
  if (!abs) return { ok: false, status: 404, error: 'File not found' };
  const allowed = roots
    .map((r) => safeReal(r))
    .filter((r): r is string => !!r);
  if (!allowed.some((r) => underRoot(abs, r))) {
    return { ok: false, status: 403, error: 'Path is outside allowed design folders' };
  }
  if (!statSync(abs).isFile()) return { ok: false, status: 404, error: 'Not a file' };
  if (!abs.endsWith('.json')) return { ok: false, status: 403, error: 'Only .json designs' };
  try {
    const text = readFileSync(abs, 'utf8');
    return { ok: true, path: abs, name: basename(abs), text };
  } catch (e) {
    return { ok: false, status: 404, error: (e as Error).message };
  }
}
