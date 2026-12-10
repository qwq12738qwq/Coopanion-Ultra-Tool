// The pet page's two clocks (web/frame-loop.js) on simulated displays: ticks advance the page on timers and
// draws paint it on display refreshes. A display of `hz` gives a refresh every 1/hz s, with the refresh's time;
// timers fire when due, or later when said so.
import { describe, expect, it, vi } from 'vitest';
import { FAULT_FRAMES, MAX_GAP, MAX_STEP, RESTING_FPS, runFrames, stepsFor } from '../packages/cortico-world-desktop-pet/web/frame-loop.js';

const sum = (xs) => xs.reduce((a, b) => a + b, 0);

/**
 * Runs the loop for `seconds` on a display of `hz`, `pace` giving its rates in frames a second (`{ tick, draw }`,
 * a `draw` of 0 the display's). `late` delays every timer by that many ms; `asleep` is [from, to] (ms) when
 * neither refreshes nor timers come; `blind` is [from, to] when refreshes stop and timers go on (a covered
 * window). `tick(info)` and `draw(info)` run in place of the page's work and may throw; `refreshed` may throw
 * too, and `onError` hears the loop's report.
 */
function simulate(hz, pace, seconds, { late = 0, asleep = null, blind = null, tick = null, draw = null, refreshed = null, onError = null } = {}) {
  let t = 0;
  const queue = [];
  const refresh = 1000 / hz;
  const awake = (ms) => (asleep && ms > asleep[0] && ms < asleep[1] ? asleep[1] : ms);
  const raf = (cb) => {
    const when = awake((Math.floor(t / refresh + 1e-9) + 1) * refresh);
    // a covered window is given no refresh, and a request made in that stretch is dropped
    if (blind && when >= blind[0] && when < blind[1]) return;
    queue.push({ when, run: () => cb(when) });
  };
  const timer = (cb, ms) => queue.push({ when: awake(t + ms + late), run: cb });
  let advanced = 0, longest = 0, end = 0, gap = 0, ticks = 0, draws = 0;
  const tickTimes = [], drawTimes = [], refreshing = [];
  runFrames({
    tick: (steps, now, was) => {
      ticks++;
      advanced += sum(steps);
      longest = Math.max(longest, ...steps);
      gap = Math.max(gap, now - was);
      end = now;
      tickTimes.push(now);
      return tick?.({ steps, now, was, frame: ticks });
    },
    draw: (now) => {
      draws++;
      drawTimes.push(now);
      return draw?.({ now, frame: draws });
    },
    ...(pace ? { pace: typeof pace === 'function' ? pace : () => pace } : {}),
  }, {
    raf, timer, clock: () => t,
    refreshed: (now) => { refreshing.push(now); return refreshed?.(now); },
    ...(onError ? { onError } : {}),
  });
  for (;;) {
    queue.sort((a, b) => a.when - b.when);
    const next = queue.shift();
    if (!next || next.when > seconds * 1000) break;
    t = next.when;
    next.run();
  }
  return { advanced, ticks, draws, longest, end: end / 1000, gap: gap / 1000, tickTimes, drawTimes, refreshing };
}

/**
 * Runs a page whose stepping and drawing are one call, which returns `pace` (`{ fps, refresh }`), for `seconds`
 * on a display of `hz`, and returns the clock time it advanced by, how many calls it took, the longest step one
 * took, every call's time (ms), and the mean distance between the calls (ms). `blind` is [from, to] when refreshes
 * stop and timers go on; what a request made then becomes is `replay`'s, as in `simulate`.
 */
function simulateOne(hz, pace, seconds, { blind = null, replay = 'replay' } = {}) {
  let t = 0;
  const queue = [];
  const refresh = 1000 / hz;
  const raf = (cb) => {
    const when = (Math.floor(t / refresh + 1e-9) + 1) * refresh;
    if (blind && when >= blind[0] && when < blind[1]) {
      if (replay === 'replay') queue.push({ when: blind[1], run: () => cb(blind[1]) });
      return;
    }
    queue.push({ when, run: () => cb(when) });
  };
  const timer = (cb, ms) => queue.push({ when: t + ms, run: cb });
  let advanced = 0, calls = 0, longest = 0, end = 0;
  const times = [];
  runFrames((steps, now) => {
    calls++;
    advanced += sum(steps);
    longest = Math.max(longest, ...steps);
    end = now;
    times.push(now);
    return pace;
  }, { raf, timer, clock: () => t });
  for (;;) {
    queue.sort((a, b) => a.when - b.when);
    const next = queue.shift();
    if (!next || next.when > seconds * 1000) break;
    t = next.when;
    next.run();
  }
  const spacing = times.length > 1 ? (times.at(-1) - times[0]) / (times.length - 1) : null;
  return { advanced, calls, longest, end: end / 1000, times, spacing };
}

const DISPLAYS = [30, 50, 60, 75, 90, 120, 144, 165, 240];

describe('frame loop', () => {
  for (const rate of [10, 20, 30, 60]) {
    it(`keeps the clock on real time on every display at ${rate} ticks a second`, () => {
      for (const hz of DISPLAYS) {
        for (const late of [0, 4]) {
          const run = simulate(hz, { tick: rate, draw: RESTING_FPS }, 30, { late });
          const where = `${hz} Hz, timers ${late} ms late`;
          // the clock reaches the last tick's time, whatever the display does to the gaps between its refreshes
          expect(run.end, where).toBeGreaterThan(30 - .15);
          expect(run.advanced, where).toBeCloseTo(run.end, 6);
          expect(run.longest, where).toBeLessThanOrEqual(MAX_STEP + 1e-12);
          // the display is not the tick's clock: its rate holds at every refresh rate
          expect(Math.abs(run.ticks / 30 - rate) / rate, where).toBeLessThan(.05);
        }
      }
    });
  }

  for (const rate of [30, 60, 120, 144, 0]) {
    it(`draws at ${rate || 'the display'}'s rate, no faster than the display`, () => {
      for (const hz of DISPLAYS) {
        const run = simulate(hz, { tick: 30, draw: rate }, 30);
        const want = rate > 0 ? Math.min(rate, hz) : hz;
        const where = `${hz} Hz`;
        expect(Math.abs(run.draws / 30 - want) / want, where).toBeLessThan(.06);
        // drawing and stepping are separate clocks: neither holds the other back
        expect(Math.abs(run.ticks / 30 - 30) / 30, where).toBeLessThan(.05);
        expect(run.advanced, where).toBeCloseTo(run.end, 6);
      }
    });
  }

  it('goes on stepping while the window is covered, and draws again once it is shown', () => {
    const run = simulate(60, { tick: 10, draw: 60 }, 31, { blind: [1000, 11_000] });
    const covered = (times) => times.filter((at) => at > 1000 && at < 11_000).length;
    expect(covered(run.tickTimes)).toBeGreaterThan(10 * 10 * .95);
    expect(covered(run.drawTimes)).toBe(0);
    // the clock keeps real time across the covered stretch: the ticks went on through it
    expect(run.advanced).toBeGreaterThan(31 - .5);
    // and drawing comes back on its own once refreshes do
    expect(run.drawTimes.filter((at) => at > 11_000).length).toBeGreaterThan(60 * 18 * .95);
  });

  it('drops what a long gap holds past MAX_GAP and goes on from there', () => {
    const run = simulate(60, { tick: 10, draw: RESTING_FPS }, 30, { asleep: [10_000, 20_000] });
    expect(run.gap).toBeGreaterThanOrEqual(10);
    expect(run.advanced).toBeCloseTo(run.end - run.gap + MAX_GAP, 6);
    expect(run.longest).toBeLessThanOrEqual(MAX_STEP + 1e-12);
  });

  it('cuts a tick\'s time into equal steps of at most MAX_STEP', () => {
    expect(stepsFor(.016)).toEqual([.016]);
    expect(stepsFor(MAX_STEP)).toEqual([MAX_STEP]);
    const steps = stepsFor(.0555);
    expect(steps).toHaveLength(2);
    expect(sum(steps)).toBeCloseTo(.0555, 12);
    expect(sum(stepsFor(5))).toBeCloseTo(MAX_GAP, 12);
    expect(Math.max(...stepsFor(5))).toBeLessThanOrEqual(MAX_STEP);
    expect(stepsFor(0)).toEqual([0]);
    expect(stepsFor(-.01)).toEqual([0]);
  });

  /** The mean distance between `times`, ms; null with fewer than two. */
  const stepMs = (times) => (times.length > 1 ? (times[times.length - 1] - times[0]) / (times.length - 1) : null);

  it('keeps the ticks coming, and their rate, when the tick throws on every call', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const run = simulate(60, { tick: 10, draw: RESTING_FPS }, 30, {
        // one tick returns, every tick after it throws, as a body broken from its second tick
        tick: ({ frame }) => { if (frame > 1) throw new Error('broken body'); },
      });
      // the loop asked for ticks for the whole run, at the pace the one tick that returned set
      expect(run.ticks).toBeGreaterThan(290);
      expect(Math.abs(run.ticks / 30 - 10) / 10).toBeLessThan(.05);
      expect(stepMs(run.tickTimes)).toBeCloseTo(100, 0);
      // the same error is logged once, not once a tick
      expect(error).toHaveBeenCalledTimes(1);
    } finally { error.mockRestore(); }
  });

  it('goes on at the resting rate when no pace is given and the first tick throws', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const run = simulate(60, undefined, 30, {
        tick: () => { throw new Error('broken first tick'); },
        draw: () => {},
      });
      expect(Math.abs(run.ticks / 30 - RESTING_FPS) / RESTING_FPS).toBeLessThan(.05);
      expect(stepMs(run.tickTimes)).toBeCloseTo(1000 / RESTING_FPS, 0);
    } finally { error.mockRestore(); }
  });

  it('steps and paces the ticks on when a display refresh listener throws', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const run = simulate(60, { tick: 20, draw: RESTING_FPS }, 30, { refreshed: () => { throw new Error('broken refresh listener'); } });
      expect(Math.abs(run.ticks / 30 - 20) / 20).toBeLessThan(.05);
      expect(stepMs(run.tickTimes)).toBeCloseTo(50, 0);
      expect(run.longest).toBeLessThanOrEqual(MAX_STEP + 1e-12);
      expect(error).toHaveBeenCalledTimes(1);
    } finally { error.mockRestore(); }
  });

  it('reports a run of calls that throw once, after FAULT_FRAMES of them', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reports = [];
    try {
      // 10 a second for half a second: too few calls to reach the threshold
      simulate(60, { tick: 10, draw: RESTING_FPS }, .5, {
        tick: () => { throw new Error('broken body'); },
        onError: (...args) => reports.push(args),
      });
      expect(reports).toEqual([]);
      simulate(60, { tick: 10, draw: RESTING_FPS }, 30, {
        tick: () => { throw new Error('broken body'); },
        onError: (...args) => reports.push(args),
      });
      expect(reports).toHaveLength(1);
      expect(reports[0][1]).toBe(FAULT_FRAMES);
      expect(reports[0][0].message).toBe('broken body');
    } finally { error.mockRestore(); }
  });

  it('reports a run of draws that throw on the draw clock, which goes on drawing', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reports = [];
    try {
      const run = simulate(60, { tick: 10, draw: 60 }, 30, {
        draw: () => { throw new Error('broken stage'); },
        onError: (...args) => reports.push(args),
      });
      expect(run.draws).toBeGreaterThan(60 * 30 * .9);
      expect(Math.abs(run.ticks / 30 - 10) / 10).toBeLessThan(.05);
      expect(reports).toHaveLength(1);
      expect(reports[0][1]).toBe(FAULT_FRAMES);
      expect(error).toHaveBeenCalledTimes(1);
    } finally { error.mockRestore(); }
  });

  it('hears every display refresh, the ones it does not draw on included', () => {
    const run = simulate(60, { tick: RESTING_FPS, draw: 10 }, 10);
    expect(Math.abs(run.refreshing.length / 10 - 60) / 60).toBeLessThan(.05);
    expect(Math.abs(run.draws / 10 - 10) / 10).toBeLessThan(.06);
  });

  for (const [name, pace, rate] of [
    ['by timer', { fps: 10, refresh: false }, 10],
    ['on refreshes below the display rate', { fps: 40, refresh: true }, 40],
    ['on every refresh', { fps: 0, refresh: true }, 60],
    ['on refreshes above it', { fps: 144, refresh: true }, 60],
  ]) {
    it(`keeps a page that steps and draws in one call on real time, ${name}`, () => {
      const run = simulateOne(60, pace, 30);
      expect(run.end).toBeGreaterThan(30 - .15);
      expect(run.advanced).toBeCloseTo(run.end, 6);
      expect(run.longest).toBeLessThanOrEqual(MAX_STEP + 1e-12);
      expect(Math.abs(run.calls / 30 - rate) / rate).toBeLessThan(.05);
      expect(run.spacing).toBeCloseTo(1000 / rate, 0);
    });
  }

  for (const replay of ['replay', 'drop']) {
    it(`keeps a page that steps on refreshes going after a covered stretch, a pending request being ${replay === 'replay' ? 'delivered then' : 'lost'}`, () => {
      const run = simulateOne(60, { fps: 0, refresh: true }, 31, { blind: [1000, 11_000], replay });
      // nothing runs while the display gives nothing: the page's clock is the display's
      expect(run.times.filter((at) => at > 1000 && at < 11_000)).toHaveLength(0);
      // and it goes on once refreshes come back, with or without the request made before the covered stretch
      expect(run.times.filter((at) => at > 11_000).length).toBeGreaterThan(60 * 19 * .95);
    });
  }
});
