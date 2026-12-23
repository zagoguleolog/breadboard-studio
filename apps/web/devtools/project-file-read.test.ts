import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readProjectPath, resolveProjectByName } from './project-file-read';

describe('project-file-read', () => {
  it('resolves a unique basename under roots and reads text', () => {
    const root = mkdtempSync(join(tmpdir(), 'bbs-proj-'));
    const nested = join(root, 'designs');
    mkdirSync(nested);
    writeFileSync(join(nested, 'hello_leds.breadboard.json'), '{"schema_version":"1.2"}\n', 'utf8');
    const r = resolveProjectByName('hello_leds.breadboard.json', [root]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.name).toBe('hello_leds.breadboard.json');
    expect(r.text).toContain('schema_version');
  });

  it('rejects paths outside roots', () => {
    const root = mkdtempSync(join(tmpdir(), 'bbs-proj-'));
    const outside = mkdtempSync(join(tmpdir(), 'bbs-out-'));
    const file = join(outside, 'x.json');
    writeFileSync(file, '{}', 'utf8');
    const r = readProjectPath(file, [root]);
    expect(r).toMatchObject({ ok: false, status: 403 });
  });
});
