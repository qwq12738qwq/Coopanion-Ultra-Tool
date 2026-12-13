/**
 * 自动选择原型（真实供应商排序预览）的状态：普通/开发双模式各自一份供应商优先顺序，
 * 加全局一份计划阈值与当前模式。当前使用是派生量——当前模式列表的第一项。
 * 状态只存 localStorage（`STORAGE_KEY`，键名沿用先前模拟版，旧存档中已移除的字段在载入时忽略），
 * 不写任何供应商配置；连续失败顺延与探测恢复在后端接入后才生效。
 */

export type AutoMode = 'normal' | 'dev';

export interface ModeState {
  /** 供应商名，优先顺序（先者优先）。 */
  order: string[];
}

export interface AutoSelectState {
  mode: AutoMode;
  /** 计划阈值：接入后端后，连续失败达到此次数即顺延；缺省 3。预览期不驱动任何转移。 */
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

/** 当前使用的供应商：当前模式列表的第一项；列表为空时为 null。 */
export function currentOf(state: AutoSelectState, mode: AutoMode): string | null {
  return state.modes[mode].order[0] ?? null;
}

/** 在当前顺序中与相邻条目交换（上移/下移按钮的键盘可达替代路径）。 */
export function moveBy(state: AutoSelectState, mode: AutoMode, name: string, delta: -1 | 1): void {
  const order = state.modes[mode].order;
  const i = order.indexOf(name);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
}

/** 加入当前模式列表尾部；已在列则无操作。 */
export function addTo(state: AutoSelectState, mode: AutoMode, name: string): void {
  const m = state.modes[mode];
  if (!m.order.includes(name)) m.order.push(name);
}

/** 移出自动选择序列；不触及供应商本身。 */
export function removeFrom(state: AutoSelectState, mode: AutoMode, name: string): void {
  const m = state.modes[mode];
  m.order = m.order.filter((n) => n !== name);
}

/** 拖动松手后的新顺序：以当前在列条目为准去重，丢弃名单外的名字。 */
export function setOrder(state: AutoSelectState, mode: AutoMode, names: readonly string[]): void {
  const m = state.modes[mode];
  const seen = new Set<string>();
  m.order = names.filter((n) => m.order.includes(n) && !seen.has(n) && seen.add(n));
}

/** 名单之外的条目从两模式中剔除（真实名单变化时调用）。 */
export function pruneToCatalog(state: AutoSelectState, names: readonly string[]): void {
  const keep = new Set(names);
  for (const mode of [state.modes.normal, state.modes.dev]) {
    mode.order = mode.order.filter((n) => keep.has(n));
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNames = (v: unknown): v is string[] => Array.isArray(v) && v.every((n) => typeof n === 'string');

function parseMode(v: unknown, names: readonly string[]): ModeState | null {
  if (!isRecord(v) || !isNames(v.order)) return null;
  const keep = new Set(names);
  return { order: v.order.filter((n, i, all) => keep.has(n) && all.indexOf(n) === i) };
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
