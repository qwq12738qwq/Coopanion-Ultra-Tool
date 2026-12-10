// The dressing page's preview (web/dress.js `pace` and `draw`): the draw rate it asks the frame loop for by what
// the body does, and the body advanced in the steps one draw covers.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RESTING_FPS, stepsFor } from '../packages/cortico-world-desktop-pet/web/frame-loop.js';

const dress = readFileSync(new URL('../packages/cortico-world-desktop-pet/web/dress.js', import.meta.url), 'utf8');
const section = dress.slice(dress.indexOf('/* ---------- frames ---------- */'));

/** The page's frame code around a body, with the pet window's frame rate settings; `pace()` and `draw(now)` are the loop's. */
function preview(rates) {
  const body = { layout: { moving: false, cursor: '' }, drawn: [], tick(dt, draw) { this.drawn.push(draw); }, set() {} };
  const clock = { t: 0 };
  const page = new Function('body', 'preview', 'rates', 'RESTING_FPS', 'stepsFor', 'performance', `
    let smoothUntil = -Infinity, loop = null, fitS = .42;
    const room = () => 400, bounds = () => ({ W: 400, H: 400, floorY: 400, S: .42 }), shrinkToBox = (S) => S;
    const runFrames = (hooks) => { loop = hooks; };
    ${section}
    return { pace: () => loop.pace(), draw: (now) => loop.draw(now), smoothUntil: (ms) => { smoothUntil = ms; } };
  `)(body, { style: {} }, rates, RESTING_FPS, stepsFor, { now: () => clock.t });
  return { ...page, body, clock };
}

describe('dressing page preview frames', () => {
  it('draws a body at rest at the resting rate, whatever the frame rate setting', () => {
    for (const frameRate of [0, 60, 144]) {
      expect(preview({ frameRate, lockFrameRate: false }).pace()).toEqual({ draw: RESTING_FPS });
    }
  });

  it('draws a moving body at the frame rate setting', () => {
    const page = preview({ frameRate: 144, lockFrameRate: false });
    page.body.layout.moving = true;
    expect(page.pace()).toEqual({ draw: 144 });
  });

  it('draws at the frame rate setting while a switch of figure or look is under way, and at rest with the rate locked', () => {
    const switching = preview({ frameRate: 60, lockFrameRate: false });
    switching.smoothUntil(280);
    switching.clock.t = 100;
    expect(switching.pace()).toEqual({ draw: 60 });
    switching.clock.t = 300;
    expect(switching.pace()).toEqual({ draw: RESTING_FPS });
    expect(preview({ frameRate: 60, lockFrameRate: true }).pace()).toEqual({ draw: 60 });
  });

  it('advances the body in the steps a draw covers, and draws it once', () => {
    const page = preview({ frameRate: 60, lockFrameRate: false });
    page.draw(0);
    expect(page.body.drawn).toEqual([true]);
    page.clock.t = 150;
    page.draw(150);
    expect(page.body.drawn.slice(1)).toEqual([false, false, true]);
  });
});
