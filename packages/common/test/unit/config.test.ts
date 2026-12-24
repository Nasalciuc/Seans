import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { csv, loadConfig, port } from '../../src/config.js';

describe('loadConfig', () => {
  it('fills defaults and converts types', () => {
    const schema = z.object({ PORT: port(3000), LIST: csv() });
    expect(loadConfig(schema, { LIST: 'a, b,,c' })).toEqual({ PORT: 3000, LIST: ['a', 'b', 'c'] });
  });

  it('reads secrets from files', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'cfg-')), 'secret');
    writeFileSync(file, 'from-a-file\n');
    const schema = z.object({ SECRET: z.string() });
    const env = { SECRET_FILE: file, PIP_CONFIG_FILE: '/no/such/file' };
    expect(loadConfig(schema, env)).toEqual({ SECRET: 'from-a-file' });
  });

  it('names what is wrong without printing the value', () => {
    const schema = z.object({ SECRET: z.string().min(32) });
    const load = () => loadConfig(schema, { SECRET: 'hunter2' });
    expect(load).toThrow(/SECRET/);
    expect(load).not.toThrow(/hunter2/);
  });
});
