import { describe, expect, it } from 'vitest';
import {
  backendState, currentOf, downFromStatus, enabledOf, mergeUnavailable, moveBy,
  parseBackendOrder, parseStored, seedState, serialize, setOrder, syncToCatalog,
  DEFAULT_THRESHOLD,
} from '../console/features/autoselect/state.ts';

const NAMES = ['a', 'b', 'c'];

describe('autoselect preview state', () => {
  it('seeds both modes with the full catalog order and makes the first entry current', () => {
    const s = seedState(NAMES);
    expect(s.threshold).toBe(DEFAULT_THRESHOLD);
    expect(s.mode).toBe('normal');
    expect(s.modes.normal.order).toEqual(NAMES);
    expect(s.modes.dev.order).toEqual(NAMES);
    expect(currentOf(s, 'normal')).toBe('a');
    expect(currentOf(s, 'dev')).toBe('a');
    expect(currentOf(seedState([]), 'normal')).toBeNull();
  });

  it('currentOf skips unavailable entries, per mode, and is null when all are unavailable', () => {
    const s = seedState(NAMES);
    expect(currentOf(s, 'normal', new Set(['a']))).toBe('b');
    expect(currentOf(s, 'normal', new Set(['a', 'b']))).toBe('c');
    expect(currentOf(s, 'normal', new Set(NAMES))).toBeNull();
    expect(currentOf(s, 'normal', new Set())).toBe('a');
    expect(currentOf(s, 'normal')).toBe('a');
    moveBy(s, 'dev', 'a', 1);
    expect(currentOf(s, 'dev', new Set(['b']))).toBe('a');
    expect(currentOf(seedState([]), 'normal', new Set())).toBeNull();
  });

  it('unavailable marking is not stored: a round-trip keeps the full order for later derivation', () => {
    const s = seedState(NAMES);
    expect(currentOf(s, 'normal', new Set(['a', 'b']))).toBe('c');
    expect(parseStored(serialize(s), NAMES)).toEqual(s);
  });

  it('keeps the two modes independent', () => {
    const s = seedState(NAMES);
    moveBy(s, 'normal', 'a', 1);
    expect(s.modes.normal.order).toEqual(['b', 'a', 'c']);
    expect(s.modes.dev.order).toEqual(NAMES);
    expect(currentOf(s, 'normal')).toBe('b');
    expect(currentOf(s, 'dev')).toBe('a');
  });

  it('moveBy swaps with the neighbour and stops at both ends', () => {
    const s = seedState(NAMES);
    moveBy(s, 'normal', 'a', -1);
    expect(s.modes.normal.order).toEqual(NAMES);
    moveBy(s, 'normal', 'c', 1);
    expect(s.modes.normal.order).toEqual(NAMES);
    moveBy(s, 'normal', 'b', 1);
    expect(s.modes.normal.order).toEqual(['a', 'c', 'b']);
    moveBy(s, 'normal', 'zzz', 1);
    expect(s.modes.normal.order).toEqual(['a', 'c', 'b']);
  });

  it('setOrder applies the given permutation and keeps every entry', () => {
    const s = seedState(NAMES);
    setOrder(s, 'normal', ['c', 'a', 'c', 'zzz']);
    expect(s.modes.normal.order).toEqual(['c', 'a', 'b']);
    expect(currentOf(s, 'normal')).toBe('c');
    setOrder(s, 'normal', ['b', 'c', 'a']);
    expect(s.modes.normal.order).toEqual(['b', 'c', 'a']);
  });

  it('syncToCatalog prunes unknown names and appends missing ones in catalog order', () => {
    const s = seedState(NAMES);
    setOrder(s, 'normal', ['c', 'a', 'b']);
    syncToCatalog(s, ['a', 'b', 'd']);
    expect(s.modes.normal.order).toEqual(['a', 'b', 'd']);
    expect(s.modes.dev.order).toEqual(['a', 'b', 'd']);
    syncToCatalog(s, []);
    expect(s.modes.normal.order).toEqual([]);
    expect(currentOf(s, 'normal')).toBeNull();
  });

  it('reads back the stored threshold and falls back to the default for invalid values', () => {
    const s = seedState(NAMES);
    s.threshold = 5;
    expect(parseStored(serialize(s), NAMES)?.threshold).toBe(5);
    const bad = JSON.stringify({ ...JSON.parse(serialize(s)), threshold: 0 });
    expect(parseStored(bad, NAMES)?.threshold).toBe(3);
    const frac = JSON.stringify({ ...JSON.parse(serialize(s)), threshold: 2.5 });
    expect(parseStored(frac, NAMES)?.threshold).toBe(3);
  });

  it('round-trips through serialization', () => {
    const s = seedState(NAMES);
    setOrder(s, 'dev', ['c', 'b', 'a']);
    s.mode = 'dev';
    expect(parseStored(serialize(s), NAMES)).toEqual(s);
  });

  it('completes partial stored orders from the earlier not-added format instead of failing', () => {
    const partial = JSON.stringify({
      mode: 'normal',
      threshold: 4,
      nextProbeAt: 9999999999999,
      modes: {
        normal: { order: ['b', 'a'], failures: { a: 2 }, cooldownUntil: { a: 123 } },
        dev: { order: ['a'], failures: {}, cooldownUntil: {} },
      },
    });
    expect(parseStored(partial, NAMES)).toEqual({
      mode: 'normal',
      threshold: 4,
      modes: { normal: { order: ['b', 'a', 'c'] }, dev: { order: ['a', 'b', 'c'] } },
    });
  });

  it('parses backend comma orders and builds the display state from backend values', () => {
    expect(parseBackendOrder('b, a,,b, c ')).toEqual(['b', 'a', 'c']);
    expect(parseBackendOrder('')).toEqual([]);
    expect(parseBackendOrder(undefined)).toEqual([]);
    expect(parseBackendOrder(3)).toEqual([]);
    const s = backendState({ normalOrder: 'c,a', devOrder: 'zzz', threshold: 5 }, NAMES);
    // 名单外的名字剔除，缺失的按名单顺序补到尾部，双模式各自以后端列表为准
    expect(s.modes.normal.order).toEqual(['c', 'a', 'b']);
    expect(s.modes.dev.order).toEqual(['a', 'b', 'c']);
    expect(s.threshold).toBe(5);
    expect(currentOf(s, 'normal')).toBe('c');
    expect(backendState({}, NAMES).threshold).toBe(DEFAULT_THRESHOLD);
    expect(backendState({ threshold: 0 }, NAMES).threshold).toBe(DEFAULT_THRESHOLD);
    expect(backendState({ threshold: 2.5 }, NAMES).threshold).toBe(DEFAULT_THRESHOLD);
    // 空顺序显示为名单原序（自动选择关闭，直到页面写入非空顺序）
    expect(backendState({ normalOrder: '', devOrder: '' }, NAMES).modes.normal.order).toEqual(NAMES);
  });

  it('unions readiness failures with backend-marked-down providers for currentOf', () => {
    const down = downFromStatus([
      { name: 'a', invalid: true, failures: 3, lastError: 'HTTP 429 limited', lastStatus: 429, nextProbeAt: '2026-01-01T01:00:00.000Z' },
      { name: 'b', invalid: false, failures: 1 },
      { name: 42, invalid: true },
      'junk',
      { invalid: true },
    ]);
    expect(down.get('a')).toEqual({ failures: 3, lastError: 'HTTP 429 limited', nextProbeAt: '2026-01-01T01:00:00.000Z' });
    expect(down.has('b')).toBe(false);
    const unavailable = mergeUnavailable(new Set(['c']), down);
    expect(unavailable).toEqual(new Set(['a', 'c']));
    const s = seedState(NAMES);
    expect(currentOf(s, 'normal', unavailable)).toBe('b');
    expect(currentOf(s, 'normal', mergeUnavailable(new Set(NAMES), down))).toBeNull();
    expect(downFromStatus(undefined).size).toBe(0);
    expect(downFromStatus('nope').size).toBe(0);
  });

  it('reads the master switch from the status snapshot, null for malformed shapes', () => {
    expect(enabledOf({ enabled: true })).toBe(true);
    expect(enabledOf({ enabled: false })).toBe(false);
    expect(enabledOf({})).toBeNull();
    expect(enabledOf({ enabled: 'yes' })).toBeNull();
    expect(enabledOf(null)).toBeNull();
    expect(enabledOf(undefined)).toBeNull();
  });

  it('rejects malformed stored data', () => {
    expect(parseStored(null, NAMES)).toBeNull();
    expect(parseStored('not json', NAMES)).toBeNull();
    expect(parseStored('{"mode":"normal"}', NAMES)).toBeNull();
    expect(parseStored(JSON.stringify({ modes: { normal: { order: 'a' }, dev: { order: [] } } }), NAMES)).toBeNull();
  });
});
