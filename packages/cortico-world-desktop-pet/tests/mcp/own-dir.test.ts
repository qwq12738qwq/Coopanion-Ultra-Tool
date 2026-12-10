/**
 * 服务从自己的目录运行：代码与运行态同处一目录，入口参数按该目录绝对化。
 * 真目录、真子进程；fixture 是 `fixtures/where-server.mjs`，它回自己的 cwd 与 argv。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpRegistry } from '../../src/mcp/registry.ts';
import { writePetRecord } from '../../src/mcp/store.ts';
import type { McpServiceRecord } from '../../src/mcp/types.ts';
import { RecordingLogger } from './helpers.ts';

const WHERE = fileURLToPath(new URL('./fixtures/where-server.mjs', import.meta.url));

const dirs: string[] = [];
const registries: McpRegistry[] = [];
const ctx = { role: 'main', signal: undefined } as never;

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-own-dir-'));
  dirs.push(dir);
  return dir;
}

function record(patch: Partial<McpServiceRecord> = {}): McpServiceRecord {
  return {
    id: 'fixture',
    owner: 'pet',
    name: 'Fixture',
    transport: { kind: 'stdio', command: process.execPath, args: ['index.mjs'] },
    enabled: true,
    installedAt: new Date().toISOString(),
    ...patch,
  };
}

/** Writes a service into the workspace: its manifest there, its entry file beside it. */
function writeService(dir: string, patch: Partial<McpServiceRecord> = {}): McpServiceRecord {
  const service = record(patch);
  writePetRecord(dir, service);
  copyFileSync(WHERE, join(dir, service.id, 'index.mjs'));
  return service;
}

function makeRegistry(dir: string): McpRegistry {
  const registry = new McpRegistry({ dir, log: new RecordingLogger('test'), toolNameTaken: () => false });
  registries.push(registry);
  return registry;
}

/** Calls the fixture's `where` tool; what the child saw as cwd and argv. */
async function where(registry: McpRegistry): Promise<{ cwd: string; argv: string[] }> {
  const outcome = await registry.call('fixture', 'where', {}, ctx);
  expect(outcome.failed).toBeUndefined();
  return JSON.parse(outcome.text) as { cwd: string; argv: string[] };
}

afterEach(async () => {
  for (const registry of registries.splice(0)) await registry.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('服务从自己的目录运行', () => {
  it('子进程的 cwd 是服务目录', async () => {
    const dir = tempDir();
    writeService(dir);
    const registry = makeRegistry(dir);
    await registry.start();
    expect((await where(registry)).cwd).toBe(join(dir, 'fixture'));
  });

  it('入口参数的相对文件名解析成服务目录下的绝对路径', async () => {
    const dir = tempDir();
    writeService(dir);
    const registry = makeRegistry(dir);
    await registry.start();
    const seen = await where(registry);
    expect(seen.argv[0]).toBe(join(dir, 'fixture', 'index.mjs'));
    expect(existsSync(seen.argv[0])).toBe(true);
    expect(seen.argv.slice(1)).toEqual([]);
  });
});
