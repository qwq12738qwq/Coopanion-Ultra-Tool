/**
 * 自动选择包装层（src/autoselect.ts）：假供应商矩阵——整次失败耗尽即失效顺延（跳过时机由
 * 各端点注入的重试次数决定，无全局阈值）、全部失效、探测恢复/保持失效、双模式独立、
 * 未配置直通、非重试类错误不计数。探测间隔用注入的短值与可控时钟触发，不等真实的 60 分钟。
 */
import { describe, expect, it, vi } from 'vitest';
import { GenerationError, type Generation } from 'cortico/core/generation.ts';
import type { Request } from 'cortico/protocol/open-responses/index.ts';
import {
  AUTOSELECT_DEFAULT_PROBE_MS, createAutoSelect,
  parseAutoSelectOrder, type AutoSelectConfig, type AutoSelectMode, type AutoSelectProbeResult, type AutoSelectTarget,
} from '../src/autoselect.ts';

const origin = (name: string) => ({ instance: name, module: 'fake', model: 'm', compatibilityDomain: name });
const fail = (name: string, status: number, message = 'boom') =>
  new GenerationError(`LLM API ${status}`, [], null, origin(name), status, JSON.stringify({ error: { message } }));
const answered = (name: string): Generation => ({
  response: { id: `r-${name}`, model: `model-${name}`, status: 'completed', output: [] },
  origin: origin(name),
  attempts: [],
} as unknown as Generation);
const request = () => ({ model: 'model-a', input: [] }) as unknown as Request;

interface FakeSupplier {
  target: AutoSelectTarget;
  calls: Array<{ model: string }>;
  setBehavior(behavior: () => Promise<Generation>): void;
  /** 改配置指纹，模拟端点配置被修改。 */
  setFingerprint(fingerprint: string): void;
}

function fakeSupplier(name: string): FakeSupplier {
  const calls: Array<{ model: string }> = [];
  let behavior: () => Promise<Generation> = async () => answered(name);
  const target: AutoSelectTarget = {
    name,
    spec: { model: `model-${name}`, thinking: false },
    fingerprint: `fp-${name}-1`,
    module: 'fake',
    moduleTitle: `Fake ${name}`,
    baseUrl: `https://${name}.invalid`,
    respond: async (req) => { calls.push({ model: req.model ?? '' }); return behavior(); },
  };
  return {
    calls,
    setBehavior(next) { behavior = next; },
    setFingerprint(next) { target.fingerprint = next; },
    target,
  };
}

function rig(opts: { mode?: AutoSelectMode; probe?: (name: string) => Promise<AutoSelectProbeResult>; now?: () => number; activeName?: string; retryAttempts?: Record<string, number>; legacyThreshold?: number } = {}) {
  const suppliers = new Map<string, FakeSupplier>();
  const config: AutoSelectConfig = {
    enabled: true,
    normalOrder: ['a', 'b'], devOrder: ['b', 'a'],
    probeMs: AUTOSELECT_DEFAULT_PROBE_MS,
  };
  // 旧版全局阈值字段仅用于证明已被废弃：注入后选择器必须忽略它。
  if (opts.legacyThreshold !== undefined) (config as unknown as Record<string, unknown>).threshold = opts.legacyThreshold;
  const retries: Record<string, number> = { ...(opts.retryAttempts ?? {}) };
  const fallback = vi.fn(async (req: Request) => {
    const out = answered('active');
    void req;
    return out;
  });
  const selector = createAutoSelect({
    mode: () => opts.mode ?? 'normal',
    config: () => config,
    target: (name) => suppliers.get(name)?.target,
    fallback,
    probe: opts.probe ?? (async () => false),
    now: opts.now,
    activeName: () => opts.activeName ?? null,
    retryAttemptsFor: (name) => retries[name] ?? 0,
  });
  const supplier = (name: string) => {
    let found = suppliers.get(name);
    if (!found) { found = fakeSupplier(name); suppliers.set(name, found); }
    return found;
  };
  return { selector, config, fallback, supplier, retries };
}

const alwaysFail = (name: string, status: number) => async (): Promise<Generation> => { throw fail(name, status); };

describe('AutoSelectSelector', () => {
  it('首选整次失败（重试耗尽）即标记失效，同一请求透明顺延到次选并成功', async () => {
    const { selector, supplier } = rig();
    const a = supplier('a');
    const b = supplier('b');
    a.setBehavior(alwaysFail('a', 429));
    const out = await selector.respond(request(), {});
    expect(out.origin.instance).toBe('b');
    expect(a.calls.map((c) => c.model)).toEqual(['model-a']);
    expect(b.calls.map((c) => c.model)).toEqual(['model-b']);
    const snap = selector.snapshot();
    expect(snap.providers.find((p) => p.name === 'a')).toMatchObject({ failures: 1, invalid: true });
    expect(snap.providers.find((p) => p.name === 'a')?.lastError).toContain('429');
    expect(snap.current).toBe('b');
  });

  it('各端点按自己的重试次数呈现与失效：retryAttempts 0 与 5 各一次整次失败都失效', async () => {
    const { selector, supplier } = rig({ retryAttempts: { a: 0, b: 5 } });
    supplier('a').setBehavior(alwaysFail('a', 503));
    supplier('b').setBehavior(alwaysFail('b', 503));
    await expect(selector.respond(request(), {})).rejects.toMatchObject({ status: 503 });
    const snap = selector.snapshot();
    expect(snap.providers.find((p) => p.name === 'a')).toMatchObject({ invalid: true, retryAttempts: 0 });
    expect(snap.providers.find((p) => p.name === 'b')).toMatchObject({ invalid: true, retryAttempts: 5 });
  });

  it('旧全局阈值配置值已被废弃：注入 threshold 仍按整次耗尽即失效', async () => {
    const { selector, supplier } = rig({ legacyThreshold: 99 });
    supplier('a').setBehavior(alwaysFail('a', 429));
    supplier('b');
    const out = await selector.respond(request(), {});
    expect(out.origin.instance).toBe('b');
    expect(selector.snapshot().providers.find((p) => p.name === 'a')).toMatchObject({ invalid: true, failures: 1 });
  });

  it('全部供应商失效时原样抛出最后一个错误', async () => {
    const { selector, config, supplier } = rig();
    config.normalOrder = ['a', 'b'];
    supplier('a').setBehavior(alwaysFail('a', 500));
    supplier('b').setBehavior(alwaysFail('b', 429));
    await expect(selector.respond(request(), {})).rejects.toMatchObject({ status: 429 });
    expect(selector.snapshot().providers.filter((p) => p.invalid).map((p) => p.name)).toEqual(['a', 'b']);
    // 两个都已失效的后续请求抛状态里存的最后一个错误，不直通默认目标
    await expect(selector.respond(request(), {})).rejects.toMatchObject({ status: 429 });
  });

  it('端点配置变化后旧失效结论过期：下一请求重新落回它并清零计数', async () => {
    const { selector, supplier } = rig();
    const a = supplier('a');
    const b = supplier('b');
    a.setBehavior(alwaysFail('a', 401));
    // 401 标记 a 失效并在同一请求顺延到 b
    const first = await selector.respond(request(), {});
    expect(first.origin.instance).toBe('b');
    expect(a.calls).toHaveLength(1);
    // 配置未变：仍跳过 a，只落 b
    const skipped = await selector.respond(request(), {});
    expect(skipped.origin.instance).toBe('b');
    expect(a.calls).toHaveLength(1);
    // 改配置（指纹变化）+ 修好端点：同一请求内重新尝试 a
    a.setFingerprint('fp-a-2');
    a.setBehavior(async () => answered('a'));
    const recovered = await selector.respond(request(), {});
    expect(recovered.origin.instance).toBe('a');
    expect(a.calls).toHaveLength(2);
    expect(selector.snapshot().providers.find((p) => p.name === 'a')).toMatchObject({ failures: 0, invalid: false, lastError: null, stale: false });
  });

  it('状态面在配置变化后、下一请求之前以 stale 标明结论过期', async () => {
    const { selector, config, supplier } = rig();
    config.normalOrder = ['a'];
    const a = supplier('a');
    a.setBehavior(alwaysFail('a', 500));
    await expect(selector.respond(request(), {})).rejects.toMatchObject({ status: 500 });
    expect(selector.snapshot().providers.find((p) => p.name === 'a')).toMatchObject({ invalid: true, stale: false });
    a.setFingerprint('fp-a-2');
    const snap = selector.snapshot();
    expect(snap.providers.find((p) => p.name === 'a')).toMatchObject({ invalid: true, stale: true });
    // 过期条目按可用呈现为当前使用
    expect(snap.current).toBe('a');
  });

  it('探测成功后计数清零、失效解除，优先级回到首位', async () => {
    let now = 1_000_000;
    const { selector, config, supplier } = rig({ now: () => now, probe: async () => true });
    config.probeMs = 60_000;
    supplier('a').setBehavior(alwaysFail('a', 429));
    supplier('b');
    const out = await selector.respond(request(), {});
    expect(out.origin.instance).toBe('b');
    expect(selector.snapshot().current).toBe('b');
    now += 61_000;
    await selector.probeDueNow();
    const snap = selector.snapshot();
    expect(snap.providers.find((p) => p.name === 'a')).toMatchObject({ failures: 0, invalid: false, lastError: null, nextProbeAt: null });
    expect(snap.current).toBe('a');
  });

  it('探测失败保持失效并排到下一轮探测时刻', async () => {
    let now = 1_000_000;
    const probe = vi.fn(async () => ({ ok: false, why: 'HTTP 503 still down' }));
    const { selector, config, supplier } = rig({ now: () => now, probe });
    config.probeMs = 60_000;
    supplier('a').setBehavior(alwaysFail('a', 503));
    supplier('b');
    await selector.respond(request(), {});
    expect(selector.snapshot().providers.find((p) => p.name === 'a')?.nextProbeAt)
      .toBe(new Date(now + 60_000).toISOString());
    now += 61_000;
    await selector.probeDueNow();
    const state = selector.snapshot().providers.find((p) => p.name === 'a');
    expect(probe).toHaveBeenCalledWith('a');
    expect(state).toMatchObject({ invalid: true, failures: 1 });
    expect(state?.lastError).toContain('still down');
    expect(state?.nextProbeAt).toBe(new Date(now + 60_000).toISOString());
  });

  it('短探测间隔注入时定时器能自动触发恢复（不等真实 60 分钟）', async () => {
    const { selector, config, supplier } = rig({ probe: async () => true });
    config.probeMs = 25;
    supplier('a').setBehavior(alwaysFail('a', 429));
    supplier('b');
    selector.start();
    try {
      await selector.respond(request(), {});
      expect(selector.snapshot().current).toBe('b');
      await vi.waitFor(() => {
        expect(selector.snapshot().providers.find((p) => p.name === 'a')?.invalid).toBe(false);
      }, { timeout: 5_000, interval: 10 });
      expect(selector.snapshot().current).toBe('a');
    } finally {
      selector.stop();
    }
  });

  it('接管时状态面带实际当前供应商的展示字段,未接管时省略', async () => {
    const { selector, config, supplier } = rig();
    supplier('a');
    supplier('b');
    const taken = selector.snapshot();
    expect(taken).toMatchObject({
      takeover: true, current: 'a',
      currentModel: 'model-a', currentModule: 'fake', currentModuleTitle: 'Fake a', currentBaseUrl: 'https://a.invalid',
    });
    config.enabled = false;
    const manual = selector.snapshot();
    expect(manual.takeover).toBe(false);
    for (const key of ['currentModel', 'currentModule', 'currentModuleTitle', 'currentBaseUrl']) expect(key in manual).toBe(false);
  });

  it('接管但顺序为空时也省略展示字段', () => {
    const { selector, config } = rig();
    config.normalOrder = [];
    const snap = selector.snapshot();
    expect(snap).toMatchObject({ enabled: true, takeover: false, source: 'manual' });
    expect('currentModel' in snap).toBe(false);
  });

  it('双模式列表独立：开发模式用开发顺序尝试', async () => {
    const { selector, supplier } = rig({ mode: 'dev' });
    const a = supplier('a');
    const b = supplier('b');
    const out = await selector.respond(request(), {});
    expect(out.origin.instance).toBe('b');
    expect(a.calls).toEqual([]);
    expect(selector.snapshot()).toMatchObject({ mode: 'dev', current: 'b' });
  });

  it('未配置顺序（空）时直通默认目标，供应商行为与现状一致', async () => {
    const { selector, config, fallback, supplier } = rig();
    config.normalOrder = [];
    config.devOrder = [];
    supplier('a').setBehavior(alwaysFail('a', 500));
    const out = await selector.respond(request(), {});
    expect(out.origin.instance).toBe('active');
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(supplier('a').calls).toEqual([]);
    // 主开关仍开、只是顺序为空：回落手动，状态面注明来源为 manual、接管为 false
    expect(selector.snapshot()).toMatchObject({ enabled: true, takeover: false, source: 'manual', current: null });
  });

  it('主开关关时完全直通手动端点：已配顺序不起作用、不计数', async () => {
    const { selector, config, fallback, supplier } = rig({ activeName: 'a' });
    config.enabled = false;
    supplier('a').setBehavior(alwaysFail('a', 500));
    const out = await selector.respond(request(), {});
    expect(out.origin.instance).toBe('active');
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(supplier('a').calls).toEqual([]);
    expect(selector.snapshot()).toMatchObject({ enabled: false, takeover: false, source: 'manual', current: 'a' });
    expect(selector.snapshot().providers.find((p) => p.name === 'a')).toMatchObject({ failures: 0, invalid: false });
  });

  it('手动切换在关时生效、在开时被顺序覆盖（当前来源随开关变化）', async () => {
    const { selector, config, supplier } = rig({ activeName: 'b' });
    supplier('a');
    supplier('b');
    config.enabled = false;
    const manual = await selector.respond(request(), {});
    expect(manual.origin.instance).toBe('active');
    config.enabled = true;
    const auto = await selector.respond(request(), {});
    // 顺序首位 a 此刻可用，不理会手动端点 b
    expect(auto.origin.instance).toBe('a');
    expect(supplier('a').calls.length).toBe(1);
    expect(selector.snapshot()).toMatchObject({ enabled: true, takeover: true, source: 'autoSelect', current: 'a' });
  });

  it('开→关→开清空健康状态：此前失效者再开启后恢复可选且从头计数', async () => {
    const { selector, config, supplier } = rig();
    supplier('a').setBehavior(alwaysFail('a', 429));
    supplier('b');
    await selector.respond(request(), {});
    expect(selector.snapshot().providers.find((p) => p.name === 'a')).toMatchObject({ invalid: true, failures: 1 });
    config.enabled = false;
    // 关闭期间直通，不累积计数；状态面健康已清零
    await selector.respond(request(), {});
    expect(selector.snapshot().providers.find((p) => p.name === 'a')).toMatchObject({ invalid: false, failures: 0, lastError: null });
    supplier('a').setBehavior(async () => answered('a'));
    config.enabled = true;
    const out = await selector.respond(request(), {});
    expect(out.origin.instance).toBe('a');
    expect(selector.snapshot().providers.find((p) => p.name === 'a')).toMatchObject({ failures: 0, invalid: false });
  });

  it('主开关关时探测不执行', async () => {
    let now = 1_000_000;
    const probe = vi.fn(async () => true);
    const { selector, config, supplier } = rig({ now: () => now, probe });
    config.probeMs = 60_000;
    supplier('a').setBehavior(alwaysFail('a', 429));
    supplier('b');
    await selector.respond(request(), {});
    config.enabled = false;
    now += 120_000;
    await selector.probeDueNow();
    expect(probe).not.toHaveBeenCalled();
  });

  it('非重试类错误（400）不计数、不顺延、直接抛出', async () => {
    const { selector, supplier } = rig();
    const a = supplier('a');
    const b = supplier('b');
    a.setBehavior(alwaysFail('a', 400));
    await expect(selector.respond(request(), {})).rejects.toMatchObject({ status: 400 });
    expect(b.calls).toEqual([]);
    expect(selector.snapshot().providers.find((p) => p.name === 'a')).toMatchObject({ failures: 0, invalid: false });
  });

  it('一次成功后计数为零且不失效', async () => {
    const { selector, supplier } = rig();
    const a = supplier('a');
    await selector.respond(request(), {});
    expect(selector.snapshot().providers.find((p) => p.name === 'a')).toMatchObject({ failures: 0, invalid: false });
    expect(selector.snapshot().current).toBe('a');
  });

  it('已送出流式事件后失败不透明顺延，抛原错误由上层处理', async () => {
    const { selector, config, supplier } = rig();
    const a = supplier('a');
    const b = supplier('b');
    a.setBehavior(async () => { throw fail('a', 503); });
    const events: string[] = [];
    // 假供应商的 respond 不发事件；此处直接以已发事件的手工包装验证计数：
    // 用 target 的 onEvent 在抛错前发一次事件。
    a.target.respond = async (req, opts) => {
      opts?.onEvent?.({ type: 'response.output_text.delta' } as never);
      void req;
      throw fail('a', 503);
    };
    await expect(selector.respond(request(), { onEvent: (e) => events.push(e.type) })).rejects.toMatchObject({ status: 503 });
    expect(events).toEqual(['response.output_text.delta']);
    expect(b.calls).toEqual([]);
    expect(selector.snapshot().providers.find((p) => p.name === 'a')).toMatchObject({ invalid: true });
  });

  it('缺省探测间隔是 60 分钟；逐端点重试次数按同口径清洗（上限 10、负数与非数读 0）', () => {
    expect(AUTOSELECT_DEFAULT_PROBE_MS).toBe(3_600_000);
    const { selector, supplier } = rig({ retryAttempts: { a: 99, b: -1 } });
    supplier('a');
    supplier('b');
    const snap = selector.snapshot();
    expect(snap.providers.find((p) => p.name === 'a')?.retryAttempts).toBe(10);
    expect(snap.providers.find((p) => p.name === 'b')?.retryAttempts).toBe(0);
    expect('threshold' in snap).toBe(false);
  });
});

describe('parseAutoSelectOrder', () => {
  it('逗号串解析、去空白去重；非字符串读为空', () => {
    expect(parseAutoSelectOrder('a, b,,a,  c ')).toEqual(['a', 'b', 'c']);
    expect(parseAutoSelectOrder('')).toEqual([]);
    expect(parseAutoSelectOrder(undefined)).toEqual([]);
    expect(parseAutoSelectOrder(['a'])).toEqual([]);
  });
});
