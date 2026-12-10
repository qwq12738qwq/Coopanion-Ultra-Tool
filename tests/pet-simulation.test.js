// The pet page's simulation while its window is covered (web/frame-loop.js): a covered window is given no display
// refresh but keeps its timers, and the simulation must go on stepping then. The same callback advances the page
// clock, the orders, the bubbles' text and the body (web/pet-app.js's `frame`), so a loop that waits for a refresh
// stops `pet_ask`'s timeout, a bubble's typing and `pet_move_to`'s return with it.
//
// The harness differs from tests/frame-loop.test.js in what it withholds: that file's `asleep` is a stretch with no
// refreshes and no timers, this one is a stretch with no refreshes only, timers keeping their time throughout. What
// becomes of a frame request made inside that stretch is `replay`'s: 'replay' runs it at the first refresh after the
// window is shown again, 'drop' loses it. A browser may do either, so the simulation is required to go on under both.
import { describe, expect, it } from 'vitest';
import { RESTING_FPS, runFrames } from '../packages/cortico-world-desktop-pet/web/frame-loop.js';

/** web/pet-app.js's HIDDEN_FPS, which it does not export: frames a second while the pet window is hidden. */
const HIDDEN_FPS = 10;
/** web/pet-app.js's `prefs.frameRate` default: frames a second while the body moves. */
const MOVING_FPS = 60;
/** The display the loop runs on: a refresh every 1/60 s. */
const HZ = 60;
/** When the window is covered, ms: after a visible second, in which the loop learns the pace its frames return. */
const COVERED_FROM = 1000;
/** How long a run lasts, ms: the visible second and then 30 covered ones, unless a test says otherwise. */
const RUN_MS = 31_000;
/** The covered seconds the expectations are written for. */
const COVERED_SECONDS = 30;

/**
 * Runs the loop for `runMs` on a `HZ` display, the window covered from `covered[0]` to `covered[1]` (the run's end by
 * default), and returns the frames it ran (`{ now, dt }`, `dt` the seconds the frame advanced the page clock), the
 * refreshes `refreshed` heard, and the frames run over a span of time.
 */
function simulate(pace, runMs, { covered = [COVERED_FROM, Infinity], replay = 'replay' } = {}) {
  const [from, to] = covered;
  const refresh = 1000 / HZ;
  let t = 0;
  const queue = [];
  const isCovered = (ms) => ms >= from && ms < to;
  const raf = (cb) => {
    const when = (Math.floor(t / refresh + 1e-9) + 1) * refresh;
    if (!isCovered(when)) { queue.push({ when, run: () => cb(when) }); return; }
    // a covered window draws nothing, so no callback comes; a browser either runs the request at the first refresh
    // after the window is shown again, or drops it
    if (replay === 'replay' && Number.isFinite(to)) queue.push({ when: to, run: () => cb(to) });
  };
  const timer = (cb, ms) => queue.push({ when: t + ms, run: cb });
  const frames = [];
  const refreshedAt = [];
  runFrames((steps, now) => {
    frames.push({ now, dt: steps.reduce((sum, step) => sum + step, 0) });
    return pace;
  }, { raf, timer, clock: () => t, refreshed: (now) => refreshedAt.push(now) });
  for (;;) {
    queue.sort((a, b) => a.when - b.when);
    const next = queue.shift();
    if (!next || next.when > runMs) break;
    t = next.when;
    next.run();
  }
  /** The frames whose timestamp is in (from, to), and the seconds of the page clock they advanced. */
  const between = (from, to) => {
    const run = frames.filter((frame) => frame.now > from && frame.now < to);
    return { count: run.length, advanced: run.reduce((sum, frame) => sum + frame.dt, 0) };
  };
  return {
    refreshedAt,
    /** The frames run once the window was covered, and the seconds they advanced. */
    whileCovered: () => between(from, to),
    /** The frames run after `at`, and the seconds they advanced. */
    after: (at) => between(at, Infinity),
    /** The seconds of the page clock the whole run advanced, covered and visible alike. */
    advanced: frames.reduce((sum, frame) => sum + frame.dt, 0),
  };
}

describe('the pet simulation while the window is covered', () => {
  it('steps the page clock at the hidden rate with no display refresh: about 300 frames in 30 s', () => {
    const { count, advanced } = simulate({ fps: HIDDEN_FPS, refresh: false }, RUN_MS).whileCovered();
    expect(count).toBeGreaterThan(HIDDEN_FPS * COVERED_SECONDS * 0.95);
    expect(count).toBeLessThan(HIDDEN_FPS * COVERED_SECONDS * 1.05);
    expect(advanced).toBeGreaterThan(COVERED_SECONDS * 0.95);
  });

  it('steps the page clock at the resting rate with no display refresh: about 900 frames in 30 s', () => {
    const { count, advanced } = simulate({ fps: RESTING_FPS, refresh: false }, RUN_MS).whileCovered();
    expect(count).toBeGreaterThan(RESTING_FPS * COVERED_SECONDS * 0.95);
    expect(count).toBeLessThan(RESTING_FPS * COVERED_SECONDS * 1.05);
    expect(advanced).toBeGreaterThan(COVERED_SECONDS * 0.95);
  });

  it('runs no frame while the window is covered when the page moves on display refreshes', () => {
    // the control: a moving page draws on every refresh, and stands still while the refreshes are stopped
    const run = simulate({ fps: MOVING_FPS, refresh: true }, RUN_MS);
    expect(run.after(0).count).toBeGreaterThan(0.75 * MOVING_FPS);
    expect(run.whileCovered().count).toBe(0);
  });

  it('hears no display refresh while the window is covered, so a watchdog on `refreshed` goes quiet too', () => {
    const run = simulate({ fps: HIDDEN_FPS, refresh: false }, RUN_MS);
    expect(run.refreshedAt.filter((now) => now >= COVERED_FROM).length).toBe(0);
    expect(run.refreshedAt.length).toBeGreaterThan(5);
  });

  it('steps the simulation again once the window is shown again, the pending request being delivered then', () => {
    const run = simulate({ fps: HIDDEN_FPS, refresh: false }, RUN_MS, { covered: [COVERED_FROM, 11_000] });
    const shown = run.after(11_000);
    expect(shown.count).toBeGreaterThan(HIDDEN_FPS * 20 * 0.95);
    expect(shown.advanced).toBeGreaterThan(20 * 0.95);
  });

  it('goes on stepping after the window is shown again when the request made while covered is lost', () => {
    // the timer runs throughout, so a simulation stepped by it needs no refresh to keep going: losing the one
    // request the loop made before the window was covered must not end the loop
    const run = simulate({ fps: HIDDEN_FPS, refresh: false }, RUN_MS, { covered: [COVERED_FROM, 11_000], replay: 'drop' });
    const shown = run.after(11_000);
    expect(shown.count).toBeGreaterThan(HIDDEN_FPS * 20 * 0.95);
    expect(shown.advanced).toBeGreaterThan(20 * 0.95);
  });

  it('keeps the page clock on real time across a covered stretch, as it does across a visible one', () => {
    // the generous case: the browser wakes the loop at the first refresh after the window is shown again. The clock
    // still loses the covered stretch, since one frame advances it by at most MAX_GAP, 21.2 s of the 31 s run
    const run = simulate({ fps: HIDDEN_FPS, refresh: false }, RUN_MS, { covered: [COVERED_FROM, 11_000] });
    expect(run.advanced).toBeGreaterThan(RUN_MS / 1000 - 0.5);
  });
});
