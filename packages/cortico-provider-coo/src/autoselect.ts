/**
 * 自动选择：按当前模式的供应商优先序逐个尝试供应商的包装层。某个供应商整次请求失败
 * （其自身重试次数已耗尽，见下）即标记失效，同一请求透明地换到下一个供应商继续；
 * 失效供应商按探测间隔复用连接测试恢复，恢复后计数清零、位置不变，优先级自然恢复。
 * 没有配置顺序（空）时直通调用方给的默认目标，行为与不装此层一致。
 *
 * 失败口径与供应商层重试（`retryRespond` in index.ts）相同：只数 `GenerationError` 且状态为
 * 0（传输断开）、429 或 ≥500 的失败；单供应商内部先按该端点自己的 `retryAttempts` 重试耗尽，
 * 耗尽后的整次失败计一次并立即失效——跳过时机完全由各端点条目上的重试次数设置决定
 * （经 `retryAttemptsFor` 注入，与 `retryAttemptsOf` 同口径），本层不再设全局阈值。
 * 非重试类错误（4xx 业务错误等）原样抛出，不计数、不顺延。信号中断不计数。
 *
 * 透明顺延只在该次尝试尚未向调用方送出任何流式事件时发生：已经送出内容的请求换供应商会
 * 重复生成并可能重复执行已派发的工具调用，故直接抛出原错误，由上层重提交时改走下一个
 * 未失效供应商。
 *
 * 主开关 `enabled` 决定听谁的：关时完全直通默认目标（手动选择的当前端点），不计数、不探测；
 * 开且当前模式顺序非空时接管，开但顺序为空时回落默认目标。开关翻转（任一方向）清空全部
 * 健康状态，重新开启从头计数。顺序在关时保留不动，不起作用。
 *
 * 失效结论只对标记时的那份端点配置成立：标记时记下目标的配置指纹（`fingerprint`，
 * 由装配层从条目影响可用性的字段算出，密钥只以哈希参与），此后每次选目标前与状态面读取时
 * 现取当前指纹比对。不同即视为已修复：下一次请求在同一次内重新尝试它并清零旧计数；
 * 状态面在此之前以 `stale: true` 告知界面「配置已变、待下请求恢复」。配置未变仍按探测间隔恢复。
 */
import { GenerationError, type GenerateOptions, type Generation } from 'cortico/core/generation.ts';
import type { ModelSpec } from 'cortico/core/types.ts';
import type { Request } from 'cortico/protocol/open-responses/index.ts';

/** 失效供应商的缺省探测间隔（60 分钟）。 */
export const AUTOSELECT_DEFAULT_PROBE_MS = 60 * 60_000;

/** 自动选择的双模式：与装配层共享的 MCP 模式同名。 */
export type AutoSelectMode = 'normal' | 'dev';

/** 一个可尝试的供应商：名字、该条目自己的模型配置、指向它的应答函数。 */
export interface AutoSelectTarget {
  name: string;
  /** 条目的 `spec`；缺失或没有模型名的条目不参与尝试。 */
  spec?: ModelSpec;
  /**
   * 该端点当前配置的短指纹（装配层从条目影响可用性的字段算出，密钥只以哈希参与）。
   * 与标记失效时记下的不同，即说明旧结论已过期，下一次请求重新尝试它。
   */
  fingerprint?: string;
  /** 展示用：条目所属 provider 模块 id（`entry.kind`），状态面透传给界面。 */
  module?: string;
  /** 展示用：模块标题（装配层按界面语言本地化），状态面透传给界面。 */
  moduleTitle?: string;
  /** 展示用：条目地址（`entry.baseUrl`），状态面透传给界面。 */
  baseUrl?: string;
  respond(request: Request, options?: GenerateOptions): Promise<Generation>;
}

/** 实时读取的自动选择配置；每次请求与每次探测调度时现读。 */
export interface AutoSelectConfig {
  /** 主开关：关时直通手动当前端点，不计数不探测；缺省由装配层给 false。 */
  enabled: boolean;
  normalOrder: string[];
  devOrder: string[];
  probeMs: number;
}

/** 探测结果：布尔或带原因的对象（连接测试的回执形状）。 */
export type AutoSelectProbeResult = boolean | { ok: boolean; why?: string | null };

export interface AutoSelectDeps {
  mode: () => AutoSelectMode;
  config: () => AutoSelectConfig;
  /** 按名解析供应商；解析不到或条目无模型时返回 undefined，该名字被跳过。 */
  target: (name: string) => AutoSelectTarget | undefined;
  /** 未配置顺序时的直通目标（即当前活跃端点的路由器）。 */
  fallback: (request: Request, options?: GenerateOptions) => Promise<Generation>;
  /** 现成连接测试对失效供应商的复探；返回恢复与否及原因。 */
  probe: (name: string) => Promise<AutoSelectProbeResult>;
  /** 手动选择的当前端点名（直通/回落时的当前来源）；未注入时当前来源只报 manual。 */
  activeName?: () => string | null;
  /** 该供应商生效的重试次数（`retryAttemptsOf` 同口径：缺省 0、上限 10；条目缺失按 0），供状态呈现。 */
  retryAttemptsFor(name: string): number;
  now?: () => number;
  warn?: (message: string, err?: unknown) => void;
}

/** 状态面里一个供应商的读数。 */
export interface AutoSelectProviderState {
  name: string;
  failures: number;
  invalid: boolean;
  lastError: string | null;
  lastStatus: number | null;
  nextProbeAt: string | null;
  /** 该供应商生效的重试次数（条目 `options.retryAttempts`，缺省 0、上限 10）：跳过时机由它决定。 */
  retryAttempts: number;
  /** 失效标记已过期：端点配置在标记之后变过，下一次请求会自动恢复并重新尝试它。 */
  stale: boolean;
}

/** 状态面：前端读取的最小面（计数、是否失效、错误摘要、下次探测时刻）。 */
export interface AutoSelectSnapshot {
  /** 主开关本身（自动选择是否接管）；与顺序是否配齐无关。 */
  enabled: boolean;
  /** 本次请求实际听谁的：开关开且当前模式顺序非空为 autoSelect，其余为 manual（手动当前端点）。 */
  takeover: boolean;
  source: 'autoSelect' | 'manual';
  mode: AutoSelectMode;
  probeMs: number;
  /** 当前实际使用的供应商：接管时为当前模式顺序第一个可用者，未接管时为手动当前端点。 */
  current: string | null;
  /** 以下展示字段只在接管且 current 解析到条目时给出，取自同一次目标解析；未接管时省略。 */
  currentModel?: string;
  currentModule?: string;
  currentModuleTitle?: string;
  currentBaseUrl?: string;
  providers: AutoSelectProviderState[];
}

interface ProviderHealth {
  failures: number;
  invalid: boolean;
  error: unknown;
  summary: string | null;
  status: number | null;
  nextProbeAtMs: number | null;
  /** 标记失效时该端点的配置指纹；配置此后变了，失效结论即过期。 */
  fingerprint: string | null;
}

/**
 * 一次归咎于该供应商、可顺延的失败：传输断开（0）、限流（429）与服务端错误（5xx），
 * 以及端点自身配置故障（401/403 密钥、404 模型或地址）。前一类与供应商层重试同口径；
 * 后一类上游不重试，但换一个供应商通常就能继续，故同样标记失效顺延而不是直接抛回上层。
 * 400/413 等请求内容类错误、上下文超限与中断不在此列：换供应商不会让请求本身变得可接受。
 */
export function isAutoSelectFailure(err: unknown): boolean {
  if (!(err instanceof GenerationError)) return false;
  const { status } = err;
  return status === 0 || status === 401 || status === 403 || status === 404 || status === 429 || status >= 500;
}

/** 逗号串解析为供应商名列表：去空白、丢空项、按首次出现去重；非字符串读为空列表。 */
export function parseAutoSelectOrder(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const name = part.trim();
    if (name && !seen.has(name)) { seen.add(name); out.push(name); }
  }
  return out;
}

/** 重试次数与 `retryAttemptsOf` 同口径：有限非负数取整、上限 10，其余读 0。 */
const saneRetryAttempts = (value: number): number =>
  Number.isFinite(value) && value >= 0 ? Math.min(10, Math.floor(value)) : 0;

const saneProbeMs = (value: number): number =>
  Number.isFinite(value) && value >= 1 ? Math.floor(value) : AUTOSELECT_DEFAULT_PROBE_MS;

/** 上次错误短摘要：`HTTP 状态 原因`，原因取上游正文的 `error.message`，截断到 160 字。 */
function errorSummary(err: unknown): { summary: string; status: number | null } {
  if (!(err instanceof GenerationError)) {
    return { summary: (err instanceof Error ? err.message : String(err)).slice(0, 160), status: null };
  }
  let said = err.body.trim();
  try {
    const body = JSON.parse(said) as { error?: { message?: unknown }; message?: unknown };
    const message = body.error?.message ?? body.message;
    if (typeof message === 'string') said = message;
  } catch { /* not JSON: the body as it came */ }
  const reason = (said || err.message).replace(/\s+/g, ' ').trim().slice(0, 160);
  return { summary: err.status ? `HTTP ${err.status} ${reason}`.trim() : reason, status: err.status };
}

export class AutoSelectSelector {
  private readonly health = new Map<string, ProviderHealth>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private probing = false;
  private stopped = false;
  /** 上次观察到的主开关值；翻转时清空健康状态（见 `syncEnabled`）。 */
  private lastEnabled: boolean;

  constructor(private readonly deps: AutoSelectDeps) {
    this.lastEnabled = deps.config().enabled === true;
  }

  /** 主开关翻转（任一方向）清空全部计数/失效/错误状态：关闭期间无累积，再开启从头计数。 */
  private syncEnabled(cfg: AutoSelectConfig): void {
    if (cfg.enabled === this.lastEnabled) return;
    this.lastEnabled = cfg.enabled === true;
    this.health.clear();
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  private stateOf(name: string): ProviderHealth {
    let health = this.health.get(name);
    if (!health) {
      health = { failures: 0, invalid: false, error: null, summary: null, status: null, nextProbeAtMs: null, fingerprint: null };
      this.health.set(name, health);
    }
    return health;
  }

  /** 清空一个供应商的健康状态（配置变化后的自动恢复、成功与探测恢复共用）。 */
  private clear(health: ProviderHealth): void {
    health.failures = 0;
    health.invalid = false;
    health.error = null;
    health.summary = null;
    health.status = null;
    health.nextProbeAtMs = null;
    health.fingerprint = null;
  }

  /**
   * 失效结论是否已过期：标记时的配置指纹与当前不同。指纹缺失（目标解析不到或装配层未提供）
   * 时无法判定，按未过期处理，避免把不确定当成已修复。
   */
  private staleOf(name: string, health: ProviderHealth | undefined): boolean {
    if (health?.invalid !== true || health.fingerprint === null) return false;
    const current = this.deps.target(name)?.fingerprint;
    return current !== undefined && current !== health.fingerprint;
  }

  private orderFor(mode: AutoSelectMode, cfg: AutoSelectConfig): string[] {
    const raw = mode === 'dev' ? cfg.devOrder : cfg.normalOrder;
    return [...new Set(raw.map((n) => n.trim()).filter(Boolean))];
  }

  /** 按当前模式顺序尝试各供应商；主开关关或无配置顺序时直通默认目标（手动当前端点）。 */
  async respond(request: Request, options?: GenerateOptions): Promise<Generation> {
    // 诊断请求（连接测试、传输层比较请求）不经此层计数：它们指定了自己的目标端点。
    if (options?.diagnostic) return this.deps.fallback(request, options);
    const cfg = this.deps.config();
    this.syncEnabled(cfg);
    if (!cfg.enabled) return this.deps.fallback(request, options);
    const order = this.orderFor(this.deps.mode(), cfg);
    if (!order.length) return this.deps.fallback(request, options);
    let lastError: unknown = null;
    for (const name of order) {
      const health = this.stateOf(name);
      const target = this.deps.target(name);
      const fingerprint = target?.fingerprint ?? null;
      // 端点配置在标记失效之后变过：旧结论过期，清零并在本次请求内重新尝试它。
      if (this.staleOf(name, health)) {
        this.deps.warn?.(`供应商 ${name} 的端点配置已变化，清除旧的失效标记并重新尝试`);
        this.clear(health);
      }
      if (health.invalid) continue;
      if (!target?.spec?.model) continue;
      let streamed = 0;
      const onEvent = options?.onEvent
        ? (event: Parameters<NonNullable<GenerateOptions['onEvent']>>[0]): void => { streamed++; options.onEvent?.(event); }
        : undefined;
      try {
        const answered = await target.respond(
          { ...request, model: target.spec.model },
          { ...options, nativeSpec: target.spec, onEvent },
        );
        this.clear(health);
        return answered;
      } catch (err) {
        if (options?.signal?.aborted || !isAutoSelectFailure(err)) throw err;
        health.failures++;
        health.error = err;
        const { summary, status } = errorSummary(err);
        health.summary = summary;
        health.status = status;
        lastError = err;
        // 整次失败即失效：该端点的传输重试（`retryAttempts` 次）已在内部耗尽，跳过时机到此为止。
        health.invalid = true;
        health.nextProbeAtMs = this.now() + saneProbeMs(cfg.probeMs);
        health.fingerprint = fingerprint;
        this.deps.warn?.(`供应商 ${name} 整次请求失败（重试次数已耗尽），标记失效并顺延到下一个供应商`, err);
        // 已送出流式内容时不透明顺延：原错误上抛，下轮请求自然改走下一个未失效供应商。
        if (streamed > 0) throw err;
      }
    }
    // 全部供应商均已失效：原样抛出最后一个错误；若本次一个都没尝试过而状态里存有错误，抛它记录的那个。
    if (lastError) throw lastError;
    for (const name of [...order].reverse()) {
      const health = this.health.get(name);
      if (health?.error) throw health.error;
    }
    return this.deps.fallback(request, options);
  }

  /** 状态面读数：主开关与实际来源（接管中/手动）加各供应商计数读数；当前使用按来源给出。 */
  snapshot(): AutoSelectSnapshot {
    const mode = this.deps.mode();
    const cfg = this.deps.config();
    this.syncEnabled(cfg);
    const names = [...new Set([...this.orderFor('normal', cfg), ...this.orderFor('dev', cfg), ...this.health.keys()])];
    const order = this.orderFor(mode, cfg);
    const takeover = cfg.enabled === true && order.length > 0;
    let current: string | null = null;
    let currentTarget: AutoSelectTarget | undefined;
    if (takeover) {
      for (const name of order) {
        const health = this.health.get(name);
        // 失效但配置已变的条目下一次请求就会恢复，按可用呈现。
        if (health?.invalid && !this.staleOf(name, health)) continue;
        const target = this.deps.target(name);
        if (target?.spec?.model) { current = name; currentTarget = target; break; }
      }
    } else {
      current = this.deps.activeName?.() ?? null;
    }
    return {
      enabled: cfg.enabled === true,
      takeover,
      source: takeover ? 'autoSelect' : 'manual',
      mode,
      probeMs: saneProbeMs(cfg.probeMs),
      current,
      ...(currentTarget ? {
        ...(currentTarget.spec?.model ? { currentModel: currentTarget.spec.model } : {}),
        ...(currentTarget.module ? { currentModule: currentTarget.module } : {}),
        ...(currentTarget.moduleTitle ? { currentModuleTitle: currentTarget.moduleTitle } : {}),
        ...(currentTarget.baseUrl ? { currentBaseUrl: currentTarget.baseUrl } : {}),
      } : {}),
      providers: names.map((name) => {
        const health = this.health.get(name);
        return {
          name,
          failures: health?.failures ?? 0,
          invalid: health?.invalid ?? false,
          lastError: health?.summary ?? null,
          lastStatus: health?.status ?? null,
          nextProbeAt: health?.nextProbeAtMs != null ? new Date(health.nextProbeAtMs).toISOString() : null,
          retryAttempts: saneRetryAttempts(this.deps.retryAttemptsFor(name)),
          stale: this.staleOf(name, health),
        };
      }),
    };
  }

  /** 启动探测循环（单飞、定时器不阻止进程退出）；重复启动无效果。 */
  start(): void {
    this.stopped = false;
    if (this.timer) return;
    this.schedule();
  }

  /** 停止探测循环。 */
  stop(): void {
    this.stopped = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }

  /** 立即探测全部到期的失效供应商（单飞：探测进行中再次调用直接返回）；主开关关时不探。 */
  async probeDueNow(): Promise<void> {
    if (this.probing) return;
    const early = this.deps.config();
    this.syncEnabled(early);
    if (!early.enabled) return;
    this.probing = true;
    try {
      const cfg = this.deps.config();
      const probeMs = saneProbeMs(cfg.probeMs);
      const now = this.now();
      for (const [name, health] of this.health) {
        if (!health.invalid) continue;
        if (health.nextProbeAtMs != null && health.nextProbeAtMs > now) continue;
        let result: AutoSelectProbeResult;
        try {
          result = await this.deps.probe(name);
        } catch (err) {
          result = { ok: false, why: err instanceof Error ? err.message : String(err) };
        }
        const ok = typeof result === 'boolean' ? result : result.ok;
        if (ok) {
          this.clear(health);
          this.deps.warn?.(`供应商 ${name} 连接测试通过，恢复可用`);
        } else {
          health.nextProbeAtMs = this.now() + probeMs;
          const why = typeof result === 'boolean' ? null : result.why;
          if (why) health.summary = why.replace(/\s+/g, ' ').trim().slice(0, 160);
        }
      }
    } finally {
      this.probing = false;
    }
  }

  private schedule(): void {
    if (this.stopped) return;
    const probeMs = saneProbeMs(this.deps.config().probeMs);
    let earliest: number | null = null;
    for (const health of this.health.values()) {
      if (health.invalid && health.nextProbeAtMs != null && (earliest === null || health.nextProbeAtMs < earliest)) {
        earliest = health.nextProbeAtMs;
      }
    }
    const delay = earliest === null ? probeMs : Math.min(probeMs, Math.max(0, earliest - this.now()));
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.probeDueNow().finally(() => this.schedule());
    }, delay);
    this.timer.unref?.();
  }
}

/** 按注入的依赖装配自动选择层。 */
export function createAutoSelect(deps: AutoSelectDeps): AutoSelectSelector {
  return new AutoSelectSelector(deps);
}
