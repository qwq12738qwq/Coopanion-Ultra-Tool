/**
 * MCP 挂进 World 的那几处：`tools()` 带上服务工具、注册表读不出来时仍返回自己的工具、
 * `envPromptVars()` 的 `pet.mcp`、以及在 `mcpDir` 里放一个真服务时从头走通一遍。
 *
 * 前三组用替身注册表，因为要断言的正是“注册表坏掉时 World 还在”；最后一组用真注册表加
 * `fixtures/server.mjs`，证明 `mcpDir` → 注册表 → 工具表这条链路是通的。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToolDef, WorldHost } from 'cortico/core/types.ts';
import { DESKTOP_PET_DEFAULTS, type DesktopPetConfigSection } from '../../src/config.ts';
import { DesktopPetWorld, type DesktopPetWorldOptions } from '../../src/world.ts';
import type { McpRegistry } from '../../src/mcp/registry.ts';
import { writeRecords } from '../../src/mcp/store.ts';
import type { McpServiceRecord } from '../../src/mcp/types.ts';
import { FakeHost } from '../helpers/fake-host.ts';

const SERVER = fileURLToPath(new URL('./fixtures/server.mjs', import.meta.url));

const dirs: string[] = [];
const worlds: DesktopPetWorld[] = [];

afterEach(async () => {
  for (const world of worlds.reverse()) await world.stop();
  worlds.length = 0;
  for (const dir of dirs.reverse()) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pet-mcp-'));
  dirs.push(dir);
  return dir;
}

function makeWorld(extra: Partial<DesktopPetWorldOptions> = {}): DesktopPetWorld {
  const cfg = structuredClone(DESKTOP_PET_DEFAULTS);
  cfg.enabled = true;
  cfg.port = 0;
  cfg.window.enabled = false;
  cfg.asr.enabled = false;
  const dir = tempDir();
  const world = new DesktopPetWorld({
    cfg: cfg as DesktopPetConfigSection, timezone: 'Asia/Shanghai',
    persist: () => {},
    runtimesRoot: () => join(dir, 'runtimes'),
    modelsDir: () => join(dir, 'models'),
    ...extra,
  });
  worlds.push(world);
  return world;
}

const toolNames = (world: DesktopPetWorld) => world.tools().map((t) => t.name);

/** A registry stand-in: the World reads only `toolDefs`, `services` and `dirOf` from it. */
function fakeRegistry(patch: { tools?: ToolDef[]; services?: unknown[]; throws?: boolean } = {}): McpRegistry {
  const tools = patch.tools ?? [mcpTool('mcp_fixture_echo')];
  return {
    toolDefs: () => {
      if (patch.throws) throw new Error('registry is broken');
      return tools;
    },
    services: () => patch.services ?? [serviceState()],
    dirOf: (id: string) => `/tmp/mcp/${id}`,
    // the World stops it on the way out; the stand-in has nothing to close
    stop: async () => {},
    start: async () => {},
  } as unknown as McpRegistry;
}

function mcpTool(name: string): ToolDef {
  return { name, tags: ['read'], description: 'Echo the arguments back.', parameters: { type: 'object', properties: {} }, handler: async () => ({ text: 'ok' }) };
}

function serviceState(patch: Partial<{ id: string; name: string; owner: 'pet' | 'user'; status: string; error: string | null; tools: unknown[] }> = {}) {
  return {
    id: 'fixture', owner: 'user', name: 'Fixture', enabled: true,
    installedAt: new Date().toISOString(), transport: 'stdio', status: 'ready', error: null,
    tools: [{ name: 'echo', worldName: 'mcp_fixture_echo', description: 'Echo the arguments back.', tags: ['read'] }],
    ...patch,
  };
}

/** Puts `registry` in place of the World's own; the hook is what is under test, not the registry. */
const useRegistry = (world: DesktopPetWorld, registry: McpRegistry): void => {
  (world as unknown as { mcp: McpRegistry | null }).mcp = registry;
};

describe('tools()', () => {
  it('keeps the pet tools and adds the tools of every running service', async () => {
    const world = makeWorld();
    await world.start(new FakeHost());
    expect(toolNames(world)).not.toContain('mcp_fixture_echo');
    useRegistry(world, fakeRegistry());
    const names = toolNames(world);
    expect(names).toContain('pet_say');
    expect(names).toContain('pet_see_self');
    expect(names).toContain('mcp_fixture_echo');
  });

  it('answers with the pet tools alone while the registry throws, and does not throw', async () => {
    const world = makeWorld();
    await world.start(new FakeHost());
    useRegistry(world, fakeRegistry({ throws: true }));
    const before = toolNames(world);
    expect(before).toContain('pet_say');
    expect(before.some((name) => name.startsWith('mcp_') && name !== 'mcp_register' && name !== 'mcp_unregister' && name !== 'mcp_list' && name !== 'mcp_call')).toBe(false);
  });

  it('reports a pet or computer-use name as taken and an MCP name as free', async () => {
    const world = makeWorld();
    await world.start(new FakeHost());
    // the registry asks this for each tool it would mount; an MCP name must come back free, or every service
    // tool would clash with the copy the previous rebuild left behind
    const taken = (world as unknown as { toolNameTaken(name: string): boolean }).toolNameTaken.bind(world);
    expect(taken('pet_say')).toBe(true);
    expect(taken('pet_cua_screenshot')).toBe(true);
    expect(taken('pet_cua_open_settings')).toBe(true);
    expect(taken('mcp_fixture_echo')).toBe(false);
  });
});

describe('{{pet.mcp}}', () => {
  it('names each service, who installed it, its state and its tools', async () => {
    const world = makeWorld();
    await world.start(new FakeHost());
    useRegistry(world, fakeRegistry({
      services: [
        serviceState({ id: 'notes', name: 'Notes', owner: 'pet' }),
        serviceState({ id: 'mail', name: 'Mail', owner: 'user', status: 'error', error: 'exited with code 1', tools: [] }),
      ],
    }));
    const vars = await world.envPromptVars();
    const mcp = vars['pet.mcp'];
    expect(mcp).toContain('notes');
    expect(mcp).toContain('Notes');
    expect(mcp).toContain('mcp_fixture_echo');
    expect(mcp).toContain('mail');
    expect(mcp).toContain('exited with code 1');
    // the two owners read differently: only one of them may be changed by the bot
    expect(mcp).toContain('桌宠注册');
    expect(mcp).toContain('使用者安装');
  });

  it('is empty without a service, so its line in the template disappears', async () => {
    const world = makeWorld();
    await world.start(new FakeHost());
    expect((await world.envPromptVars())['pet.mcp']).toBe('');
    useRegistry(world, fakeRegistry({ services: [] }));
    expect((await world.envPromptVars())['pet.mcp']).toBe('');
  });
});

describe('a service in mcpDir', () => {
  const record = (patch: Partial<McpServiceRecord> = {}): McpServiceRecord => ({
    id: 'fixture', owner: 'user', name: 'Fixture',
    transport: { kind: 'stdio', command: process.execPath, args: [SERVER] },
    enabled: true, installedAt: new Date().toISOString(), ...patch,
  });

  it('reaches the tool table through start()', async () => {
    const mcpDir = tempDir();
    writeRecords(mcpDir, [record()]);
    const world = makeWorld({ mcpDir });
    await world.start(new FakeHost() as WorldHost);
    expect(toolNames(world)).toContain('mcp_fixture_echo');
    const mcp = (await world.envPromptVars())['pet.mcp'];
    expect(mcp).toContain('fixture');
    expect(mcp).toContain('mcp_fixture_echo');
  });

  it('rearranges a service left under pet/ and runs it from <id>/', async () => {
    const mcpDir = tempDir();
    mkdirSync(join(mcpDir, 'pet', 'fixture'), { recursive: true });
    writeFileSync(join(mcpDir, 'pet', 'fixture', 'plugin.json'), JSON.stringify(record()));
    const world = makeWorld({ mcpDir });
    await world.start(new FakeHost() as WorldHost);
    expect(toolNames(world)).toContain('mcp_fixture_echo');
    expect(existsSync(join(mcpDir, 'fixture', 'manifest.json'))).toBe(true);
    expect(existsSync(join(mcpDir, 'pet'))).toBe(false);
  });

  it('leaves the World mounted when a recorded service cannot start', async () => {
    const mcpDir = tempDir();
    writeRecords(mcpDir, [record({ transport: { kind: 'stdio', command: join(mcpDir, 'no-such-program'), args: [] } })]);
    const world = makeWorld({ mcpDir });
    // start() must not throw: a World whose start throws is not mounted at all
    await expect(world.start(new FakeHost())).resolves.toBeUndefined();
    expect(toolNames(world)).toContain('pet_say');
    expect(toolNames(world)).not.toContain('mcp_fixture_echo');
  });
});

describe('the directory before the workspace', () => {
  const record = (patch: Partial<McpServiceRecord> = {}): McpServiceRecord => ({
    id: 'fixture', owner: 'user', name: 'Fixture',
    transport: { kind: 'stdio', command: process.execPath, args: [SERVER] },
    enabled: true, installedAt: new Date().toISOString(), ...patch,
  });

  it('is moved into mcpDir by start(), and the services run from there', async () => {
    const root = tempDir();
    const previous = join(root, 'data', 'mcp');
    writeRecords(previous, [record()]);
    const mcpDir = join(root, 'workspace', 'mcp');
    const world = makeWorld({ mcpDir, mcpPreviousDir: previous });
    await world.start(new FakeHost() as WorldHost);
    expect(toolNames(world)).toContain('mcp_fixture_echo');
    expect(existsSync(join(previous, 'plugins.json'))).toBe(false);
    expect(existsSync(join(mcpDir, 'plugins.json'))).toBe(true);
  });

  it('leaves the World mounted when the move fails, reading the new directory instead', async () => {
    const root = tempDir();
    writeRecords(join(root, 'data', 'mcp'), [record()]);
    // a file where the workspace has to be: the move cannot make the directory it is moving into
    writeFileSync(join(root, 'workspace'), '');
    const previous = join(root, 'data', 'mcp');
    const mcpDir = join(root, 'workspace', 'mcp');
    const host = new FakeHost();
    const warns: string[] = [];
    host.log.warn = (msg: string) => { warns.push(msg); };
    const world = makeWorld({ mcpDir, mcpPreviousDir: previous });
    await expect(world.start(host)).resolves.toBeUndefined();
    expect(warns.some((m) => m.includes('MCP 目录没有搬进工作区'))).toBe(true);
    expect(toolNames(world)).toContain('pet_say');
  });
});

describe('the four MCP tools', () => {
  it('are declared, and say so when the app named no MCP directory', async () => {
    const world = makeWorld();
    await world.start(new FakeHost());
    const names = toolNames(world);
    for (const name of ['mcp_register', 'mcp_unregister', 'mcp_list', 'mcp_call']) expect(names).toContain(name);
    const call = (name: string, args: Record<string, unknown> = {}) =>
      world.tools().find((t) => t.name === name)!.handler(args, { role: 'main', log: new FakeHost().log });
    for (const name of ['mcp_register', 'mcp_unregister', 'mcp_call']) {
      const out = await call(name, { id: 'x', name: 'X', tool: 'y' });
      expect(typeof out === 'string' ? out : out.text).toContain('does not turn MCP on');
      expect(typeof out === 'string' ? {} : out).toMatchObject({ failed: true });
    }
    // listing is always answerable: an empty list is the truth, not an error
    expect(typeof await call('mcp_list') === 'string' ? '' : (await call('mcp_list') as { text: string }).text).toContain('There are no MCP services');
  });
});

describe('mcp_register files', () => {
  it('refuses a registration with no files, written or empty', async () => {
    const mcpDir = tempDir();
    const world = makeWorld({ mcpDir });
    await world.start(new FakeHost());
    const register = world.tools().find((t) => t.name === 'mcp_register')!;
    const call = (args: Record<string, unknown>) => register.handler(args, { role: 'main', log: new FakeHost().log });
    for (const args of [
      { id: 'empty', name: 'Empty' },
      { id: 'empty', name: 'Empty', files: [] },
    ]) {
      const out = await call(args);
      expect(out).toMatchObject({ failed: true });
      expect((out as { text: string }).text).toContain('Registering a service takes at least one file');
    }
    expect(existsSync(join(mcpDir, 'empty'))).toBe(false);
  });
});

describe('MCP 模式（世界 handler）', () => {
  it('normal 下 mcp_register 不触达注册表且 snapshot 带 mcpMode,dev 下放行到原校验', async () => {
    const ref: { mode: 'dev' | 'normal' } = { mode: 'normal' };
    const world = makeWorld({ mcpModeRef: ref });
    const calls: string[] = [];
    const registry = {
      ...fakeRegistry(),
      register: async () => { calls.push('register'); return { ok: true, service: { id: 'x', name: 'X', tools: [] } }; },
      unregister: async () => { calls.push('unregister'); return { ok: true, service: {} }; },
    } as unknown as McpRegistry;
    useRegistry(world, registry);
    const reg = world.tools().find((t) => t.name === 'mcp_register')!;
    const blocked = await reg.handler!({ id: 'x', name: 'X', files: [{ path: 'index.mjs', content: 'x' }] }, {} as never) as { text: string; failed?: boolean };
    expect(blocked.failed).toBe(true);
    expect(blocked.text).toContain('normal');
    expect(calls).toEqual([]);
    expect((world as unknown as { snapshot(): Record<string, unknown> }).snapshot().mcpMode).toBe('normal');
    ref.mode = 'dev';
    const through = await reg.handler!({ id: 'x', name: 'X', files: [] }, {} as never) as { text: string; failed?: boolean };
    expect(through.text).not.toContain('normal mode');
  });

  it('mode 帧以 piggyback 推送(不唤醒新批),ref 即时写', async () => {
    const ref: { mode: 'dev' | 'normal' } = { mode: 'dev' };
    const world = makeWorld({ mcpModeRef: ref });
    const host = new FakeHost();
    await world.start(host);
    (world as unknown as { onPage(m: Record<string, unknown>): void }).onPage({ t: 'mode', mode: 'normal' });
    expect(ref.mode).toBe('normal');
    expect(host.events).toHaveLength(1);
    expect(host.events[0]).toMatchObject({ type: 'desktop-pet.mode', meta: { mode: 'normal' } });
    expect(host.pushOpts[0]).toEqual({ trigger: 'piggyback' });
  });

  it('草稿在途时 mode 帧仍切换(draft 不再吞帧)', async () => {
    const ref: { mode: 'dev' | 'normal' } = { mode: 'dev' };
    const world = makeWorld({ mcpModeRef: ref });
    const host = new FakeHost();
    await world.start(host);
    (world as unknown as { draft: unknown }).draft = { text: 'half typed', images: [] };
    (world as unknown as { onPage(m: Record<string, unknown>): void }).onPage({ t: 'mode', mode: 'normal' });
    expect(ref.mode).toBe('normal');
    expect(host.events).toHaveLength(1);
    expect(host.pushOpts[0]).toEqual({ trigger: 'piggyback' });
  });

  it('主线忙态(model/tools)拒 mode 帧:ref 不变、无 push;phase 回 idle 后恢复', async () => {
    const ref: { mode: 'dev' | 'normal' } = { mode: 'dev' };
    const world = makeWorld({ mcpModeRef: ref });
    const host = new FakeHost();
    await world.start(host);
    const frame = () => (world as unknown as { onPage(m: Record<string, unknown>): void }).onPage({ t: 'mode', mode: 'normal' });
    const phase = (state: 'idle' | 'model' | 'tools') => ({ state, running: [], enteredAt: new Date().toISOString() });
    world.onRunPhase(phase('model'));
    frame();
    world.onRunPhase(phase('tools'));
    frame();
    expect(ref.mode).toBe('dev');
    expect(host.events).toHaveLength(0);
    world.onRunPhase(phase('idle'));
    frame();
    expect(ref.mode).toBe('normal');
    expect(host.events).toHaveLength(1);
    expect(host.pushOpts[0]).toEqual({ trigger: 'piggyback' });
  });
});
