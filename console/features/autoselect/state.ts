/**
 * 自动选择原型（真实供应商排序预览）的状态：普通/开发双模式各自一份全量供应商优先顺序
 * （order 恒为当前名单的一个排列），加全局一份跳过阈值与当前模式。
 * 当前使用是派生量——当前模式列表中第一个未被标记不可用的条目；不可用标记来自名单条目的
 * readiness（见 index.ts），不存进本状态。
 * 状态只存 localStorage（`STORAGE_KEY`，键名沿用先前模拟版，旧存档中已移除的字段在载入时忽略，
 * 未加入形态的旧顺序在载入时按名单顺序补齐到尾部），
 * 不写任何供应商配置；连续失败顺延与探测恢复在后端接入后才生效。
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

/** 原型状态的 localStorage 键；页面脚注向用户声明此键与仅预览的事实。 */
export const STORAGE_KEY = 'coopanion.autoselect.prototype.v1';
export const DEFAULT_THRESHOLD = 3;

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
