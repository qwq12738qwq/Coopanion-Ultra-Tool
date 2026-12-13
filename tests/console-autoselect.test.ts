import { describe, expect, it } from 'vitest';
import {
  addTo, currentOf, moveBy, parseStored, pruneToCatalog, removeFrom, seedState, serialize, setOrder,
} from '../console/features/autoselect/state.ts';

const NAMES = ['a', 'b', 'c'];

describe('autoselect preview state', () => {
  it('seeds both modes with the catalog order and makes the first entry current', () => {
    const s = seedState(NAMES);
    expect(s.threshold).toBe(3);
    expect(s.mode).toBe('normal');
    expect(currentOf(s, 'normal')).toBe('a');
    expect(currentOf(s, 'dev')).toBe('a');
    expect(currentOf(seedState([]), 'normal')).toBeNull();
  });

  it('keeps the two modes independent', () => {
    const s = seedState(NAMES);
    moveBy(s, 'normal', 'a', 1);
    expect(s.modes.normal.order).toEqual(['b', 'a', 'c']);
    expect(s.modes.dev.order).toEqual(['a', 'b', 'c']);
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

  it('setOrder keeps only listed names, deduplicated, in the given order', () => {
    const s = seedState(NAMES);
    setOrder(s, 'normal', ['c', 'a', 'c', 'zzz']);
    expect(s.modes.normal.order).toEqual(['c', 'a']);
    expect(currentOf(s, 'normal')).toBe('c');
  });

  it('add appends at the tail and remove drops the entry from the sequence only', () => {
    const s = seedState([]);
    addTo(s, 'normal', 'a');
    addTo(s, 'normal', 'b');
    addTo(s, 'normal', 'a');
    expect(s.modes.normal.order).toEqual(['a', 'b']);
    removeFrom(s, 'normal', 'a');
    expect(s.modes.normal.order).toEqual(['b']);
    expect(currentOf(s, 'normal')).toBe('b');
    removeFrom(s, 'normal', 'b');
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

  it('round-trips through serialization and prunes names outside the catalog', () => {
    const s = seedState(NAMES);
    setOrder(s, 'dev', ['c', 'b', 'a']);
    s.mode = 'dev';
    const back = parseStored(serialize(s), NAMES);
    expect(back).toEqual(s);
    expect(parseStored(serialize(s), ['b'])?.modes.dev.order).toEqual(['b']);
    const pruned = seedState(NAMES);
    pruneToCatalog(pruned, ['a']);
    expect(pruned.modes.normal.order).toEqual(['a']);
    expect(pruned.modes.dev.order).toEqual(['a']);
  });

  it('ignores extra fields from the earlier simulated storage format instead of failing', () => {
    const legacy = JSON.stringify({
      mode: 'normal',
      threshold: 4,
      nextProbeAt: 9999999999999,
      modes: {
        normal: { order: ['b', 'a'], failures: { a: 2 }, cooldownUntil: { a: 123 } },
        dev: { order: ['a'], failures: {}, cooldownUntil: {} },
      },
    });
    const parsed = parseStored(legacy, NAMES);
    expect(parsed).toEqual({
      mode: 'normal',
      threshold: 4,
      modes: { normal: { order: ['b', 'a'] }, dev: { order: ['a'] } },
    });
  });

  it('rejects malformed stored data', () => {
    expect(parseStored(null, NAMES)).toBeNull();
    expect(parseStored('not json', NAMES)).toBeNull();
    expect(parseStored('{"mode":"normal"}', NAMES)).toBeNull();
    expect(parseStored(JSON.stringify({ modes: { normal: { order: 'a' }, dev: { order: [] } } }), NAMES)).toBeNull();
  });
});
