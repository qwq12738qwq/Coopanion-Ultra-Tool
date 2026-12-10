/**
 * 一批对话里，World 换了工具表之后，同一批的下一轮请求就该带上新工具。
 *
 * 主循环在批开头取一次工具表快照；World 动态增删工具后调 WorldHost.reloadTools，
 * 下一轮请求前重读，system 前缀不动。
 *
 * 两个用例只差读哪份源码：`build/cortico`（scripts/stage.ts 拷出并打过 patches/cortico/ 的那份，
 * 也就是应用实际运行的）必须是新行为；`vendor/cortico`（未打补丁）必须还是旧行为。
 * 前者要求先 `pnpm run build:cortico`，同 tests/bundled-panels.test.ts。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Bot } from 'cortico/bot.ts';
import type { CoreConfig, Persona, ToolDef, World, WorldHost } from 'cortico/core/types.ts';
import type { WorldDefinition, WorldSection } from 'cortico/world.ts';
import type { ResponseClient } from 'cortico/core/generation.ts';
import type { OutputItem, Request } from 'cortico/protocol/open-responses/index.ts';

const ROOT = resolve(import.meta.dirname, '..');
const STAGED = join(ROOT, 'build', 'cortico');
const VENDORED = join(ROOT, 'vendor', 'cortico');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const A: Omit<ToolDef, 'handler'> = { name: 'a', description: 'first', tags: [], parameters: { type: 'object', properties: {} } };
const B: Omit<ToolDef, 'handler'> = { name: 'b', description: 'added while the batch runs', tags: [], parameters: { type: 'object', properties: {} } };

const CORE = {
  displayName: 'Probe',
  timezone: 'Asia/Singapore',
  providers: {},
  activeProvider: '',
  web: { port: 7777, theme: 'mint' },
  paths: { memory: 'memory', data: 'data' },
  batching: { quietGapMs: 2500, minBatchAgeMs: 0, maxBatchAgeMs: 15000, maxBatchSize: 100 },
  context: { keepPastThinking: true },
  logging: { file: 'debug', stdout: 'info', areas: '' },
} as const;

interface Rig {
  /** 每次模型请求收到的工具名，按请求顺序。 */
  calls: string[][];
  stop(): Promise<void>;
}

/**
 * 一个真 bot：真 Core、真事件库，一个工具表会变的假 World，一个记下每次请求的假 provider。
 * 第一轮模型要工具 a，a 执行时把 b 加进 World 并通知主循环；第二轮模型收尾。
 */
async function boot(source: string): Promise<Rig> {
  const { createBot } = await import(pathToFileURL(join(source, 'src', 'bot.ts')).href) as typeof import('cortico/bot.ts');
  const { withWorlds } = await import(pathToFileURL(join(source, 'src', 'world.ts')).href) as typeof import('cortico/world.ts');
  const { loadDeployment } = await import(pathToFileURL(join(source, 'src', 'deploy.ts')).href) as typeof import('cortico/deploy.ts');
  const { createResponse } = await import(pathToFileURL(join(source, 'src', 'protocol', 'open-responses', 'index.ts')).href) as typeof import('cortico/protocol/open-responses/index.ts');
  const { unknownMeters } = await import(pathToFileURL(join(source, 'src', 'core', 'generation.ts')).href) as typeof import('cortico/core/generation.ts');

  const deploy = mkdtempSync(join(ROOT, 'build', 'dynamic-tools-'));
  dirs.push(deploy);
  mkdirSync(join(deploy, 'providers', 'fixture'), { recursive: true });
  writeFileSync(join(deploy, 'providers', 'fixture', 'config.json'), JSON.stringify({
    kind: 'openai-responses-compat', baseUrl: 'http://127.0.0.1:9/v1', spec: { model: 'test-model', thinking: false },
  }));
  writeFileSync(join(deploy, 'config.json'), JSON.stringify({
    activeProvider: 'fixture',
    batching: { quietGapMs: 20, minBatchAgeMs: 0, maxBatchAgeMs: 200, maxBatchSize: 100 },
  }));

  // 工具 a 在批内注册 b 并通知主循环：World 动态加工具的那一步。
  const tools: ToolDef[] = [];
  let host: (WorldHost & { reloadTools?: () => void }) | null = null;
  tools.push({
    ...A,
    handler: async () => {
      tools.push({ ...B, handler: async () => 'b ran' });
      host?.reloadTools?.();
      return 'a ran';
    },
  });
  const world: World = {
    id: 'fixture',
    envPromptVars: () => ({}),
    tools: () => tools,
    start: async (given) => { host = given as WorldHost & { reloadTools?: () => void }; },
    stop: async () => {},
  };
  const definition: WorldDefinition<WorldSection> = {
    id: 'fixture', label: 'Fixture', defaults: () => ({ enabled: true }), create: () => world,
  };

  const calls: string[][] = [];
  const origin = { instance: 'fixture', module: 'fixture', model: 'test-model', compatibilityDomain: 'fixture' };
  const client: ResponseClient = {
    respond: async (request: Request) => {
      calls.push((request.tools ?? []).map((tool) => tool.name));
      const response = createResponse(`resp_${calls.length}`, request);
      response.status = 'completed';
      response.output = (calls.length === 1
        ? [{ type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'a', arguments: '{}', status: 'completed' }]
        : [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'done', annotations: [] }] }]) as OutputItem[];
      return { response, origin, attempts: [{
        id: `attempt_${calls.length}`, generationId: response.id, ordinal: 0, origin,
        startedAt: new Date().toISOString(), elapsedMs: 0, requestId: null, responseId: response.id,
        outcome: 'completed' as const, status: 200, serviceTier: 'default', meters: unknownMeters(), charges: [],
      }] };
    },
  };

  const persona: Persona = {
    memoryDir: join(deploy, 'memory'),
    blobs: { put: () => '', get: () => null, list: () => [] },
    attach: () => {},
    systemSegments: async () => [{ title: 'FIXTURE', text: 'fixture prefix' }],
    declareSessions: () => [{
      id: 'main', label: 'main', rounds: () => ({ soft: 1, hard: 3 }),
      persistent: true, receivesEvents: true,
      // Persona 的 World 工具每次问 World 现取，和 cormini 的 ioTools() 一样。
      tools: () => world.tools(),
    }],
  };

  const loaded = loadDeployment(
    { defaults: () => ({ ...CORE, worlds: { fixture: { enabled: true } } }) as unknown as CoreConfig },
    deploy,
    source,
    source,
  );
  const bot: Bot<CoreConfig> = createBot(loaded, withWorlds({
    id: 'probe',
    defaults: () => ({ ...CORE }) as unknown as CoreConfig,
    build: () => ({ persona, llm: client, webUi: { enabled: false } }),
    declares: ['fixture'],
  }, [definition]));
  await bot.start();
  // 一条外部事件叫醒主循环，进入这批对话。
  await host!.pushEvent({ type: 'fixture.ping', ts: new Date().toISOString(), text: 'go', source: 'fixture' });
  return { calls, stop: async () => { await bot.stop(); } };
}

describe('a World that changes its tools mid-batch', () => {
  it('the next round of the same batch asks for the tools it added', async () => {
    if (!existsSync(join(STAGED, 'src', 'core'))) {
      throw new Error('先运行 pnpm run build:cortico:这个用例读的是打过补丁的 build/cortico');
    }
    const rig = await boot(STAGED);
    try {
      await vi.waitFor(() => expect(rig.calls.length).toBe(2), { timeout: 15_000 });
      expect(rig.calls[0]).toEqual(['a']);
      expect(rig.calls[1]).toEqual(['a', 'b']);
    } finally {
      await rig.stop();
    }
  }, 30_000);

  it('an unpatched Cortico keeps the batch\'s first snapshot', async () => {
    const rig = await boot(VENDORED);
    try {
      await vi.waitFor(() => expect(rig.calls.length).toBe(2), { timeout: 15_000 });
      expect(rig.calls[0]).toEqual(['a']);
      expect(rig.calls[1]).toEqual(['a']);
    } finally {
      await rig.stop();
    }
  }, 30_000);
});
