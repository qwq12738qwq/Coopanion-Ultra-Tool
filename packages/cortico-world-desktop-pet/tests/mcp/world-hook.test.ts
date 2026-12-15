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
import type { McpNotify, McpServiceRecord } from '../../src/mcp/types.ts';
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
  it('is the same static text whatever services exist, and enumerates none of them', async () => {
    const world = makeWorld();
    await world.start(new FakeHost());
    const noRegistry = (await world.envPromptVars())['pet.mcp'];
    useRegistry(world, fakeRegistry({ services: [] }));
    const empty = (await world.envPromptVars())['pet.mcp'];
    useRegistry(world, fakeRegistry({
      services: [
        serviceState({ id: 'svc-alpha', name: 'Alpha', owner: 'pet' }),
        serviceState({ id: 'svc-beta', name: 'Beta', owner: 'user', status: 'error', error: 'exited with code 1', tools: [] }),
      ],
    }));
    const listed = (await world.envPromptVars())['pet.mcp'];
    expect(empty).toBe(noRegistry);
    expect(listed).toBe(noRegistry);
    // the one static sentence points at the live list and the call by id, bare tool name and arguments
    expect(listed).toContain('inventoried with `mcp_list`');
    expect(listed).toContain('called through `mcp_call` by service id, bare tool name and arguments');
    expect(listed).toContain('not enumerated here');
    expect(listed).toContain('through `mcp_call` by service id and bare tool name');
    expect(listed).not.toContain('framework prefixes them');
    // the protocol note carries the one-line pet/notify shape inside the existing note
    expect(listed).toContain('pet/notify');
    expect(listed).toContain('"method":"pet/notify"');
    expect(listed).toContain('"params":{"text":');
    // no service, owner, state or tool of the fed sets reaches the prefix
    for (const gone of ['svc-alpha', 'Alpha', 'svc-beta', 'Beta', 'mcp_fixture_echo', 'exited with code 1']) {
      expect(listed).not.toContain(gone);
    }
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
    // the static section enumerates nothing; the live list is the mcp_list receipt below
    expect(mcp).not.toContain('fixture');
    expect(mcp).not.toContain('mcp_fixture_echo');
    const list = world.tools().find((t) => t.name === 'mcp_list')!;
    const out = await list.handler!({}, {} as never) as { text: string };
    expect(out.text).toContain('mcp_fixture_echo');
    expect(out.text).toContain('echo(text: string)');
    expect(out.text).toContain('Echo the arguments back as text.');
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

  it('meta tool descriptions say development-mode-only registering, list before creating, and call through mcp_call', async () => {
    const world = makeWorld();
    await world.start(new FakeHost());
    const description = (name: string) => world.tools().find((t) => t.name === name)!.description;
    expect(description('mcp_register')).toMatch(/^Development mode only/);
    expect(description('mcp_register')).toContain('unavailable in normal MCP mode');
    expect(description('mcp_register')).toContain('One service per external system');
    expect(description('mcp_register')).toContain('verb-object');
    expect(description('mcp_register')).toContain('logged-in session');
    expect(description('mcp_register')).toContain('any side effects');
    expect(description('mcp_register')).toContain('pet/notify');
    expect(description('mcp_register')).toContain('MCP protocol note');
    expect(description('mcp_list')).toContain('Call this before registering a new service');
    expect(description('mcp_call')).toContain('Call `mcp_list` first');
    expect(description('mcp_call')).toContain('not in your tool table individually');
    expect(description('mcp_call')).toContain('Independent calls can be issued together in one response');
  });

  it('mcp_list lists each tool\'s parameters with required marks and its description\'s first line, cut', async () => {
    const world = makeWorld();
    await world.start(new FakeHost());
    const firstLine = `${'Search the documentation thoroughly. '.repeat(6)}ENDOFTHEFIRSTLINE`;
    useRegistry(world, fakeRegistry({
      tools: [{
        name: 'mcp_fixture_search', tags: ['read'], description: 'The definition\'s own description.', handler: async () => ({ text: 'ok' }),
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            limit: { type: 'integer' },
            filter: { type: 'object', properties: { nested: { type: 'string' } } },
            odd: { type: 'mystery' },
            flags: { anyOf: [{ type: 'array' }] },
          },
          required: ['query', 'filter'],
        },
      }],
      services: [serviceState({
        tools: [{ name: 'search', serverName: 'search', worldName: 'mcp_fixture_search', description: `${firstLine}\nsecond line stays out`, tags: ['read'] }],
      })],
    }));
    const list = world.tools().find((t) => t.name === 'mcp_list')!;
    const out = await list.handler!({}, {} as never) as { text: string };
    // the existing table stays, the details are added under it
    expect(out.text).toContain('mcp_fixture_search');
    expect(out.text).toContain('search(query*: string, limit: integer, filter*: object, odd: any, flags: array)');
    expect(out.text).not.toContain('nested');
    expect(out.text).toContain(firstLine.slice(0, 120));
    expect(out.text).not.toContain('ENDOFTHEFIRSTLINE');
    expect(out.text).not.toContain('second line stays out');
  });

  it('mcp_call still forwards by service id, tool name and args', async () => {
    const world = makeWorld();
    await world.start(new FakeHost());
    const seen: unknown[] = [];
    const registry = {
      ...fakeRegistry(),
      call: async (id: string, tool: string, args: unknown) => {
        seen.push([id, tool, args]);
        return { text: 'called echo' };
      },
    } as unknown as McpRegistry;
    useRegistry(world, registry);
    const call = world.tools().find((t) => t.name === 'mcp_call')!;
    const out = await call.handler!({ id: 'fixture', tool: 'echo', args: { text: 'hi' } }, {} as never) as { text: string };
    expect(out.text).toBe('called echo');
    expect(seen).toEqual([['fixture', 'echo', { text: 'hi' }]]);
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

  it('a successful receipt adds service and tool totals and the closest existing tools by name tokens', async () => {
    const world = makeWorld({ mcpDir: tempDir() });
    await world.start(new FakeHost());
    const view = (name: string, worldName: string) => ({ name, serverName: name, worldName, description: '', tags: ['read'] });
    const docs = serviceState({
      id: 'docs', name: 'Docs',
      tools: [view('readDocument', 'mcp_docs_readdocument'), view('searchDocs', 'mcp_docs_searchdocs')],
    });
    const mail = serviceState({ id: 'mail', name: 'Mail', tools: [view('readMail', 'mcp_mail_readmail')] });
    const freshTools = [view('readFile', 'mcp_notes_readfile'), view('writeNote', 'mcp_notes_writenote')];
    const registry = {
      ...fakeRegistry(),
      services: () => [docs, mail, serviceState({ id: 'notes', name: 'Notes', owner: 'pet', tools: freshTools })],
      register: async (record: McpServiceRecord) => ({ ok: true, service: { id: record.id, name: record.name, tools: freshTools } }),
    } as unknown as McpRegistry;
    useRegistry(world, registry);
    const register = world.tools().find((t) => t.name === 'mcp_register')!;
    const out = await register.handler!({ id: 'notes', name: 'Notes', files: [{ path: 'index.mjs', content: 'x' }] }, {} as never) as { text: string; failed?: boolean };
    expect(out.failed).toBeUndefined();
    expect(out.text).toContain('Registered the MCP service Notes (notes) with 2 tools');
    expect(out.text).toContain('Totals now: 3 MCP services, 5 tools.');
    expect(out.text).toContain('readDocument on Docs (docs)');
    expect(out.text).toContain('readMail on Mail (mail)');
    expect(out.text.indexOf('readDocument')).toBeLessThan(out.text.indexOf('readMail'));
    expect(out.text).not.toContain('searchDocs');
  });

  it('a successful receipt with no shared name tokens adds only the totals', async () => {
    const world = makeWorld({ mcpDir: tempDir() });
    await world.start(new FakeHost());
    const view = (name: string, worldName: string) => ({ name, serverName: name, worldName, description: '', tags: ['read'] });
    const docs = serviceState({
      id: 'docs', name: 'Docs',
      tools: [view('readDocument', 'mcp_docs_readdocument'), view('searchDocs', 'mcp_docs_searchdocs')],
    });
    const freshTools = [view('zztop', 'mcp_misc_zztop')];
    const registry = {
      ...fakeRegistry(),
      services: () => [docs, serviceState({ id: 'misc', name: 'Misc', owner: 'pet', tools: freshTools })],
      register: async (record: McpServiceRecord) => ({ ok: true, service: { id: record.id, name: record.name, tools: freshTools } }),
    } as unknown as McpRegistry;
    useRegistry(world, registry);
    const register = world.tools().find((t) => t.name === 'mcp_register')!;
    const out = await register.handler!({ id: 'misc', name: 'Misc', files: [{ path: 'index.mjs', content: 'x' }] }, {} as never) as { text: string; failed?: boolean };
    expect(out.failed).toBeUndefined();
    expect(out.text).toContain('Totals now: 2 MCP services, 3 tools.');
    expect(out.text).not.toContain('Closest existing tools');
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

describe('MCP 主动通知（pet/notify → pushDeferred）', () => {
  /** A started world on a capturing fake host; the fake registry only names the service. */
  async function notifyWorld(id = 'fixture', name = 'Fixture Service') {
    const world = makeWorld();
    const host = new FakeHost();
    await world.start(host);
    useRegistry(world, fakeRegistry({ services: [serviceState({ id, name })] }));
    const send = (notify: McpNotify, serviceId = id): void =>
      (world as unknown as { onMcpNotify(serviceId: string, notify: McpNotify): void }).onMcpNotify(serviceId, notify);
    return { world, host, send };
  }

  const rendered = (host: FakeHost, index = 0): string => host.deferred[index]!.spec.render() as string;

  it('真服务进程经注册表写 pet/notify：world 在 start 时已接线，落一条 debounce 登记', async () => {
    const mcpDir = tempDir();
    writeRecords(mcpDir, [{
      id: 'fixture', owner: 'user', name: 'Fixture Notify',
      transport: {
        kind: 'stdio', command: process.execPath,
        args: [SERVER, '--notify', JSON.stringify({ text: 'something happened', level: 'message' })],
      },
      enabled: true, installedAt: new Date().toISOString(),
    }]);
    const world = makeWorld({ mcpDir });
    const host = new FakeHost();
    await world.start(host);
    await expect.poll(() => host.deferred.length).toBe(1);
    expect(host.deferred[0]!.opts).toEqual({ trigger: 'debounce' });
    expect(host.deferred[0]!.spec.type).toBe('desktop-pet.mcp-notice');
    expect(host.deferred[0]!.spec.senderKey).toBe('mcp-notice:fixture');
    expect(host.deferred[0]!.spec.meta).toEqual({ service: 'fixture', level: 'message' });
    const text = rendered(host);
    expect(text).toContain('Fixture Notify');
    expect(text).toContain('fixture');
    expect(text).toContain('something happened');
  });

  it('单条 message 通知只登记一次，senderKey 与 meta 带服务 id 和 level', async () => {
    const { host, send } = await notifyWorld();
    send({ text: 'one thing', level: 'message' });
    expect(host.deferred).toHaveLength(1);
    expect(host.deferred[0]!.opts).toEqual({ trigger: 'debounce' });
    expect(host.deferred[0]!.spec).toMatchObject({
      type: 'desktop-pet.mcp-notice',
      senderKey: 'mcp-notice:fixture',
      meta: { service: 'fixture', level: 'message' },
    });
  });

  it('同服务渲染前 3 条只登记一次，render 列齐 3 条与服务名，渲染后可再登记', async () => {
    const { host, send } = await notifyWorld();
    send({ text: 'first notice', level: 'message' });
    send({ text: 'second notice', level: 'message' });
    send({ text: 'third notice', level: 'message' });
    expect(host.deferred).toHaveLength(1);
    const text = rendered(host);
    expect(text).toContain('Fixture Service');
    expect(text).toContain('fixture');
    for (const line of ['first notice', 'second notice', 'third notice']) expect(text).toContain(line);
    send({ text: 'after the render', level: 'message' });
    expect(host.deferred).toHaveLength(2);
    expect(rendered(host, 1)).toContain('after the render');
  });

  it('同服务同 key 在待投递期内只记一条', async () => {
    const { host, send } = await notifyWorld();
    send({ text: 'kept text', level: 'message', key: 'dup' });
    send({ text: 'dropped twin', level: 'message', key: 'dup' });
    expect(host.deferred).toHaveLength(1);
    const text = rendered(host);
    expect(text).toContain('kept text');
    expect(text).not.toContain('dropped twin');
  });

  it('info 登记为 piggyback，未知/原 urgent level 规范为 message 后登记为 debounce', async () => {
    const { host, send } = await notifyWorld();
    send({ text: 'background item', level: 'info' });
    send({ text: 'pressing item', level: 'urgent' as unknown as McpNotify['level'] }, 'other');
    expect(host.deferred).toHaveLength(2);
    expect(host.deferred[0]).toMatchObject({
      opts: { trigger: 'piggyback' },
      spec: { senderKey: 'mcp-notice:fixture', meta: { service: 'fixture', level: 'info' } },
    });
    expect(host.deferred[1]).toMatchObject({
      opts: { trigger: 'debounce' },
      spec: { senderKey: 'mcp-notice:other', meta: { service: 'other', level: 'message' } },
    });
  });

  it('超过保留条数时 render 只列最近 5 条并带总数', async () => {
    const { host, send } = await notifyWorld();
    for (let i = 1; i <= 7; i++) send({ text: `notice ${i}`, level: 'message' });
    expect(host.deferred).toHaveLength(1);
    const text = rendered(host);
    expect(text.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(5);
    expect(text).toContain('7');
    expect(text).not.toContain('notice 1');
    expect(text).not.toContain('notice 2');
    expect(text).toContain('notice 7');
  });
});

describe('mcp_unregister 二次确认', () => {
  /** A pet service on disk: manifest plus a data file in its directory, running the fixture server. */
  function petServiceDir(): string {
    const dir = tempDir();
    mkdirSync(join(dir, 'fixture'), { recursive: true });
    writeFileSync(join(dir, 'fixture', 'manifest.json'), JSON.stringify({
      id: 'fixture', owner: 'pet', name: 'Fixture',
      transport: { kind: 'stdio', command: process.execPath, args: [SERVER] },
      enabled: true, installedAt: new Date().toISOString(),
    }));
    writeFileSync(join(dir, 'fixture', 'data.txt'), 'runtime data');
    return dir;
  }

  const unregisterOf = (world: DesktopPetWorld) => world.tools().find((t) => t.name === 'mcp_unregister')!;
  const callUnregister = (world: DesktopPetWorld, args: Record<string, unknown>) =>
    unregisterOf(world).handler!(args, { role: 'main', log: new FakeHost().log }) as Promise<{ text: string; failed?: boolean }>;

  it('without confirm it only warns: the service, its tools and its files all stay', async () => {
    const mcpDir = petServiceDir();
    const world = makeWorld({ mcpDir });
    await world.start(new FakeHost());
    expect(toolNames(world)).toContain('mcp_fixture_echo');
    const decl = unregisterOf(world) as unknown as { description: string; parameters: { properties: Record<string, { type: string }> } };
    expect(decl.parameters.properties.confirm?.type).toBe('boolean');
    expect(decl.description).toContain('cannot be undone');
    const out = await callUnregister(world, { id: 'fixture' });
    expect(out.failed).toBe(true);
    expect(out.text).toContain('deletes every file in its service directory');
    expect(out.text).toContain('cannot be undone');
    expect(out.text).toContain('register again with the same id');
    expect(out.text).toContain('confirm: true');
    expect(existsSync(join(mcpDir, 'fixture', 'data.txt'))).toBe(true);
    expect(toolNames(world)).toContain('mcp_fixture_echo');
  });

  it('with confirm: true the service stops and its whole directory is deleted', async () => {
    const mcpDir = petServiceDir();
    const world = makeWorld({ mcpDir });
    await world.start(new FakeHost());
    expect(toolNames(world)).toContain('mcp_fixture_echo');
    const out = await callUnregister(world, { id: 'fixture', confirm: true });
    expect(out.failed).toBeUndefined();
    expect(existsSync(join(mcpDir, 'fixture'))).toBe(false);
    expect(toolNames(world)).not.toContain('mcp_fixture_echo');
  });

  it('in normal mode even confirm: true is refused before anything is deleted', async () => {
    const mcpDir = petServiceDir();
    const world = makeWorld({ mcpDir, mcpModeRef: { mode: 'normal' } });
    await world.start(new FakeHost());
    const out = await callUnregister(world, { id: 'fixture', confirm: true });
    expect(out.failed).toBe(true);
    expect(out.text).toContain('normal');
    expect(existsSync(join(mcpDir, 'fixture', 'data.txt'))).toBe(true);
    expect(toolNames(world)).toContain('mcp_fixture_echo');
  });
});
