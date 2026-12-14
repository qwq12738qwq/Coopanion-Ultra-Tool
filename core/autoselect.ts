/**
 * 「自动选择」的装配层接线：把 provider-coo 的选择器（`cortico-provider-coo` 的 `autoselect.ts`）
 * 包在 Core 的 llm 路由上。Core 每请求按 `activeProvider` 绑定、三层重试各自的职责见选择器文件头。
 *
 * 顺延的落点是 `core.llm.respond` 本身（与 `hintFailures` 同一先例）：选择器按名字经
 * `core.providers.bind(name)` 取各供应商的绑定客户端（与 Core 路由同一注册表、同一实例缓存），
 * 并把请求的模型与 `nativeSpec` 改写为目标条目自己的 `spec` 后再发——每轮由 loop 按当时活跃
 * 端点快照的 spec 只对轮开始时的端点成立，换供应商必须连同 spec 一起换。fork 经 `llm.bind()`
 * 捕获的客户端同样走选择器（`bind` 一并包上），分类与失效标记与主循环共用同一份状态。
 *
 * 配置在 companion 配置组：主开关 `autoSelectEnabled`（缺省关，关时完全直通手动当前端点，
 * 顺序保留不动不起作用），两条模式顺序为逗号分隔的供应商名串（配置通道只写标量与二元组，
 * 列表以逗号串存，如桌宠的 `hoverButtons`），探测间隔为整数（秒）。跳过时机不用全局阈值：
 * 每端点自己的 `options.retryAttempts`（经注入的查询现读，整次耗尽即失效），供应商条目的
 * spec/options 只读重试次数、不改写。存量配置里的旧阈值键已废弃，载入时忽略。
 *
 * 复探走现成的连接测试路由（`POST /api/providers/:name/test`，经 provider-coo 的 `testEndpoint`
 * 原样调用回环端点）：进程内定时器只探失效中的供应商，探测成功由选择器清计数与失效标记。
 * 状态面经 Persona 的 `webUi.status` 并入既有公开路由 `GET /api/status` 的 `autoSelect` 字段，
 * 不新开路由。
 */
import { getByPath } from 'cortico/core/config-schema.ts';
import type { Core } from 'cortico/core/core.ts';
import type { CoreConfig } from 'cortico/core/types.ts';
import {
  AUTOSELECT_DEFAULT_PROBE_MS, createAutoSelect, parseAutoSelectOrder, retryAttemptsOf,
  testEndpoint, type AutoSelectConfig, type AutoSelectSnapshot, type WebUiCall,
} from 'cortico-provider-coo';

/** 主开关配置键：关时完全按手动当前端点（缺省 false），开且顺序非空时自动选择接管优先级。 */
export const AUTOSELECT_ENABLED_KEY = 'companion.autoSelectEnabled';
/** 普通模式的供应商优先序配置键（逗号分隔的供应商名串，空即该模式回落手动当前端点）。 */
export const AUTOSELECT_NORMAL_ORDER_KEY = 'companion.autoSelectNormalOrder';
/** 开发模式的供应商优先序配置键（逗号分隔的供应商名串，空即关闭）。 */
export const AUTOSELECT_DEV_ORDER_KEY = 'companion.autoSelectDevOrder';
/** 失效探测间隔配置键（秒）。 */
export const AUTOSELECT_PROBE_SEC_KEY = 'companion.autoSelectProbeSec';
/** 失效探测间隔的缺省秒数（60 分钟）。 */
export const AUTOSELECT_DEFAULT_PROBE_SEC = AUTOSELECT_DEFAULT_PROBE_MS / 1000;

const intOr = (raw: unknown, fallback: number): number => {
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
};

/** 从活配置读取自动选择配置（顺序串在此解析为名单）。 */
export function readAutoSelectConfig(config: CoreConfig): AutoSelectConfig {
  const root = config as unknown as Record<string, unknown>;
  return {
    enabled: getByPath(root, AUTOSELECT_ENABLED_KEY) === true,
    normalOrder: parseAutoSelectOrder(getByPath(root, AUTOSELECT_NORMAL_ORDER_KEY)),
    devOrder: parseAutoSelectOrder(getByPath(root, AUTOSELECT_DEV_ORDER_KEY)),
    probeMs: intOr(getByPath(root, AUTOSELECT_PROBE_SEC_KEY), AUTOSELECT_DEFAULT_PROBE_SEC) * 1000,
  };
}

export interface AutoSelectHandle {
  snapshot(): AutoSelectSnapshot;
  stop(): void;
}

/**
 * 把自动选择层装到 `core.llm` 上并启动探测循环。`port` 给出本进程 WebUI 的回环端口
 * （监听就绪后由装配层写入），`password` 给出 WebUI 密码以便回环登录（未设密码时直接调用）。
 */
export function installAutoSelect(
  core: Core<CoreConfig>,
  config: CoreConfig,
  modeRef: { mode: 'dev' | 'normal' },
  opts: { port: () => number | null; password: () => string },
): AutoSelectHandle {
  const log = core.runlog.logger('autoselect');
  let cookie: string | null = null;
  /** 回环调用 WebUI 路由：未设密码直接调用；设了密码时登录一次并带会话 cookie，401 后重登。 */
  const call: WebUiCall = async (path, body) => {
    const port = opts.port();
    if (!port) throw new Error('自动选择探测时 WebUI 尚未监听');
    const base = `http://127.0.0.1:${port}`;
    const password = opts.password();
    if (password && !cookie) {
      const login = await fetch(`${base}/api/auth/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }),
      });
      const pairs = (login.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).filter(Boolean);
      if (login.ok && pairs.length) cookie = pairs.join('; ');
    }
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401) cookie = null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json() as never;
  };

  const llm = core.llm;
  const previousRespond = llm.respond.bind(llm);
  const selector = createAutoSelect({
    mode: () => modeRef.mode,
    config: () => readAutoSelectConfig(config),
    target: (name) => {
      const entry = config.providers[name];
      if (!entry?.spec) return undefined;
      const client = core.providers.bind(name);
      return { name, spec: entry.spec, respond: (request, options) => client.respond(request, options) };
    },
    fallback: (request, options) => previousRespond(request, options),
    probe: async (name) => {
      const result = await testEndpoint(call, name);
      return { ok: result.ok, why: result.why };
    },
    activeName: () => config.activeProvider || null,
    retryAttemptsFor: (name) => {
      const entry = config.providers[name];
      return entry ? retryAttemptsOf(entry) : 0;
    },
    warn: (message, err) => log.warn(message, err === undefined ? {} : { err }),
  });
  llm.respond = (request, options) => selector.respond(request, options);
  const forkClient = {
    respond: (request: Parameters<typeof selector.respond>[0], options?: Parameters<typeof selector.respond>[1]) =>
      selector.respond(request, options),
    bind: () => forkClient,
  };
  llm.bind = () => forkClient;
  selector.start();
  return {
    snapshot: () => selector.snapshot(),
    stop: () => selector.stop(),
  };
}
