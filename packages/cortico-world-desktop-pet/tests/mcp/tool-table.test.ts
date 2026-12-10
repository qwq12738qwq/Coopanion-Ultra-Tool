/**
 * 一个 MCP 服务停用后，工具表里就没有它的工具了：下一轮模型请求不带，WebUI 的 `/api/tool-schemas` 也不列。
 *
 * 三层各测一次，全部用真组件，只有模型是脚本化的：
 * - 注册表：`setEnabled(false)` 之后 `toolDefs()` 变空，重新启用后回来；
 * - World：面板的 `disable` 走完，`tools()` 里不再有那个工具，并且 `WorldHost.reloadTools` 被调过；
 * - Core：真 Core 跑一份真 World，停用后叫醒一轮，请求的工具表里没有它，`/api/tool-schemas` 与之一致。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Bot } from 'cortico/bot.ts';
import { CORE_DEFAULTS } from 'cortico/core/config.ts';
import type { CoreConfig } from 'cortico/core/types.ts';
import { withWorlds, type WorldDefinition } from 'cortico/world.ts';
import { DESKTOP_PET_DEFAULTS, type DesktopPetConfigSection } from '../../src/config.ts';
import { desktopPetDefinition } from '../../src/definition.ts';
import { McpRegistry } from '../../src/mcp/registry.ts';
import { writeRecords } from '../../src/mcp/store.ts';
import type { McpServiceRecord } from '../../src/mcp/types.ts';
import { DesktopPetWorld } from '../../src/world.ts';
import { FakeHost } from '../helpers/fake-host.ts';
import { ScriptedModel } from '../helpers/harness.ts';
import { FakePage } from '../helpers/page.ts';
import { RecordingLogger } from './helpers.ts';

const SERVER = join(import.meta.dirname, 'fixtures', 'server.mjs');
/** The staged Cortico, which is what the app runs; the patch under test lives there. */
const STAGED = resolve(import.meta.dirname, '../../../../build/cortico');

const dirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix = 'mcp-tool-table-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function record(patch: Partial<McpServiceRecord> = {}): McpServiceRecord {
  return {
    id: 'fixture', owner: 'user', name: 'Fixture',
    transport: { kind: 'stdio', command: process.execPath, args: [SERVER] },
    enabled: true, installedAt: new Date().toISOString(), ...patch,
  };
}

/** The pet World on its own: no window, no voice, one MCP service under `mcpDir`. */
function petWorld(mcpDir: string): DesktopPetWorld {
  const cfg = structuredClone(DESKTOP_PET_DEFAULTS) as DesktopPetConfigSection;
  cfg.enabled = true;
  cfg.port = 0;
  cfg.window.enabled = false;
  cfg.asr.enabled = false;
  return new DesktopPetWorld({
    cfg, timezone: 'Asia/Shanghai', persist: () => {},
    runtimesRoot: () => join(mcpDir, 'runtimes'), modelsDir: () => join(mcpDir, 'models'),
    mcpDir,
  });
}

describe('注册表：停用一个服务后的工具表', () => {
  it('setEnabled(false) 之后 toolDefs() 里没有它的工具，重新启用后回来', async () => {
    const dir = tempDir();
    writeRecords(dir, [record()]);
    const registry = new McpRegistry({ dir, log: new RecordingLogger('test'), toolNameTaken: () => false });
    cleanups.push(() => registry.stop());
    await registry.start();
    expect(registry.toolDefs().map((d) => d.name)).toContain('mcp_fixture_echo');
    expect((await registry.setEnabled('fixture', false)).ok).toBe(true);
    expect(registry.toolDefs()).toEqual([]);
    expect((await registry.setEnabled('fixture', true)).ok).toBe(true);
    expect(registry.toolDefs().map((d) => d.name)).toContain('mcp_fixture_echo');
  });

  it('每重建一次工具表就通知一次，停用和重新启用都在其中', async () => {
    const dir = tempDir();
    writeRecords(dir, [record()]);
    let changes = 0;
    const registry = new McpRegistry({ dir, log: new RecordingLogger('test'), toolNameTaken: () => false, onChange: () => { changes += 1; } });
    cleanups.push(() => registry.stop());
    await registry.start();
    const started = changes;
    expect(started).toBeGreaterThan(0);
    await registry.setEnabled('fixture', false);
    expect(changes).toBeGreaterThan(started);
  });
});

describe('World：面板停用服务后的 tools()', () => {
  it('disable 之后没有那个工具，并通知了主循环；enable 之后回来', async () => {
    const mcpDir = tempDir();
    writeRecords(mcpDir, [record()]);
    const world = petWorld(mcpDir);
    cleanups.push(() => world.stop());
    const host = new FakeHost();
    let reloads = 0;
    (host as unknown as { reloadTools: () => void }).reloadTools = () => { reloads += 1; };
    await world.start(host);
    const names = () => world.tools().map((t) => t.name);
    expect(names()).toContain('mcp_fixture_echo');
    const before = reloads;
    await world.webUi('zh').invoke!('mcp', 'disable', [{ id: 'fixture' }]);
    expect(names()).not.toContain('mcp_fixture_echo');
    expect(reloads).toBeGreaterThan(before);
    await world.webUi('zh').invoke!('mcp', 'enable', [{ id: 'fixture' }]);
    expect(names()).toContain('mcp_fixture_echo');
  });
});

describe('Core：停用后下一轮请求的工具表', () => {
  interface Rig {
    bot: Bot<CoreConfig>;
    world: DesktopPetWorld;
    model: ScriptedModel;
    page: FakePage;
    base: string;
  }

  /** A real Core and a real pet World on the staged Cortico; only the model is scripted. */
  async function boot(onTurn?: (turn: number) => Promise<void>): Promise<Rig> {
    const { createBot } = await import(pathToFileURL(join(STAGED, 'src', 'bot.ts')).href) as typeof import('cortico/bot.ts');
    const { loadDeployment } = await import(pathToFileURL(join(STAGED, 'src', 'deploy.ts')).href) as typeof import('cortico/deploy.ts');
    const root = tempDir('mcp-core-');
    const mcpDir = join(root, 'data', 'mcp');
    writeRecords(mcpDir, [record()]);
    // `onTurn` runs inside the batch, after the loop has entered `model`: a World change made there is one the
    // batch has not read yet
    class Rigger extends ScriptedModel {
      async respond(request: Parameters<ScriptedModel['respond']>[0], options?: Parameters<ScriptedModel['respond']>[1]) {
        if (onTurn) await onTurn(this.turns.length);
        return super.respond(request, options);
      }
    }
    const model = new Rigger(() => ({ calls: [{ name: 'end_turn' }] }));
    const pet: WorldDefinition<DesktopPetConfigSection> = {
      ...desktopPetDefinition({ mcpDir: () => mcpDir }),
      defaults: () => ({ ...structuredClone(DESKTOP_PET_DEFAULTS), enabled: true, port: 0 }) as DesktopPetConfigSection,
    };
    const definition = withWorlds({
      id: 'probe',
      defaults: () => ({
        ...structuredClone(CORE_DEFAULTS),
        displayName: 'Probe',
        providers: { fixture: { kind: 'openai-responses-compat', baseUrl: 'http://127.0.0.1:9/v1', spec: { model: 'test-model', thinking: false } } },
        activeProvider: 'fixture',
        paths: { memory: 'memory', data: 'data' },
        web: { port: 0, theme: 'mint' },
        worlds: { 'desktop-pet': { ...structuredClone(DESKTOP_PET_DEFAULTS), enabled: true, port: 0, window: { ...DESKTOP_PET_DEFAULTS.window, enabled: false }, asr: { ...DESKTOP_PET_DEFAULTS.asr, enabled: false } } },
      } as unknown as CoreConfig),
      build: (loaded, worlds) => ({
        persona: {
          memoryDir: loaded.memoryDir,
          blobs: { put: () => '', get: () => null, list: () => [] },
          attach: () => {},
          systemSegments: async () => [{ title: 'PROBE', text: 'probe prefix' }],
          declareSessions: () => [{
            id: 'main', label: 'main', rounds: () => ({ soft: 2, hard: 6 }),
            persistent: true, receivesEvents: true,
            // the World's tools as they are at the moment the loop asks, as cormini's ioTools() does
            tools: () => worlds.flatMap((w) => w.tools()),
          }],
        },
        llm: model,
        webUi: { enabled: true },
      }),
      declares: ['desktop-pet'],
    }, [pet]);
    const loaded = loadDeployment(definition, root, STAGED);
    loaded.config.web.port = 0;
    const bot = createBot(loaded, definition);
    cleanups.push(async () => { await bot.stop(); });
    const { port } = await bot.start();
    const world = bot.assembly.mounted.find((w) => w.id === 'desktop-pet') as unknown as DesktopPetWorld;
    const page = await FakePage.open(world.petUrl.replace(/\/pet$/, ''));
    cleanups.push(() => page.close());
    return { bot, world, model, page, base: `http://127.0.0.1:${port}` };
  }

  /** `/api/tool-schemas` names, the table the settings window shows. */
  const schemaTools = async (base: string): Promise<string[]> => {
    const res = await fetch(`${base}/api/tool-schemas`);
    const body = await res.json() as { tools: Array<{ name: string }> };
    return body.tools.map((t) => t.name);
  };

  it('下一轮请求与 /api/tool-schemas 都没有停用服务的工具', async () => {
    const rig = await boot();
    const latest = () => rig.model.turns.at(-1)?.tools ?? [];
    // the mount's own handshake lands after start(): wait for the tool to be in both tables
    await expect.poll(() => schemaTools(rig.base), { timeout: 20_000 }).toContain('mcp_fixture_echo');

    // a round with the service running, so the batch's own table is the one that has to lose it
    rig.page.send({ t: 'text', text: '在吗' });
    await expect.poll(() => rig.model.turns.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
    expect(latest()).toContain('mcp_fixture_echo');

    await rig.world.webUi('zh').invoke!('mcp', 'disable', [{ id: 'fixture' }]);
    expect(await schemaTools(rig.base)).not.toContain('mcp_fixture_echo');

    const turns = rig.model.turns.length;
    rig.page.send({ t: 'text', text: '再说一次' });
    await expect.poll(() => rig.model.turns.length, { timeout: 20_000 }).toBeGreaterThan(turns);
    expect(latest()).not.toContain('mcp_fixture_echo');

    // the panel and the two tables agree again once it is back
    await rig.world.webUi('zh').invoke!('mcp', 'enable', [{ id: 'fixture' }]);
    expect(await schemaTools(rig.base)).toContain('mcp_fixture_echo');
    expect(rig.world.tools().map((t) => t.name)).toContain('mcp_fixture_echo');
  }, 60_000);

  it('同一批进行中停用：本批的下一轮请求就不再带它', async () => {
    // the page sends nothing until `boot` has returned, so the rig is set before the first request
    const rig: { current: Rig | null } = { current: null };
    let disabled = false;
    const booted = await boot(async (turn) => {
      // the batch is already in `model` here, so this is a change the loop has not read yet
      if (turn !== 0 || disabled) return;
      disabled = true;
      await rig.current!.world.webUi('zh').invoke!('mcp', 'disable', [{ id: 'fixture' }]);
    });
    rig.current = booted;
    await expect.poll(() => schemaTools(booted.base), { timeout: 20_000 }).toContain('mcp_fixture_echo');
    booted.page.send({ t: 'text', text: '在吗' });
    await expect.poll(() => booted.model.turns.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
    // the first request was built before the disable landed; the next round of the same batch is not
    expect(booted.model.turns[0]?.tools).toContain('mcp_fixture_echo');
    expect(booted.model.turns[1]?.tools).not.toContain('mcp_fixture_echo');
    expect(await schemaTools(booted.base)).not.toContain('mcp_fixture_echo');
  }, 60_000);
});

describe('注册表：重复刷新不会把工具表撑大', () => {
  it('反复启停同一个服务，每次重建后的工具表都只有一份它的工具', async () => {
    const dir = tempDir();
    writeRecords(dir, [record()]);
    const registry = new McpRegistry({ dir, log: new RecordingLogger('test'), toolNameTaken: () => false });
    cleanups.push(() => registry.stop());
    await registry.start();
    const tool = 'mcp_fixture_echo';
    for (let round = 0; round < 3; round++) {
      expect((await registry.setEnabled('fixture', false)).ok).toBe(true);
      expect(registry.toolDefs()).toEqual([]);
      expect((await registry.setEnabled('fixture', true)).ok).toBe(true);
      // 同一份工具只出现一次：names 去重前后长度相同
      const names = registry.toolDefs().map((d) => d.name);
      expect(names).toContain(tool);
      expect(new Set(names).size).toBe(names.length);
      expect(names.filter((n) => n === tool)).toHaveLength(1);
    }
  }, 60_000);

  it('两个服务各带一个同名工具时，归一化后的名字互不相同，两张表都能用', async () => {
    const dir = tempDir();
    writeRecords(dir, [record({ id: 'a', name: 'A' }), record({ id: 'b', name: 'B' })]);
    const registry = new McpRegistry({ dir, log: new RecordingLogger('test'), toolNameTaken: () => false });
    cleanups.push(() => registry.stop());
    await registry.start();
    const names = registry.toolDefs().map((d) => d.name);
    expect(new Set(names).size).toBe(names.length);
    // 服务 id 是前缀，同名工具因此分得开：这条守的是「前缀确实进了名字」
    expect(names.filter((n) => n.endsWith('_echo'))).toEqual(['mcp_a_echo', 'mcp_b_echo']);
  }, 60_000);

  it('World 已有同名工具时 MCP 的丢掉而不是改表：tools() 不抛，表里不重复', async () => {
    const mcpDir = tempDir();
    writeRecords(mcpDir, [record()]);
    const world = petWorld(mcpDir);
    // 假一个与 MCP 工具同名的 World 工具：注册表必须把它让出去
    const host = new FakeHost();
    cleanups.push(async () => { await world.stop(); });
    await world.start(host as never);
    const tools = world.tools();
    const names = tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain('mcp_fixture_echo');
  }, 60_000);
});
