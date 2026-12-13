/**
 * 自动选择原型的状态机（纯数据，无 DOM）：每个模式一份优先顺序与连续失败计数，
 * 第一个非冷却条目即当前使用；连续失败达到阈值进入冷却，到下一次探测恢复。
 * 状态只存 localStorage（`STORAGE_KEY`），不写任何供应商配置。
 */

export type AutoMode = 'normal' | 'dev';

export interface ModeState {
  /** 供应商名，优先顺序（先者优先）。 */
  order: string[];
  /** 供应商名 → 连续失败次数。 */
  failures: Record<string, number>;
  /** 供应商名 → 冷却结束时刻（epoch ms，到下一次探测）。 */
  cooldownUntil: Record<string, number>;
}

export interface AutoSelectState {
  mode: AutoMode;
  /** 连续失败达到此次数即冷却；缺省 3。 */
  threshold: number;
  /** 下一次探测时刻（epoch ms），全局一份。 */
  nextProbeAt: number;
  modes: Record<AutoMode, ModeState>;
}

/** 原型状态的 localStorage 键；页面脚注向用户声明此键与未接后端的事实。 */
export const STORAGE_KEY = 'coopanion.autoselect.prototype.v1';
export const DEFAULT_THRESHOLD = 3;
/** 探测间隔：60 分钟。 */
export const PROBE_MS = 60 * 60_000;
export const PROBE_MINUTES = PROBE_MS / 60_000;

const emptyMode = (names: readonly string[]): ModeState => ({ order: [...names], failures: {}, cooldownUntil: {} });

/** 无存档时的初始状态：两个模式各按当前名单的顺序全量加入。 */
export function seedState(names: readonly string[], now: number): AutoSelectState {
  return {
    mode: 'normal',
    threshold: DEFAULT_THRESHOLD,
    nextProbeAt: now + PROBE_MS,
    modes: { normal: emptyMode(names), dev: emptyMode(names) },
  };
}

export function isCooling(mode: ModeState, name: string, now: number): boolean {
  const until = mode.cooldownUntil[name];
  return until !== undefined && until > now;
}

/** 当前使用的供应商：顺序中第一个非冷却者；都没有时为 null。 */
export function currentOf(state: AutoSelectState, mode: AutoMode, now: number): string | null {
  return state.modes[mode].order.find((name) => !isCooling(state.modes[mode], name, now)) ?? null;
}

export function failuresOf(mode: ModeState, name: string): number {
  return mode.failures[name] ?? 0;
}

/** 距 `at` 还有几分钟（向上取整），已过时为 0。 */
export function minutesUntil(at: number, now: number): number {
  return Math.max(0, Math.ceil((at - now) / 60_000));
}

/**
 * 探测时刻已到时执行一次探测：两模式全部条目的冷却解除、连续失败计数归零，
 * 并把下次探测推到第一个未来时刻。返回是否真的执行了探测。
 */
export function runProbeDue(state: AutoSelectState, now: number): boolean {
  if (now < state.nextProbeAt) return false;
  for (const mode of [state.modes.normal, state.modes.dev]) {
    mode.cooldownUntil = {};
    mode.failures = {};
  }
  while (state.nextProbeAt <= now) state.nextProbeAt += PROBE_MS;
  return true;
}

/** 记录一次连续失败（原型按钮）；达到阈值则冷却到下一次探测，且计数停在阈值上直至恢复。 */
export function recordFailure(state: AutoSelectState, mode: AutoMode, name: string, now: number): void {
  runProbeDue(state, now);
  const m = state.modes[mode];
  if (!m.order.includes(name) || isCooling(m, name, now)) return;
  const n = failuresOf(m, name) + 1;
  m.failures[name] = n;
  if (n >= state.threshold) m.cooldownUntil[name] = state.nextProbeAt;
}

/** 一次成功：计数归零并解除冷却。 */
export function recordSuccess(state: AutoSelectState, mode: AutoMode, name: string): void {
  const m = state.modes[mode];
  delete m.failures[name];
  delete m.cooldownUntil[name];
}

/** 改阈值后立即按新阈值复核：计数已达新阈值且未冷却的条目进入冷却（冷却到下一次探测）；已冷却的不提前解除。 */
export function applyThreshold(state: AutoSelectState, now: number): void {
  runProbeDue(state, now);
  for (const mode of [state.modes.normal, state.modes.dev]) {
    for (const name of mode.order) {
      if (!isCooling(mode, name, now) && failuresOf(mode, name) >= state.threshold) {
        mode.cooldownUntil[name] = state.nextProbeAt;
      }
    }
  }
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

/** 移出自动选择序列（连同该模式下的计数与冷却记录）；不触及供应商本身。 */
export function removeFrom(state: AutoSelectState, mode: AutoMode, name: string): void {
  const m = state.modes[mode];
  m.order = m.order.filter((n) => n !== name);
  delete m.failures[name];
  delete m.cooldownUntil[name];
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
    for (const key of Object.keys(mode.failures)) if (!keep.has(key)) delete mode.failures[key];
    for (const key of Object.keys(mode.cooldownUntil)) if (!keep.has(key)) delete mode.cooldownUntil[key];
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNames = (v: unknown): v is string[] => Array.isArray(v) && v.every((n) => typeof n === 'string');
const isCounts = (v: unknown): v is Record<string, number> =>
  isRecord(v) && Object.values(v).every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0);

function parseMode(v: unknown, names: readonly string[]): ModeState | null {
  if (!isRecord(v) || !isNames(v.order) || !isCounts(v.failures) || !isCounts(v.cooldownUntil)) return null;
  const keep = new Set(names);
  const mode: ModeState = {
    order: v.order.filter((n, i, all) => keep.has(n) && all.indexOf(n) === i),
    failures: {},
    cooldownUntil: {},
  };
  for (const [k, n] of Object.entries(v.failures)) if (keep.has(k)) mode.failures[k] = n;
  for (const [k, n] of Object.entries(v.cooldownUntil)) if (keep.has(k)) mode.cooldownUntil[k] = n;
  return mode;
}

/** 解析已存的原型状态；形状或名单对不上就返回 null，由调用方重新播种。 */
export function parseStored(raw: string | null, names: readonly string[], now: number): AutoSelectState | null {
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
  const nextProbeAt = typeof data.nextProbeAt === 'number' && Number.isFinite(data.nextProbeAt) && data.nextProbeAt > now
    ? data.nextProbeAt
    : now + PROBE_MS;
  return {
    mode: data.mode === 'dev' ? 'dev' : 'normal',
    threshold,
    nextProbeAt,
    modes: { normal, dev },
  };
}

export function serialize(state: AutoSelectState): string {
  return JSON.stringify(state);
}
