/**
 * The frame loop of the pet page (web/pet-app.js) and of the dressing page's preview (web/dress.js): the clock
 * that advances the page, and the one that draws it.
 *
 * `tick(steps)` advances the page on a timer and never waits for the display: a window that is covered,
 * minimized or hidden keeps its timers, so a bubble types out, an order times out and a walk arrives there too.
 * `draw(now)` draws the page on display refreshes: none comes while the window gets none, and drawing comes back
 * with the first one after.
 *
 * A tick advances the page's clock by the time since the tick before, in equal steps of at most MAX_STEP, which
 * keep the body's springs and the page's eases steady, and drops what is past MAX_GAP (the machine asleep, the
 * page held up): the clock goes on from where it was. Each tick is due one beat after the one before was due, not
 * after it ran, so a timer that wakes a few milliseconds late does not make every tick after it late.
 *
 * A tick or a draw that throws ends that call, not the loop: the error is logged once, until another says
 * something new, and a run of FAULT_FRAMES calls that threw on one clock reaches `onError(err, frames)` once.
 */

/** The longest step the clock and the body advance at once, in seconds. */
export const MAX_STEP = .05;
/** The most time one tick advances the clock, in seconds. */
export const MAX_GAP = .25;
/** Frames a second while the body is at rest. */
export const RESTING_FPS = 30;
/** Calls in a row that throw before `onError`, when the loop was given one, hears of it once. */
export const FAULT_FRAMES = 30;
/** How long a display refresh request may go unanswered before the loop asks again, in milliseconds. */
const ASK_AGAIN_MS = 1000;

/** `elapsed` seconds as the steps a tick takes: equal, MAX_STEP or less each, MAX_GAP in all; one step of 0 when no time passed. */
export function stepsFor(elapsed) {
  const t = Math.min(MAX_GAP, Math.max(0, elapsed));
  const n = Math.max(1, Math.ceil(t / MAX_STEP - 1e-9));
  return new Array(n).fill(t / n);
}

/**
 * Calls `tick(steps)` by timer and `draw(now)` on display refreshes. `pace()` returns the rates in force now,
 * `{ tick, draw }` frames a second: a `draw` of 0 is the display's. Either may be left out, the resting rate.
 * `refreshed(now)` hears every display refresh the loop gets, the ones it does not draw on included. `raf`,
 * `timer` and `clock` are the browser's unless a test stands in for them.
 *
 * A page that advances and draws in one call passes that call in place of the two: it returns `{ fps, refresh }`
 * and runs on the timer, or on display refreshes when `refresh` is on.
 *
 * A `refreshed`, a `tick` or a `draw` that throws leaves the loop running: that call is over, the next one is
 * asked for at the pace of the last call that returned, and the error is logged once, until another error says
 * something new. `onError(err, frames)` hears a run of FAULT_FRAMES calls that threw on one clock, once a run.
 */
export function runFrames(handlers, {
  refreshed,
  onError,
  raf = (cb) => requestAnimationFrame(cb),
  timer = (cb, ms) => setTimeout(cb, ms),
  clock = () => performance.now(),
} = {}) {
  /** A page whose stepping and drawing are one call: it says by its return how the next call comes. */
  const one = typeof handlers === 'function' ? handlers : null;
  const tick = one ?? handlers?.tick ?? null;
  const draw = one ? null : handlers?.draw ?? null;
  const pace = one ? null : handlers?.pace ?? null;

  /** The message last logged, so an error that keeps recurring is written once. */
  let logged = null;
  const note = (err) => {
    const msg = err?.message ?? String(err);
    if (msg === logged) return;
    logged = msg;
    console.error(err);
  };
  /** Calls that threw in a row on each clock, and whether `onError` heard of that run. */
  const faults = { tick: 0, draw: 0 }, told = { tick: false, draw: false };
  const failed = (side, err) => {
    note(err);
    if (told[side] || ++faults[side] < FAULT_FRAMES) return;
    told[side] = true;
    // the page goes on stepping and drawing on calls that throw: this says so once, and again after calls that return
    try { onError?.(err, faults[side]); } catch (e) { console.error(e); }
  };
  const returned = (side) => { faults[side] = 0; told[side] = false; };

  /** Frames a second each clock is asked for now. */
  let tickFps = RESTING_FPS, drawFps = RESTING_FPS;
  /** Whether a one-call page asked to run on display refreshes rather than on the timer. */
  let onRefresh = false;
  const readPace = () => {
    if (!pace) return;
    let p;
    try { p = pace(); } catch (e) { note(e); return; }
    if (p?.tick > 0) tickFps = p.tick;
    if (p?.draw >= 0) drawFps = p.draw;
  };
  /** What a one-call page's return says: its rate, and whether it runs on display refreshes. */
  const takePace = (p) => {
    if (typeof p?.fps === 'number' && p.fps >= 0) tickFps = drawFps = p.fps;
    if (typeof p?.refresh === 'boolean') onRefresh = p.refresh;
  };
  readPace();

  /** One tick's beat: a rate of 0, or one the display never reaches, still steps at the resting rate. */
  const beat = () => 1000 / (tickFps > 0 ? tickFps : RESTING_FPS);

  /* ---------- the clock that advances the page: a timer, whatever the display does ---------- */
  /** Whether the page steps on the timer at all: a one-call page on refreshes does not. */
  const stepsOnTimer = () => !!tick && !(one && onRefresh);
  /** The time the page has been advanced to, when the next tick is due, and whether its timer is set. */
  let lastTickAt = clock(), tickDueAt = lastTickAt + beat(), tickArmed = false;
  const armTick = () => {
    if (tickArmed || !stepsOnTimer()) return;
    tickArmed = true;
    timer(bringTick, Math.max(0, tickDueAt - clock()));
  };
  function bringTick() {
    tickArmed = false;
    stepTick();
  }
  /**
   * Puts the next tick one beat after the last one was due, and starts the count again after a timer that woke a
   * whole beat late: a timer woken by the machine or the process, not by its own drift.
   */
  const aimTick = (now) => { tickDueAt = now - tickDueAt > beat() ? now + beat() : tickDueAt + beat(); };
  /** Advances the page over the time since the tick before, whatever has really passed since then. */
  const stepTick = () => {
    if (!stepsOnTimer()) return;
    readPace();
    const now = clock();
    const was = lastTickAt;
    lastTickAt = now;
    let failure = null;
    try {
      const next = one ? one(stepsFor((now - was) / 1000), now, was) : tick(stepsFor((now - was) / 1000), now, was);
      if (one) takePace(next);
    } catch (e) { failure = e; }
    if (failure) failed('tick', failure); else returned('tick');
    aimTick(now);
    armTick();
    // a browser may drop the refresh request of a window it stops drawing; the timer is the only clock left then
    askForRefresh(now);
  };

  /* ---------- the clock that draws the page: display refreshes, when they come ---------- */
  /** When the next draw is due, whether a refresh is asked for, when it was asked for, and the last one delivered. */
  let drawDueAt = 0, asking = false, askedAt = -Infinity, lastRefreshAt = -Infinity;
  /** Whether a refresh draws at all: a split page with a `draw`, or a one-call page on refreshes. */
  const draws = () => draw !== null || (one !== null && onRefresh);
  /**
   * Asks for one display refresh: the one the drawing is owed, or one a `refreshed` listener reads. A request the
   * browser has not answered within ASK_AGAIN_MS is one it dropped, as it drops those of a window it stops drawing.
   */
  const askForRefresh = (now) => {
    if (asking && now - askedAt < ASK_AGAIN_MS) return;
    if (!(draws() || refreshed)) return;
    asking = true;
    askedAt = now;
    raf(refreshNow);
  };
  /** Whether a refresh draws: at most `drawFps` a second, a refresh up to a quarter gap early counting as on time. */
  const drawDue = (now) => {
    const gap = drawFps > 0 ? 1000 / drawFps : 0;
    if (gap > 0 && now < drawDueAt - gap / 4) return false;
    // a refresh more than a gap late starts the count again instead of drawing the missed ones back to back
    drawDueAt = now - drawDueAt > gap ? now + gap : drawDueAt + gap;
    return true;
  };
  function refreshNow(now) {
    // two requests made before a covered stretch come back on the same refresh once it is shown: that is one refresh
    if (now <= lastRefreshAt) return;
    lastRefreshAt = now;
    asking = false;
    try { refreshed?.(now); } catch (e) { note(e); }
    readPace();
    if (draws() && drawDue(now)) {
      let failure = null;
      try {
        if (one) {
          const was = lastTickAt;
          lastTickAt = now;
          takePace(one(stepsFor((now - was) / 1000), now, was));
        } else draw(now);
      } catch (e) { failure = e; }
      if (failure) failed(one ? 'tick' : 'draw', failure); else returned(one ? 'tick' : 'draw');
    }
    resumeTick();
    askForRefresh(clock());
    watchRefreshes();
  }
  /**
   * A page with no timer of its own draws only on refreshes: one the browser drops would leave it drawing nothing
   * for good. A timer asks for one again, without stepping, so drawing resumes with the next refresh it gets.
   */
  let watching = false;
  const watchRefreshes = () => {
    if (watching || !draws() || stepsOnTimer()) return;
    watching = true;
    timer(() => { watching = false; askForRefresh(clock()); watchRefreshes(); }, ASK_AGAIN_MS / 2);
  };
  /** Takes a one-call page back onto the timer when it stops asking for refreshes. */
  const resumeTick = () => {
    if (!one || onRefresh || tickArmed || !stepsOnTimer()) return;
    tickDueAt = clock() + beat();
    armTick();
  };

  armTick();
  askForRefresh(clock());
  watchRefreshes();
}
