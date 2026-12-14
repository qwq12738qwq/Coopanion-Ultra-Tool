/**
 * 自动选择的状态：普通/开发双模式各自一份供应商优先顺序的显示排列（order 恒为当前名单的一个
 * 排列），加全局一份跳过阈值。顺序与阈值的持久形态在后端 companion 配置组（逗号串与整数，
 * 见 `backendState`）；载入以后端为准，本机 localStorage 原型（`STORAGE_KEY`）仅作一次性迁移源。
 * 当前使用是派生量——当前模式列表中第一个未被标记不可用的条目；不可用集合 = 名单 readiness
 * 失效 ∪ 后端标记失效（`mergeUnavailable`），不存进本状态。
 */

export type AutoMode = 'normal' | 'dev';

export interface ModeState {
  /** 供应商名，优先顺序（先者优先）。 */
  order: string[];
}

export interface AutoSelectState {
  mode: AutoMode;
  /** 跳过阈值：接入后端后，同一供应商连续失败达到此次数即跳过；缺省 3。预览期不驱动任何转移。 */
  threshold: number;
  modes: Record<AutoMode, ModeState>;
}

/** 本机原型存档的 localStorage 键，仅在后端配置为空时作一次性迁移源；脚注向用户声明此点。 */
export const STORAGE_KEY = 'coopanion.autoselect.prototype.v1';
export const DEFAULT_THRESHOLD = 3;

/** 后端 companion 配置组 id 与自动选择的四个键（顺序为逗号串，空串即该模式关闭自动选择）。 */
export const AUTOSELECT_GROUP = 'companion';
export const NORMAL_ORDER_KEY = 'companion.autoSelectNormalOrder';
export const DEV_ORDER_KEY = 'companion.autoSelectDevOrder';
export const THRESHOLD_KEY = 'companion.autoSelectThreshold';
/** 主开关配置键：关时一切按手动切换（缺省 false），开且顺序非空时自动选择接管。 */
export const ENABLED_KEY = 'companion.autoSelectEnabled';

/** 后端顺序串解析为供应商名列表：去空白、丢空项、按首次出现去重；非字符串读为空列表。 */
export function parseBackendOrder(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const name = part.trim();
    if (name && !seen.has(name)) { seen.add(name); out.push(name); }
  }
  return out;
}

/** 把后端顺序对齐到当前名单作显示排列：名单外的剔除，缺失的按名单顺序追加到尾部。 */
function displayOrder(order: readonly string[], names: readonly string[]): string[] {
  const keep = new Set(names);
  const kept = order.filter((n, i, all) => keep.has(n) && all.indexOf(n) === i);
  return [...kept, ...names.filter((n) => !kept.includes(n))];
}

/** 后端配置值（companion 组相关键）加当前名单得出页面状态；顺序为空时显示为名单原序（自动选择仍关闭，直到写入非空顺序）。 */
export function backendState(
  values: { normalOrder?: unknown; devOrder?: unknown; threshold?: unknown },
  names: readonly string[],
): AutoSelectState {
  const threshold = typeof values.threshold === 'number' && Number.isInteger(values.threshold) && values.threshold >= 1
    ? values.threshold
    : DEFAULT_THRESHOLD;
  return {
    mode: 'normal',
    threshold,
    modes: {
      normal: { order: displayOrder(parseBackendOrder(values.normalOrder), names) },
      dev: { order: displayOrder(parseBackendOrder(values.devOrder), names) },
    },
  };
}

/** 后端状态面里一个被标记失效的供应商的读数（计数、错误摘要、下次探测时刻）。 */
export interface BackendDownInfo {
  failures: number;
  lastError: string | null;
  nextProbeAt: string | null;
}

const isRecordLoose = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 从 `/api/status` 的 `autoSelect.providers` 里取出被标记失效的供应商；形状不合的条目忽略。 */
export function downFromStatus(providers: unknown): Map<string, BackendDownInfo> {
  const down = new Map<string, BackendDownInfo>();
  if (!Array.isArray(providers)) return down;
  for (const p of providers) {
    if (!isRecordLoose(p) || typeof p.name !== 'string' || !p.name || p.invalid !== true) continue;
    down.set(p.name, {
      failures: typeof p.failures === 'number' && Number.isInteger(p.failures) && p.failures >= 0 ? p.failures : 0,
      lastError: typeof p.lastError === 'string' && p.lastError ? p.lastError : null,
      nextProbeAt: typeof p.nextProbeAt === 'string' && p.nextProbeAt ? p.nextProbeAt : null,
    });
  }
  return down;
}

/** 从 `/api/status` 的 `autoSelect` 字段读主开关；形状不合返回 null（页面保留当前值）。 */
export function enabledOf(autoSelect: unknown): boolean | null {
  if (!isRecordLoose(autoSelect)) return null;
  return typeof autoSelect.enabled === 'boolean' ? autoSelect.enabled : null;
}

/** 失效集合 = readiness 失效 ∪ 后端标记失效，同一套呈现（is-unavailable 与状态位）消费它。 */
export function mergeUnavailable(
  readinessFailed: ReadonlySet<string>,
  down: ReadonlyMap<string, BackendDownInfo>,
): Set<string> {
  return new Set([...readinessFailed, ...down.keys()]);
}

const emptyMode = (names: readonly string[]): ModeState => ({ order: [...names] });

/** 无存档时的初始状态：两个模式各按当前名单的顺序全量加入。 */
export function seedState(names: readonly string[]): AutoSelectState {
  return {
    mode: 'normal',
    threshold: DEFAULT_THRESHOLD,
    modes: { normal: emptyMode(names), dev: emptyMode(names) },
  };
}

/**
 * 当前使用的供应商：当前模式列表中第一个不在 `unavailable` 内的条目。
 * 不传 `unavailable` 时即列表第一项；全部不可用或列表为空时为 null。
 */
export function currentOf(state: AutoSelectState, mode: AutoMode, unavailable?: ReadonlySet<string>): string | null {
  return state.modes[mode].order.find((name) => !unavailable?.has(name)) ?? null;
}

/** 在当前顺序中与相邻条目交换（上移/下移按钮的键盘可达替代路径）。 */
export function moveBy(state: AutoSelectState, mode: AutoMode, name: string, delta: -1 | 1): void {
  const order = state.modes[mode].order;
  const i = order.indexOf(name);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
}

/** 拖动松手后的新顺序：按给定顺序排列当前条目（去重、丢弃名单外的名字），未提到的条目按原序补到尾部。 */
export function setOrder(state: AutoSelectState, mode: AutoMode, names: readonly string[]): void {
  const m = state.modes[mode];
  const seen = new Set<string>();
  const picked = names.filter((n) => m.order.includes(n) && !seen.has(n) && seen.add(n));
  m.order = [...picked, ...m.order.filter((n) => !seen.has(n))];
}

/** 把两模式的顺序对齐到给定名单：名单外的剔除，缺失的按名单顺序追加到尾部，使 order 成为名单的一个排列。 */
export function syncToCatalog(state: AutoSelectState, names: readonly string[]): void {
  const keep = new Set(names);
  for (const key of ['normal', 'dev'] as const) {
    const seen = new Set<string>();
    const kept = state.modes[key].order.filter((n) => keep.has(n) && !seen.has(n) && seen.add(n));
    state.modes[key].order = [...kept, ...names.filter((n) => !seen.has(n))];
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNames = (v: unknown): v is string[] => Array.isArray(v) && v.every((n) => typeof n === 'string');

function parseMode(v: unknown, names: readonly string[]): ModeState | null {
  if (!isRecord(v) || !isNames(v.order)) return null;
  const keep = new Set(names);
  const kept = v.order.filter((n, i, all) => keep.has(n) && all.indexOf(n) === i);
  // 旧存档的未加入形态：缺失的供应商按名单顺序补到尾部，全量有序
  return { order: [...kept, ...names.filter((n) => !kept.includes(n))] };
}

/**
 * 解析已存的原型状态；形状对不上就返回 null，由调用方重新播种。
 * 旧版存档里多出的 failures/cooldown/nextProbe 字段不在读取范围内，直接忽略。
 */
export function parseStored(raw: string | null, names: readonly string[]): AutoSelectState | null {
  if (!raw) return null;
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return null; }
  if (!isRecord(data)) return null;
  const normal = parseMode(data.modes && isRecord(data.modes) ? data.modes.normal : undefined, names);
  const dev = parseMode(data.modes && isRecord(data.modes) ? data.modes.dev : undefined, names);
  if (!normal || !dev) return null;
  const threshold = typeof data.threshold === 'number' && Number.isInteger(data.threshold) && data.threshold >= 1
    ? data.threshold
    : DEFAULT_THRESHOLD;
  return {
    mode: data.mode === 'dev' ? 'dev' : 'normal',
    threshold,
    modes: { normal, dev },
  };
}

export function serialize(state: AutoSelectState): string {
  return JSON.stringify(state);
}
