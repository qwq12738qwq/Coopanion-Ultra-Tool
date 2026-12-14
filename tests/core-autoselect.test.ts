/**
 * 自动选择的装配层接线（core/autoselect.ts）：配置读取（逗号串顺序、阈值与探测间隔缺省）与
 * llm 路由包装——按模式顺序经 providers.bind 取目标、spec 改写、达阈值透明顺延、空顺序直通。
 * 供应商客户端是假的；真实端点行为由 provider-coo 的矩阵测试与真实 Core 验收覆盖。
 */
import { describe, expect, it, vi } from 'vitest';
import type { Core } from 'cortico/core/core.ts';
import { GenerationError, type Generation, type ResponseClient } from 'cortico/core/generation.ts';
import type { CoreConfig } from 'cortico/core/types.ts';
import {
  AUTOSELECT_DEFAULT_PROBE_SEC, installAutoSelect, readAutoSelectConfig,
} from '../core/autoselect.ts';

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
