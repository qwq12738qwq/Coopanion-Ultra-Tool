import { describe, expect, it } from 'vitest';
import {
  addTo, applyThreshold, currentOf, isCooling, minutesUntil, parseStored, recordFailure,
  recordSuccess, removeFrom, runProbeDue, seedState, serialize, setOrder, PROBE_MS,
} from '../console/features/autoselect/state.ts';

const NOW = 1_000_000;
const NAMES = ['a', 'b', 'c'];

describe('autoselect prototype state', () => {
  it('seeds both modes with the catalog order and picks the first as current', () => {
    const s = seedState(NAMES, NOW);
    expect(s.threshold).toBe(3);
    expect(s.nextProbeAt).toBe(NOW + PROBE_MS);
    expect(currentOf(s, 'normal', NOW)).toBe('a');
    expect(currentOf(s, 'dev', NOW)).toBe('a');
  });

  it('cools a provider after threshold consecutive failures and advances current to the next', () => {
    const s = seedState(NAMES, NOW);
    recordFailure(s, 'normal', 'a', NOW);
    recordFailure(s, 'normal', 'a', NOW);
    expect(currentOf(s, 'normal', NOW)).toBe('a');
    recordFailure(s, 'normal', 'a', NOW);
    expect(isCooling(s.modes.normal, 'a', NOW)).toBe(true);
    expect(s.modes.normal.cooldownUntil['a']).toBe(NOW + PROBE_MS);
    expect(currentOf(s, 'normal', NOW)).toBe('b');
    // failures in one mode do not touch the other
    expect(currentOf(s, 'dev', NOW)).toBe('a');
  });

  it('resets the count on simulation of success, clearing cooldown too', () => {
    const s = seedState(NAMES, NOW);
    recordFailure(s, 'normal', 'a', NOW);
    recordFailure(s, 'normal', 'a', NOW);
    recordSuccess(s, 'normal', 'a');
    recordFailure(s, 'normal', 'a', NOW);
    recordFailure(s, 'normal', 'a', NOW);
    expect(isCooling(s.modes.normal, 'a', NOW)).toBe(false);
    recordFailure(s, 'normal', 'a', NOW);
    recordSuccess(s, 'normal', 'a');
    expect(isCooling(s.modes.normal, 'a', NOW)).toBe(false);
    expect(currentOf(s, 'normal', NOW)).toBe('a');
  });

  it('recovers every cooling provider at the probe time and reschedules it', () => {
    const s = seedState(NAMES, NOW);
    for (let i = 0; i < 3; i++) recordFailure(s, 'normal', 'a', NOW);
    for (let i = 0; i < 3; i++) recordFailure(s, 'dev', 'b', NOW);
    expect(runProbeDue(s, NOW + PROBE_MS - 1)).toBe(false);
    expect(runProbeDue(s, NOW + PROBE_MS)).toBe(true);
    expect(isCooling(s.modes.normal, 'a', NOW + PROBE_MS)).toBe(false);
    expect(s.modes.normal.failures).toEqual({});
    expect(s.modes.dev.failures).toEqual({});
    expect(s.nextProbeAt).toBe(NOW + 2 * PROBE_MS);
    expect(minutesUntil(s.nextProbeAt, NOW + PROBE_MS)).toBe(60);
  });

  it('returns no current provider when the list is empty or all entries cool', () => {
    const s = seedState(NAMES, NOW);
    s.modes.normal.order = [];
    expect(currentOf(s, 'normal', NOW)).toBeNull();
    const t = seedState(['a'], NOW);
    for (let i = 0; i < 3; i++) recordFailure(t, 'normal', 'a', NOW);
    expect(currentOf(t, 'normal', NOW)).toBeNull();
  });

  it('applies a lowered threshold to counts already recorded', () => {
    const s = seedState(NAMES, NOW);
    recordFailure(s, 'normal', 'a', NOW);
    recordFailure(s, 'normal', 'a', NOW);
    s.threshold = 2;
    applyThreshold(s, NOW);
    expect(isCooling(s.modes.normal, 'a', NOW)).toBe(true);
  });

  it('add appends at the tail, remove drops counters, setOrder keeps only listed names', () => {
    const s = seedState([], NOW);
    addTo(s, 'normal', 'a');
    addTo(s, 'normal', 'b');
    addTo(s, 'normal', 'a');
    expect(s.modes.normal.order).toEqual(['a', 'b']);
    recordFailure(s, 'normal', 'a', NOW);
    removeFrom(s, 'normal', 'a');
    expect(s.modes.normal.order).toEqual(['b']);
    expect(s.modes.normal.failures['a']).toBeUndefined();
    setOrder(s, 'normal', ['b', 'zzz']);
    expect(s.modes.normal.order).toEqual(['b']);
  });

  it('round-trips through serialization and rejects malformed stored data', () => {
    const s = seedState(NAMES, NOW);
    recordFailure(s, 'normal', 'a', NOW);
    const back = parseStored(serialize(s), NAMES, NOW);
    expect(back).toEqual(s);
    expect(parseStored('not json', NAMES, NOW)).toBeNull();
    expect(parseStored('{"mode":"normal"}', NAMES, NOW)).toBeNull();
    // names no longer in the catalog are pruned at parse time
    const pruned = parseStored(serialize(s), ['b'], NOW);
    expect(pruned?.modes.normal.order).toEqual(['b']);
    expect(pruned?.modes.normal.failures).toEqual({});
  });
});
