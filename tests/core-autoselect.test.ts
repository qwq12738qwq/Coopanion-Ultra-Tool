/**
 * 自动选择的装配层接线（core/autoselect.ts）：配置读取（逗号串顺序、阈值与探测间隔缺省）与
 * llm 路由包装——按模式顺序经 providers.bind 取目标、spec 改写、达阈值透明顺延、空顺序直通。
 * 供应商客户端是假的；真实端点行为由 provider-coo 的矩阵测试与真实 Core 验收覆盖。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Core } from 'cortico/core/core.ts';
import { GenerationError, type Generation, type ResponseClient } from 'cortico/core/generation.ts';
import type { CoreConfig } from 'cortico/core/types.ts';
import { createBot, type Bot, type BotDefinition } from 'cortico/bot.ts';
import { loadDeployment } from 'cortico/deploy.ts';
import { loadExtensions } from 'cortico/extensions.ts';
import { withWorlds, type WorldDefinition } from 'cortico/world.ts';
import { CONSOLE } from 'cortico/worlds/console/definition.ts';
import { record } from 'cortico/protocol/open-responses/context.ts';
import { responseRequest } from 'cortico/protocol/open-responses/context-helpers.ts';
import {
  AUTOSELECT_DEFAULT_PROBE_SEC, endpointFingerprint, installAutoSelect, readAutoSelectConfig,
} from '../core/autoselect.ts';

const CORTICO = resolve(import.meta.dirname, '../vendor/cortico');

const origin = (name: string) => ({ instance: name, module: 'fake', model: 'm', compatibilityDomain: name });
const answered = (name: string, model: string): Generation => ({
  response: { id: `r-${name}`, model, status: 'completed', output: [] },
  origin: origin(name),
  attempts: [],
} as unknown as Generation);
const fail429 = (name: string) =>
  new GenerationError('LLM API 429', [], null, origin(name), 429, JSON.stringify({ error: { message: 'limited' } }));

function fakeCore(behaviors: Record<string, () => Promise<Generation>>) {
  const seen: Array<{ to: string; model: string; nativeModel?: string }> = [];
  const active = vi.fn(async () => answered('active', 'model-active'));
  const providers = {
    bind: (name: string) => ({
      respond: async (req: { model?: string }, opts?: { nativeSpec?: { model: string } }) => {
        seen.push({ to: name, model: req.model ?? '', nativeModel: opts?.nativeSpec?.model });
        return behaviors[name]!();
      },
    }),
  };
  const llm = { respond: active, bind: () => providers.bind('active') };
  const core = {
    llm,
    providers,
    runlog: { logger: () => ({ warn: () => {} }) },
  } as unknown as Core<CoreConfig>;
  return { core, llm: llm as unknown as ResponseClient, seen, active };
}

const configWith = (companion: Record<string, unknown>): CoreConfig => ({
  providers: {
    a: { kind: 'fake', baseUrl: 'https://a.invalid', spec: { model: 'model-a', thinking: false } },
    b: { kind: 'fake', baseUrl: 'https://b.invalid', spec: { model: 'model-b', thinking: false } },
  },
  activeProvider: 'a',
  companion,
} as unknown as CoreConfig);

describe('readAutoSelectConfig', () => {
  it('解析逗号串顺序并给出探测 3600 秒缺省，主开关缺省关', () => {
    expect(readAutoSelectConfig(configWith({ autoSelectNormalOrder: 'a, b, a' }))).toEqual({
      enabled: false, normalOrder: ['a', 'b'], devOrder: [], probeMs: 3_600_000,
    });
    expect(AUTOSELECT_DEFAULT_PROBE_SEC).toBe(3600);
  });

  it('读出配置的探测秒数；存量旧阈值键废弃忽略、载入不报错', () => {
    const cfg = readAutoSelectConfig(configWith({ autoSelectEnabled: true, autoSelectProbeSec: 60 }));
    expect(cfg.enabled).toBe(true);
    expect(cfg.probeMs).toBe(60_000);
    const legacy = readAutoSelectConfig(configWith({ autoSelectEnabled: true, autoSelectThreshold: 9 }));
    expect(legacy.enabled).toBe(true);
    expect('threshold' in legacy).toBe(false);
  });
});

describe('installAutoSelect', () => {
  it('按普通模式顺序经 bind 尝试并把模型改写为目标条目的 spec，达阈值同请求顺延', async () => {
    const { core, llm, seen } = fakeCore({
      a: async () => { throw fail429('a'); },
      b: async () => answered('b', 'model-b'),
    });
    const config = configWith({ autoSelectEnabled: true, autoSelectNormalOrder: 'a,b' });
    const handle = installAutoSelect(core, config, { mode: 'normal' }, { port: () => null, password: () => '' });
    try {
      const out = await llm.respond({ model: 'model-a', input: [] } as never, {});
      expect(out.origin.instance).toBe('b');
      expect(seen).toEqual([
        { to: 'a', model: 'model-a', nativeModel: 'model-a' },
        { to: 'b', model: 'model-b', nativeModel: 'model-b' },
      ]);
      expect(handle.snapshot().current).toBe('b');
      expect(handle.snapshot().providers.find((p) => p.name === 'a')).toMatchObject({ invalid: true, failures: 1 });
    } finally {
      handle.stop();
    }
  });

  it('未配置顺序时直通 Core 原路由（手动当前模型不受影响）', async () => {
    const { core, llm, seen, active } = fakeCore({ a: async () => answered('a', 'model-a') });
    const handle = installAutoSelect(core, configWith({}), { mode: 'normal' }, { port: () => null, password: () => '' });
    try {
      const out = await llm.respond({ model: 'model-a', input: [] } as never, {});
      expect(out.origin.instance).toBe('active');
      expect(active).toHaveBeenCalledTimes(1);
      expect(seen).toEqual([]);
    } finally {
      handle.stop();
    }
  });

  it('bind() 捕获的客户端同样走选择层（开发模式顺序生效于 fork）', async () => {
    const { core, llm, seen } = fakeCore({
      a: async () => answered('a', 'model-a'),
      b: async () => answered('b', 'model-b'),
    });
    const config = configWith({ autoSelectEnabled: true, autoSelectDevOrder: 'b,a' });
    const handle = installAutoSelect(core, config, { mode: 'dev' }, { port: () => null, password: () => '' });
    try {
      const forkClient = llm.bind!();
      const out = await forkClient.respond({ model: 'model-a', input: [] } as never, {});
      expect(out.origin.instance).toBe('b');
      expect(seen).toEqual([{ to: 'b', model: 'model-b', nativeModel: 'model-b' }]);
    } finally {
      handle.stop();
    }
  });
});

/**
 * 真实路径集成：真 Core（createBot + 真 ProviderRegistry + 真 HTTP 传输）挂两个本地假端点，
 * 断言在端点（provider respond 层）收到的请求，而不是选择器内部状态。
 * 请求从主循环持有的同一个 llm 对象发出（`loop.d.llm`，先断言它与 `core.llm` 同一引用）。
 */
describe('installAutoSelect on a real Core', () => {
  interface Stub { url: string; hits: number; failStatus: number | null; close(): void }
  const stub = async (): Promise<Stub> => {
    const s: Stub = { url: '', hits: 0, failStatus: null, close: () => {} };
    const server: Server = createServer(async (req, res) => {
      for await (const _ of req) { /* drain */ }
      s.hits++;
      // retry-after 0 keeps the transport's own 500 retries instant.
      if (s.failStatus !== null) { res.writeHead(s.failStatus, { 'content-type': 'application/json', 'retry-after': '0' }).end(JSON.stringify({ error: { message: 'stub boom' } })); return; }
      // The loop always streams (onEvent), so the answer is an SSE sequence: created, then completed.
      const base = { id: 'resp_1', object: 'response', model: 'stub-model', created_at: 1, output: [] };
      const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`event: response.created\ndata: ${JSON.stringify({ type: 'response.created', sequence_number: 1, response: { ...base, status: 'in_progress' } })}\n\n`);
      res.write(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', sequence_number: 2, response: { ...base, status: 'completed', usage } })}\n\n`);
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    s.url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    s.close = () => server.close();
    return s;
  };

  let dir: string;
  let bot: Bot<CoreConfig>;
  let a: Stub;
  let b: Stub;
  const modeRef: { mode: 'dev' | 'normal' } = { mode: 'normal' };
  let loaded: ReturnType<typeof loadDeployment<CoreConfig>>;
  let counter = 0;
  /** The companion group as the WebUI would write it; the bare cormini deployment starts without one. */
  const companion = (): Record<string, unknown> =>
    ((loaded.config as unknown as { companion?: Record<string, unknown> }).companion ??= {});

  /** One request through the object the main loop calls, as the loop calls it. */
  const ask = async () => {
    const spec = loaded.config.providers.a!.spec!;
    const request = responseRequest(spec, [record({ type: 'message', role: 'user', content: `ping ${++counter}` })]);
    const loopLlm = (bot.core.loop as unknown as { d: { llm: ResponseClient } }).d.llm;
    return loopLlm.respond(request, { nativeSpec: spec, onEvent: () => {} });
  };

  beforeAll(async () => {
    a = await stub();
    b = await stub();
    dir = mkdtempSync(join(tmpdir(), 'coo-autoselect-core-'));
    for (const [name, url] of [['a', a.url], ['b', b.url]] as const) {
      mkdirSync(join(dir, 'providers', name), { recursive: true });
      writeFileSync(join(dir, 'providers', name, 'config.json'), JSON.stringify({ kind: 'openai-responses-compat', baseUrl: url, spec: { model: `model-${name}`, thinking: false } }));
    }
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ activeProvider: 'a' }));
    const cormini = (await import(join(CORTICO, 'bots', 'cormini', 'index.ts'))).default as BotDefinition<CoreConfig>;
    const definition = withWorlds({ ...cormini, declares: [...(cormini.declares ?? []), CONSOLE.id] }, [CONSOLE] as WorldDefinition[]);
    loaded = loadDeployment(definition, dir, CORTICO);
    loaded.config.web.port = 0;
    process.env.CORTICO_EXTENSIONS_DIR = join(dir, 'extensions');
    const extensions = await loadExtensions(CORTICO, { reserved: [CONSOLE.id] });
    bot = createBot(loaded, definition, { extensions });
    bot.core.bus.setPaused(true);
    await bot.start();
    installAutoSelect(bot.core, loaded.config, modeRef, { port: () => null, password: () => '' });
  }, 60000);

  afterAll(async () => {
    await bot?.stop();
    a?.close();
    b?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('the wrapped llm is the very object the main loop calls', () => {
    expect((bot.core.loop as unknown as { d: { llm: ResponseClient } }).d.llm).toBe(bot.core.llm);
  });

  it('order [B, A] with the switch on sends the request to B, fails over to A, and the switch off returns to the manual active A', async () => {
    companion().autoSelectEnabled = true;
    companion().autoSelectNormalOrder = 'b,a';
    const first = await ask();
    expect(first.origin.instance).toBe('b');
    expect(b.hits).toBe(1);
    expect(a.hits).toBe(0);

    // B 整次失败（retryAttempts 缺省 0，重试耗尽）后同请求顺延到 A
    b.failStatus = 500;
    const second = await ask();
    expect(second.origin.instance).toBe('a');
    expect(a.hits).toBe(1);
    expect(b.hits).toBeGreaterThan(1);

    // 开关关：完全按手动当前端点 A，B 不再收到请求
    const bHits = b.hits;
    companion().autoSelectEnabled = false;
    const third = await ask();
    expect(third.origin.instance).toBe('a');
    expect(a.hits).toBe(2);
    expect(b.hits).toBe(bHits);
  });

  it('an endpoint fault (401) on the first provider also fails over to the next', async () => {
    companion().autoSelectEnabled = true;
    companion().autoSelectNormalOrder = 'b,a';
    b.failStatus = 401;
    const bHits = b.hits;
    const aHits = a.hits;
    const out = await ask();
    expect(out.origin.instance).toBe('a');
    expect(b.hits).toBeGreaterThan(bHits);
    expect(a.hits).toBe(aHits + 1);
    b.failStatus = null;
    companion().autoSelectEnabled = false;
  });

  it('editing a marked provider makes the old verdict stale: the next request tries it again', async () => {
    companion().autoSelectEnabled = true;
    companion().autoSelectNormalOrder = 'b,a';
    b.failStatus = 500;
    await expect(ask()).resolves.toMatchObject({ origin: { instance: 'a' } });
    b.failStatus = null;
    // 配置未变：仍跳过 b
    const before = b.hits;
    expect((await ask()).origin.instance).toBe('a');
    expect(b.hits).toBe(before);
    // 改端点模型名：指纹变化，下一请求重新落回 b 并成功
    const spec = loaded.config.providers.b!.spec!;
    loaded.config.providers.b = { ...loaded.config.providers.b!, spec: { ...spec, model: 'model-b2' } };
    const recovered = await ask();
    expect(recovered.origin.instance).toBe('b');
    expect(b.hits).toBe(before + 1);
    companion().autoSelectEnabled = false;
  });

  it('the switch on with an empty order falls back to the manual active provider', async () => {
    companion().autoSelectEnabled = true;
    companion().autoSelectNormalOrder = '';
    const bHits = b.hits;
    const out = await ask();
    expect(out.origin.instance).toBe('a');
    expect(b.hits).toBe(bHits);
    companion().autoSelectEnabled = false;
  });
});

describe('endpointFingerprint', () => {
  const entry = { kind: 'coo', baseUrl: 'https://api.example.invalid', secret: 'KEY', spec: { model: 'm1', thinking: false }, options: { protocol: 'responses' } } as const;
  it('same fields give the same fingerprint regardless of key order', () => {
    const shuffled = { options: { protocol: 'responses' }, spec: { thinking: false, model: 'm1' }, secret: 'KEY', baseUrl: 'https://api.example.invalid', kind: 'coo' };
    expect(endpointFingerprint(shuffled as never)).toBe(endpointFingerprint(entry as never));
  });
  it('a changed model or base URL changes it', () => {
    const base = endpointFingerprint(entry as never);
    expect(endpointFingerprint({ ...entry, spec: { ...entry.spec, model: 'm2' } } as never)).not.toBe(base);
    expect(endpointFingerprint({ ...entry, baseUrl: 'https://other.example.invalid' } as never)).not.toBe(base);
  });
  it('the secret only enters as a hash: it changes the fingerprint and never appears in it', () => {
    const withKey = endpointFingerprint(entry as never, 'sk-very-secret-123');
    expect(withKey).toMatch(/^[0-9a-f]{16}$/);
    expect(withKey).not.toContain('sk-very-secret');
    expect(withKey).not.toBe(endpointFingerprint(entry as never, 'sk-other-456'));
    expect(endpointFingerprint(entry as never, 'sk-very-secret-123')).toBe(withKey);
    expect(endpointFingerprint(entry as never)).not.toBe(withKey);
  });
});
