/**
 * 运行目录：服务从 `<runtimeDir>/<id>/` 跑，入口参数绝对化，旧运行态从工作区搬到运行目录。
 * 真目录、真子进程；fixture 是 `fixtures/where-server.mjs`，它回自己的 cwd 与 argv。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpRegistry } from '../../src/mcp/registry.ts';
import { moveMcpRuntime, writePetRecord } from '../../src/mcp/store.ts';
import type { McpServiceRecord } from '../../src/mcp/types.ts';
import { RecordingLogger } from './helpers.ts';

const WHERE = fileURLToPath(new URL('./fixtures/where-server.mjs', import.meta.url));

const dirs: string[] = [];
const registries: McpRegistry[] = [];
const ctx = { role: 'main', signal: undefined } as never;

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-runtime-'));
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

function makeRegistry(dir: string, runtimeDir?: string): McpRegistry {
  const registry = new McpRegistry({
    dir,
    ...(runtimeDir ? { runtimeDir } : {}),
    log: new RecordingLogger('test'),
    toolNameTaken: () => false,
  });
  registries.push(registry);
  return registry;
}

/** Writes a service into the workspace: its manifest there, its entry file beside it. */
function writeService(dir: string, patch: Partial<McpServiceRecord> = {}): McpServiceRecord {
  const service = record(patch);
  writePetRecord(dir, service);
  copyFileSync(WHERE, join(dir, service.id, 'index.mjs'));
  return service;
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

describe('运行目录', () => {
  it('子进程的 cwd 是运行目录，不是工作区里的服务目录', async () => {
    const dir = tempDir();
    const runtimeDir = join(tempDir(), 'mcp-runtime');
    writeService(dir);
    const registry = makeRegistry(dir, runtimeDir);
    await registry.start();
    const seen = await where(registry);
    expect(seen.cwd).toBe(join(runtimeDir, 'fixture'));
    expect(seen.cwd).not.toBe(join(dir, 'fixture'));
  });

  it('入口参数的相对文件名解析成工作区里的绝对路径', async () => {
    const dir = tempDir();
    const runtimeDir = join(tempDir(), 'mcp-runtime');
    writeService(dir);
    const registry = makeRegistry(dir, runtimeDir);
    await registry.start();
    const seen = await where(registry);
    expect(seen.argv[0]).toBe(join(dir, 'fixture', 'index.mjs'));
    expect(existsSync(seen.argv[0])).toBe(true);
    // 参数本身不变，只是路径换了写法
    expect(seen.argv.slice(1)).toEqual([]);
  });

  it('运行目录不存在时在服务启动前建好', async () => {
    const dir = tempDir();
    const runtimeDir = join(tempDir(), 'missing', 'mcp-runtime');
    writeService(dir);
    const registry = makeRegistry(dir, runtimeDir);
    await registry.start();
    expect(existsSync(join(runtimeDir, 'fixture'))).toBe(true);
    expect((await registry.services()).find((s) => s.id === 'fixture')!.status).toBe('ready');
  });

  it('把已有的 chrome-profile 从工作区搬进运行目录，源码不动；再搬一次是 no-op', () => {
    const dir = tempDir();
    const runtimeDir = join(tempDir(), 'mcp-runtime');
    const service = join(dir, 'site');
    mkdirSync(join(service, 'chrome-profile', 'Default'), { recursive: true });
    writeFileSync(join(service, 'chrome-profile', 'Default', 'Cookies'), 'signed-in');
    writeFileSync(join(service, 'SingletonLock'), 'lock');
    for (const name of ['index.mjs', 'manifest.json', 'DEV.md']) writeFileSync(join(service, name), name);

    expect(moveMcpRuntime(dir, runtimeDir)).toEqual({ moved: true, error: null });
    expect(existsSync(join(service, 'chrome-profile'))).toBe(false);
    expect(existsSync(join(service, 'SingletonLock'))).toBe(false);
    expect(readFileSync(join(runtimeDir, 'site', 'chrome-profile', 'Default', 'Cookies'), 'utf8')).toBe('signed-in');
    expect(readFileSync(join(runtimeDir, 'site', 'SingletonLock'), 'utf8')).toBe('lock');
    for (const name of ['index.mjs', 'manifest.json', 'DEV.md']) expect(existsSync(join(service, name))).toBe(true);

    expect(moveMcpRuntime(dir, runtimeDir)).toEqual({ moved: false, error: null });
    expect(readFileSync(join(runtimeDir, 'site', 'chrome-profile', 'Default', 'Cookies'), 'utf8')).toBe('signed-in');
  });

  it('注册表启动后工作区里不再有运行态文件，服务照常可用', async () => {
    const dir = tempDir();
    const runtimeDir = join(tempDir(), 'mcp-runtime');
    writeService(dir);
    mkdirSync(join(dir, 'fixture', 'chrome-profile'), { recursive: true });
    writeFileSync(join(dir, 'fixture', 'chrome-profile', 'SingletonLock'), 'lock');
    const registry = makeRegistry(dir, runtimeDir);
    await registry.start();
    expect(existsSync(join(dir, 'fixture', 'chrome-profile'))).toBe(false);
    expect(existsSync(join(runtimeDir, 'fixture', 'chrome-profile', 'SingletonLock'))).toBe(true);
    expect((await where(registry)).cwd).toBe(join(runtimeDir, 'fixture'));
  });

  it('运行态搬不动时只记 warn，服务照常从自己的目录启动', async () => {
    const dir = tempDir();
    const runtimeRoot = tempDir();
    writeService(dir);
    mkdirSync(join(dir, 'fixture', 'chrome-profile'), { recursive: true });
    writeFileSync(join(dir, 'fixture', 'chrome-profile', 'Cookies'), 'signed-in');
    // 运行目录的位置被一个文件占住：迁移与服务目录都建不出来
    writeFileSync(join(runtimeRoot, 'fixture'), 'a file where the directory has to be');
    const log = new RecordingLogger('test');
    const registry = new McpRegistry({ dir, runtimeDir: runtimeRoot, log, toolNameTaken: () => false });
    registries.push(registry);
    await registry.start();
    expect((await registry.services()).find((s) => s.id === 'fixture')!.status).toBe('ready');
    expect(log.warns.some((w) => w.includes('MCP 运行态没有全部搬进运行目录'))).toBe(true);
    expect(log.warns.some((w) => w.includes('运行目录') && w.includes('建不出来'))).toBe(true);
    // 搬不走就不动它，下一次启动再试
    expect(existsSync(join(dir, 'fixture', 'chrome-profile', 'Cookies'))).toBe(true);
    expect((await where(registry)).cwd).toBe(join(dir, 'fixture'));
  });
});
