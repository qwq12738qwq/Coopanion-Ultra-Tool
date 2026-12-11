/**
 * 服务调用的生命周期帧：`call()` 开始与结束各发一帧，`seq` 配对并发调用，
 * 管理操作（注册、注销、状态读取）不发帧。fixture 是真子进程（`fixtures/server.mjs`）。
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
async function setup(dir: string, opts: { throwOnFrame?: boolean } = {}) {
  const frames: McpCallFrame[] = [];
  const registry = new McpRegistry({
    dir,
    log: new RecordingLogger('test'),
    toolNameTaken: () => false,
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

  it('注册、注销与状态读取不发帧，只有真正调用才发', async () => {
    const dir = mcpDir();
    const { registry, frames } = await setup(dir);
    const registered = await registry.register({
      id: 'mine', owner: 'pet', name: 'Mine',
      transport: { kind: 'stdio', command: process.execPath, args: [SERVER] },
      enabled: true, installedAt: new Date().toISOString(),
    });
    expect(registered.ok).toBe(true);
    registry.services();
    expect(frames).toEqual([]);
    await registry.call('mine', 'echo', {}, ctx);
    expect(frames.map((f) => f.state)).toEqual(['start', 'done']);
    const removed = await registry.unregister('mine');
    expect(removed.ok).toBe(true);
    expect(frames).toHaveLength(2);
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
