import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearProjectSource,
  getProjectSource,
  readProjectSource,
  setProjectSource,
  subscribeProjectSource
} from './project-file';

afterEach(() => {
  clearProjectSource();
});

describe('project-file source link', () => {
  it('notifies subscribers when the linked file changes', () => {
    const seen: (string | null)[] = [];
    const unsub = subscribeProjectSource((s) => seen.push(s?.name ?? null));
    setProjectSource({ name: 'a.breadboard.json', handle: null, diskPath: null });
    setProjectSource({ name: 'b.breadboard.json', handle: null, diskPath: null });
    clearProjectSource();
    unsub();
    expect(seen).toEqual([null, 'a.breadboard.json', 'b.breadboard.json', null]);
  });

  it('readProjectSource re-reads through the handle', async () => {
    const handle = {
      kind: 'file' as const,
      name: 'hello.breadboard.json',
      queryPermission: vi.fn(async () => 'granted' as PermissionState),
      requestPermission: vi.fn(async () => 'granted' as PermissionState),
      getFile: vi.fn(async () => new File(['{"ok":true}'], 'hello.breadboard.json', { type: 'application/json' }))
    };
    setProjectSource({ name: 'hello.breadboard.json', handle: handle as unknown as FileSystemFileHandle, diskPath: null });
    const again = await readProjectSource();
    expect(again).toEqual({ text: '{"ok":true}', name: 'hello.breadboard.json', diskPath: null });
    expect(handle.getFile).toHaveBeenCalledOnce();
    expect(getProjectSource()?.name).toBe('hello.breadboard.json');
  });
});
