/**
 * 生命周期帧：`call()` 与实际执行的注册/安装/注销/卸载各发开始与结束一对帧，`seq` 配对并发
 * 操作；前置校验拒绝的管理操作、状态读取与内部自动重启不发帧。fixture 是真子进程
 * （`fixtures/server.mjs`）。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpRegistry } from '../../src/mcp/registry.ts';
import { writeRecords } from '../../src/mcp/store.ts';
import type { McpCallFrame, McpServiceRecord } from '../../src/mcp/types.ts';
import { RecordingLogger } from './helpers.ts';

const SERVER = fileURLToPath(new URL('./fixtures/server.mjs', import.meta.url));
const ctx = { role: 'main', signal: undefined } as never;

const dirs: string[] = [];
const registries: McpRegistry[] = [];

function mcpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-frames-'));
  dirs.push(dir);
  return dir;
}

function record(patch: Partial<McpServiceRecord> = {}): McpServiceRecord {
  return {
    id: 'fixture',
    owner: 'user',
    name: 'Fixture',
    transport: { kind: 'stdio', command: process.execPath, args: [SERVER] },
    enabled: true,
    installedAt: new Date().toISOString(),
    ...patch,
  };
}

/** 起一个带帧记录的注册表；`throwOnFrame` 让发帧回调抛错，看调用本身是否受影响。 */
async function setup(dir: string, opts: { throwOnFrame?: boolean; restartDelays?: readonly number[] } = {}) {
  const frames: McpCallFrame[] = [];
  const registry = new McpRegistry({
    dir,
    log: new RecordingLogger('test'),
    toolNameTaken: () => false,
    ...(opts.restartDelays ? { restartDelays: opts.restartDelays } : {}),
    onCall: (frame) => {
      frames.push(frame);
      if (opts.throwOnFrame) throw new Error('frame sink broke');
    },
  });
  registries.push(registry);
  await registry.start();
  return { registry, frames };
}

afterEach(async () => {
  for (const registry of registries.splice(0)) await registry.stop();
});

describe('调用生命周期帧', () => {
  it('成功调用发 start→done，service/tool/seq 对应这次调用，回执不变', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const { registry, frames } = await setup(dir);
    const outcome = await registry.call('fixture', 'echo', { text: 'hi' }, ctx);
    expect(outcome).toEqual({ text: '{"text":"hi"}' });
    expect(frames).toHaveLength(2);
    expect(frames[0]).toMatchObject({ t: 'mcp-call', state: 'start', service: 'fixture', tool: 'echo' });
    expect(frames[1]).toMatchObject({ t: 'mcp-call', state: 'done', service: 'fixture', tool: 'echo' });
    expect(frames[1]!.seq).toBe(frames[0]!.seq);
  });

  it('回执标 failed 时结束帧是 fail', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const { registry, frames } = await setup(dir);
    const outcome = await registry.call('fixture', 'fail', {}, ctx);
    expect(outcome).toEqual({ text: 'the tool refused', failed: true });
    expect(frames.map((f) => f.state)).toEqual(['start', 'fail']);
    expect(frames.every((f) => f.service === 'fixture' && f.tool === 'fail')).toBe(true);
    expect(frames[1]!.seq).toBe(frames[0]!.seq);
  });

  it('不存在的服务也成对发帧并以 fail 收尾', async () => {
    const dir = mcpDir();
    const { registry, frames } = await setup(dir);
    const outcome = await registry.call('ghost', 'echo', {}, ctx);
    expect(outcome.failed).toBe(true);
    expect(frames).toHaveLength(2);
    expect(frames[0]).toMatchObject({ state: 'start', service: 'ghost', tool: 'echo' });
    expect(frames[1]).toMatchObject({ state: 'fail', service: 'ghost', tool: 'echo' });
    expect(frames[1]!.seq).toBe(frames[0]!.seq);
  });

  it('连续调用的 seq 单调递增', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const { registry, frames } = await setup(dir);
    await registry.call('fixture', 'echo', {}, ctx);
    await registry.call('fixture', 'echo', {}, ctx);
    const starts = frames.filter((f) => f.state === 'start');
    expect(starts).toHaveLength(2);
    expect(starts[1]!.seq).toBe(starts[0]!.seq + 1);
  });

  it('并发两条调用各按自己的 seq 配对，service 不串', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record(), record({ id: 'other', name: 'Other' })]);
    const { registry, frames } = await setup(dir);
    const slow = registry.call('fixture', 'slow', { ms: 80 }, ctx);
    const fast = registry.call('other', 'slow', { ms: 5 }, ctx);
    const [slowOutcome, fastOutcome] = await Promise.all([slow, fast]);
    expect(slowOutcome.text).toBe('waited 80 ms');
    expect(fastOutcome.text).toBe('waited 5 ms');
    const starts = frames.filter((f) => f.state === 'start');
    const dones = frames.filter((f) => f.state === 'done');
    expect(starts).toHaveLength(2);
    expect(dones).toHaveLength(2);
    // 先结束的是后开始的 fast；结束帧靠 seq 认回自己那次调用
    expect(dones[0]).toMatchObject({ service: 'other', tool: 'slow' });
    expect(dones[0]!.seq).toBe(starts[1]!.seq);
    expect(dones[1]).toMatchObject({ service: 'fixture', tool: 'slow' });
    expect(dones[1]!.seq).toBe(starts[0]!.seq);
    expect(starts[1]!.seq).toBe(starts[0]!.seq + 1);
  });

  it('register 成功发 start→done，tool 是操作名本身，seq 配对', async () => {
    const dir = mcpDir();
    const { registry, frames } = await setup(dir);
    const result = await registry.register({
      id: 'mine', owner: 'pet', name: 'Mine',
      transport: { kind: 'stdio', command: process.execPath, args: [SERVER] },
      enabled: true, installedAt: new Date().toISOString(),
    });
    expect(result.ok).toBe(true);
    expect(frames).toHaveLength(2);
    expect(frames[0]).toMatchObject({ t: 'mcp-call', state: 'start', service: 'mine', tool: 'register' });
    expect(frames[1]).toMatchObject({ t: 'mcp-call', state: 'done', service: 'mine', tool: 'register' });
    expect(frames[1]!.seq).toBe(frames[0]!.seq);
  });

  it('语法坏服务的 register 发 start→fail，原失败回执文本不变', async () => {
    const dir = mcpDir();
    const { registry, frames } = await setup(dir);
    const result = await registry.register({
      id: 'bad', owner: 'pet', name: 'Bad',
      transport: { kind: 'stdio', command: process.execPath, args: ['entry.mjs'] },
      enabled: true, installedAt: new Date().toISOString(),
    }, { entry: 'export const broken = ;\n' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/^The service bad did not start: /);
    expect(frames.map((f) => f.state)).toEqual(['start', 'fail']);
    expect(frames.every((f) => f.service === 'bad' && f.tool === 'register')).toBe(true);
    expect(frames[1]!.seq).toBe(frames[0]!.seq);
  });

  it('install 成功发 start→done，tool 是操作名本身', async () => {
    const dir = mcpDir();
    const { registry, frames } = await setup(dir);
    const result = await registry.install(record({ id: 'third', name: 'Third' }));
    expect(result.ok).toBe(true);
    expect(frames.map((f) => f.state)).toEqual(['start', 'done']);
    expect(frames.every((f) => f.service === 'third' && f.tool === 'install')).toBe(true);
    expect(frames[1]!.seq).toBe(frames[0]!.seq);
  });

  it('unregister 发 start→done，tool 是操作名本身', async () => {
    const dir = mcpDir();
    const { registry, frames } = await setup(dir);
    await registry.register({
      id: 'mine', owner: 'pet', name: 'Mine',
      transport: { kind: 'stdio', command: process.execPath, args: [SERVER] },
      enabled: true, installedAt: new Date().toISOString(),
    });
    frames.length = 0;
    const result = await registry.unregister('mine');
    expect(result.ok).toBe(true);
    expect(frames.map((f) => f.state)).toEqual(['start', 'done']);
    expect(frames.every((f) => f.service === 'mine' && f.tool === 'unregister')).toBe(true);
    expect(frames[1]!.seq).toBe(frames[0]!.seq);
  });

  it('uninstall 发 start→done，tool 是操作名本身', async () => {
    const dir = mcpDir();
    const { registry, frames } = await setup(dir);
    await registry.install(record({ id: 'third', name: 'Third' }));
    frames.length = 0;
    const result = await registry.uninstall('third');
    expect(result.ok).toBe(true);
    expect(frames.map((f) => f.state)).toEqual(['start', 'done']);
    expect(frames.every((f) => f.service === 'third' && f.tool === 'uninstall')).toBe(true);
    expect(frames[1]!.seq).toBe(frames[0]!.seq);
  });

  it('管理操作与调用共用 seq 连续递增，状态读取不发帧', async () => {
    const dir = mcpDir();
    const { registry, frames } = await setup(dir);
    await registry.register({
      id: 'mine', owner: 'pet', name: 'Mine',
      transport: { kind: 'stdio', command: process.execPath, args: [SERVER] },
      enabled: true, installedAt: new Date().toISOString(),
    });
    registry.services();
    await registry.call('mine', 'echo', {}, ctx);
    await registry.unregister('mine');
    expect(frames).toHaveLength(6);
    const starts = frames.filter((f) => f.state === 'start');
    expect(starts.map((f) => f.tool)).toEqual(['register', 'echo', 'unregister']);
    expect(starts[1]!.seq).toBe(starts[0]!.seq + 1);
    expect(starts[2]!.seq).toBe(starts[1]!.seq + 1);
  });

  it('快拒路径不发帧：重复 install 同一个 id', async () => {
    const dir = mcpDir();
    const { registry, frames } = await setup(dir);
    await registry.install(record({ id: 'third', name: 'Third' }));
    frames.length = 0;
    const again = await registry.install(record({ id: 'third', name: 'Third' }));
    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.reason).toMatch(/already installed/);
    expect(frames).toEqual([]);
  });

  it('快拒路径不发帧：register 覆盖使用者安装的服务被拒', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const { registry, frames } = await setup(dir);
    const result = await registry.register({
      id: 'fixture', owner: 'pet', name: 'Clash',
      transport: { kind: 'stdio', command: process.execPath, args: [SERVER] },
      enabled: true, installedAt: new Date().toISOString(),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/installed by the user/);
    expect(frames).toEqual([]);
  });

  it('内部自动重启与批量启动不发帧，只有触发它的调用本身发帧', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const { registry, frames } = await setup(dir, { restartDelays: [20, 40, 80] });
    // setup 里的批量 start() 已起服务，没有发任何帧
    expect(frames).toEqual([]);
    await registry.call('fixture', 'boom', {}, ctx);
    await expect.poll(() => registry.services().find((s) => s.id === 'fixture')?.status).toBe('ready');
    expect(frames.map((f) => [f.state, f.tool])).toEqual([['start', 'boom'], ['fail', 'boom']]);
  });

  it('发帧回调抛错不改变调用结果', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const { registry, frames } = await setup(dir, { throwOnFrame: true });
    const outcome = await registry.call('fixture', 'echo', { text: 'hi' }, ctx);
    expect(outcome).toEqual({ text: '{"text":"hi"}' });
    expect(frames.map((f) => f.state)).toEqual(['start', 'done']);
  });
});
