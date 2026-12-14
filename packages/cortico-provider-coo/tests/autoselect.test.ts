/**
 * 自动选择包装层（src/autoselect.ts）：假供应商矩阵——阈值顺延、未达阈值抛错、全部失效、
 * 探测恢复/保持失效、双模式独立、未配置直通、非重试类错误不计数。探测间隔用注入的短值
 * 与可控时钟触发，不等真实的 60 分钟。
 */
import { describe, expect, it, vi } from 'vitest';
import { GenerationError, type Generation } from 'cortico/core/generation.ts';
import type { Request } from 'cortico/protocol/open-responses/index.ts';
import {
  AUTOSELECT_DEFAULT_PROBE_MS, AUTOSELECT_DEFAULT_THRESHOLD, createAutoSelect,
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
}

function fakeSupplier(name: string): FakeSupplier {
  const calls: Array<{ model: string }> = [];
  let behavior: () => Promise<Generation> = async () => answered(name);
  return {
    calls,
    setBehavior(next) { behavior = next; },
    target: {
      name,
      spec: { model: `model-${name}`, thinking: false },
      respond: async (req) => { calls.push({ model: req.model ?? '' }); return behavior(); },
    },
  };
}

function rig(opts: { mode?: AutoSelectMode; probe?: (name: string) => Promise<AutoSelectProbeResult>; now?: () => number; activeName?: string } = {}) {
  const suppliers = new Map<string, FakeSupplier>();
  const config: AutoSelectConfig = {
    enabled: true,
    normalOrder: ['a', 'b'], devOrder: ['b', 'a'],
    threshold: 3, probeMs: AUTOSELECT_DEFAULT_PROBE_MS,
  };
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
  });
  const supplier = (name: string) => {
    let found = suppliers.get(name);
    if (!found) { found = fakeSupplier(name); suppliers.set(name, found); }
    return found;
  };
  return { selector, config, fallback, supplier };
}

const alwaysFail = (name: string, status: number) => async (): Promise<Generation> => { throw fail(name, status); };

describe('AutoSelectSelector', () => {
  it('首选连续 429 达阈值后标记失效，同一请求透明顺延到次选并成功', async () => {
    const { selector, config, supplier } = rig();
    config.threshold = 2;
    const a = supplier('a');
    const b = supplier('b');
    a.setBehavior(alwaysFail('a', 429));
    // 第一次请求：a 失败 1 次（未达阈值），直接抛错
    await expect(selector.respond(request(), {})).rejects.toMatchObject({ status: 429 });
    expect(b.calls).toEqual([]);
    // 第二次请求：a 再失败达阈值，透明换到 b 成功（同一次 respond 内）
    const out = await selector.respond(request(), {});
    expect(out.origin.instance).toBe('b');
    expect(a.calls.map((c) => c.model)).toEqual(['model-a', 'model-a']);
    expect(b.calls.map((c) => c.model)).toEqual(['model-b']);
    const snap = selector.snapshot();
    expect(snap.providers.find((p) => p.name === 'a')).toMatchObject({ failures: 2, invalid: true });
    expect(snap.providers.find((p) => p.name === 'a')?.lastError).toContain('429');
    expect(snap.current).toBe('b');
  });

  it('未达阈值不顺延：直接抛错且次选不被调用', async () => {
    const { selector, supplier } = rig();
    const a = supplier('a');
    const b = supplier('b');
    a.setBehavior(alwaysFail('a', 503));
    await expect(selector.respond(request(), {})).rejects.toMatchObject({ status: 503 });
    expect(b.calls).toEqual([]);
    expect(selector.snapshot().providers.find((p) => p.name === 'a')).toMatchObject({ failures: 1, invalid: false });
    expect(selector.snapshot().current).toBe('a');
  });

  it('全部供应商失效时原样抛出最后一个错误', async () => {
    const { selector, config, supplier } = rig();
    config.threshold = 1;
    config.normalOrder = ['a', 'b'];
    supplier('a').setBehavior(alwaysFail('a', 500));
    supplier('b').setBehavior(alwaysFail('b', 429));
    await expect(selector.respond(request(), {})).rejects.toMatchObject({ status: 429 });
    expect(selector.snapshot().providers.filter((p) => p.invalid).map((p) => p.name)).toEqual(['a', 'b']);
    // 两个都已失效的后续请求抛状态里存的最后一个错误，不直通默认目标
    await expect(selector.respond(request(), {})).rejects.toMatchObject({ status: 429 });
  });

  it('探测成功后计数清零、失效解除，优先级回到首位', async () => {
    let now = 1_000_000;
    const { selector, config, supplier } = rig({ now: () => now, probe: async () => true });
    config.threshold = 1;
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
    config.threshold = 1;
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
    config.threshold = 1;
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
    config.threshold = 1;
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
    config.threshold = 1;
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

  it('一次成功清掉先前的失败计数', async () => {
    const { selector, supplier } = rig();
    const a = supplier('a');
    a.setBehavior(alwaysFail('a', 429));
    await expect(selector.respond(request(), {})).rejects.toMatchObject({ status: 429 });
    a.setBehavior(async () => answered('a'));
    await selector.respond(request(), {});
    expect(selector.snapshot().providers.find((p) => p.name === 'a')).toMatchObject({ failures: 0, invalid: false });
  });

  it('已送出流式事件后失败不透明顺延，抛原错误由上层处理', async () => {
    const { selector, config, supplier } = rig();
    config.threshold = 1;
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

  it('缺省阈值是 3、缺省探测间隔是 60 分钟', () => {
    expect(AUTOSELECT_DEFAULT_THRESHOLD).toBe(3);
    expect(AUTOSELECT_DEFAULT_PROBE_MS).toBe(3_600_000);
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
