import { describe, expect, it } from 'vitest';
import type { NativeChatMessage } from 'cortico/providers/transport/native-types.ts';
import { NOT_EXECUTED_BARRIER } from 'cortico/core/markers.ts';
import { SYNTHETIC_REASONING_TEXT } from 'cortico/providers/transport/responses-input.ts';
import {
  DEFAULT_TURN_WINDOW, UNKNOWN_RECEIPT_BUDGET, adaptiveTurnWindow, isNotExecuted, projectReasoning, receiptBudgetFor, turnStart,
} from '../src/reasoning.ts';

type Calls = NonNullable<NativeChatMessage['tool_calls']>;

const user = (text: string): NativeChatMessage => ({ role: 'user', content: text });
const say = (reasoning: string, extra: Partial<NativeChatMessage> = {}): NativeChatMessage =>
  ({ role: 'assistant', content: '回答', ...(reasoning ? { reasoning_content: reasoning } : {}), ...extra });
const call = (id: string, name = 'look'): Calls => [{ id, type: 'function', function: { name, arguments: '{}' } }];
const act = (id: string, reasoning: string, name = 'look'): NativeChatMessage => say(reasoning, { tool_calls: call(id, name) });
const result = (id: string, content = '[ok]'): NativeChatMessage => ({ role: 'tool', content, tool_call_id: id });
const step = (n: number): NativeChatMessage[] => [act(`c${n}`, `想 ${n}`), result(`c${n}`)];
const steps = (from: number, to: number): NativeChatMessage[] =>
  Array.from({ length: to - from + 1 }, (_, k) => step(from + k)).flat();

const reasonings = (messages: readonly NativeChatMessage[]): string[] =>
  messages.filter((message) => message.role === 'assistant').map((message) => message.reasoning_content ?? '');

describe('turnStart', () => {
  it('starts after the receipt of a turn-ending tool call', () => {
    const history = [
      user('第一轮'), ...steps(1, 2),
      act('end1', '收尾', 'end_turn'), result('end1', '[turn ended]'),
      user('第二轮'), ...step(3),
    ];
    expect(turnStart(history)).toBe(7);
    expect(history[turnStart(history)]).toEqual(user('第二轮'));
    expect(reasonings(projectReasoning(history, { mode: 'enhanced' }))).toEqual(['', '', '', '想 3']);
  });

  it('ends a turn at an assistant response without tool calls when a user message follows', () => {
    const history = [user('第一轮'), ...step(1), say('答完'), user('第二轮'), ...step(2)];
    expect(turnStart(history)).toBe(4);
    const projected = projectReasoning(history, { mode: 'enhanced' });
    expect(reasonings(projected)).toEqual(['', '', '想 2']);
  });

  it('keeps the boundary where it was when a batch delivers events mid-turn', () => {
    const history = [
      user('第一轮'), ...steps(1, 3),
      user('[system] 3 new events, 12:00.'),
      act('evf', '', 'external_event_frame'), result('evf', '[3 new events]'),
      ...step(4),
    ];
    expect(turnStart(history)).toBe(0);
    expect(reasonings(projectReasoning(history, { mode: 'enhanced' }))).toEqual(['想 1', '想 2', '想 3', '', '想 4']);
  });

  it('does not end a turn at a receipt that says the call did not run', () => {
    const history = [
      user('第一轮'), ...step(1),
      act('end1', '收尾', 'end_turn'), result('end1', NOT_EXECUTED_BARRIER),
      ...step(2),
      act('end2', '收尾', 'end_turn'), result('end2', '[turn ended]'),
      user('第二轮'), ...step(3),
    ];
    expect(isNotExecuted(NOT_EXECUTED_BARRIER)).toBe(true);
    expect(isNotExecuted('[turn ended]')).toBe(false);
    expect(turnStart(history)).toBe(9);
    expect(history[turnStart(history)]).toEqual(user('第二轮'));
  });

  it('stays at the first message when the history carries no marker', () => {
    const history = [user('只有一段'), ...steps(1, 2)];
    expect(turnStart(history)).toBe(0);
    expect(projectReasoning(history, { mode: 'enhanced' })).toEqual(projectReasoning(history, { mode: 'keep' }));
  });
});

describe('projectReasoning', () => {
  it('keeps the reasoning of the head message before the turn start', () => {
    const history = [
      say('风格锚', { head: true, tool_calls: call('h1') }), result('h1'),
      user('第一轮'), ...step(1),
      act('end1', '收尾', 'end_turn'), result('end1', '[turn ended]'),
      user('第二轮'), ...step(2),
    ];
    const projected = projectReasoning(history, { mode: 'enhanced' });
    expect(projected.find((message) => message.head)?.reasoning_content).toBe('风格锚');
    expect(projected[3]?.reasoning_content).toBe('');
    expect(reasonings(projected).at(-1)).toBe('想 2');
  });

  it('leaves the history as it is in keep mode and clears every non-head reasoning in off mode', () => {
    const history = [user('问'), ...step(1), say('放松'), ...step(2)];
    expect(projectReasoning(history, { mode: 'keep' })).toEqual(history);
    expect(reasonings(projectReasoning(history, { mode: 'off' }))).toEqual(['', '', '']);
  });

  it('fills a tool call after the newest user message that has no reasoning, in every mode', () => {
    const history = [user('问'), act('c1', ''), result('c1'), user('再问'), act('c2', ''), result('c2')];
    for (const mode of ['off', 'enhanced'] as const) {
      const projected = projectReasoning(history, { mode, synthetic: true });
      expect(projected[1]?.reasoning_content, mode).toBeUndefined();
      expect(projected[4]?.reasoning_content, mode).toBe(SYNTHETIC_REASONING_TEXT);
    }
  });
});

describe('the turn window of enhanced', () => {
  const turn = (count: number): NativeChatMessage[] => [user('一个回合'), ...steps(1, count)];
  const projected = (count: number, turnWindow?: number): NativeChatMessage[] =>
    projectReasoning(turn(count), { mode: 'enhanced', ...(turnWindow === undefined ? {} : { turnWindow }) });

  it('keeps the steps of the last two windows and drops the earlier ones', () => {
    const kept = reasonings(projected(20));
    expect(kept.slice(0, DEFAULT_TURN_WINDOW - 1)).toEqual(Array(DEFAULT_TURN_WINDOW - 1).fill(''));
    expect(kept.slice(DEFAULT_TURN_WINDOW - 1)).toEqual(
      Array.from({ length: 20 - DEFAULT_TURN_WINDOW + 1 }, (_, k) => `想 ${k + DEFAULT_TURN_WINDOW}`),
    );
    expect(kept.filter(Boolean).length).toBeGreaterThan(DEFAULT_TURN_WINDOW);
    expect(kept.filter(Boolean).length).toBeLessThanOrEqual(2 * DEFAULT_TURN_WINDOW);
  });

  it('takes the window width from the endpoint', () => {
    expect(reasonings(projected(20, 4))).toEqual([
      ...Array(15).fill(''), ...Array.from({ length: 5 }, (_, k) => `想 ${16 + k}`),
    ]);
  });

  it('moves the boundary only when the step count crosses a multiple of the width', () => {
    expect(reasonings(projected(15)).every(Boolean)).toBe(true);
    expect(reasonings(projected(16))[0]).toBe('');
    expect(reasonings(projected(16))[DEFAULT_TURN_WINDOW - 1]).toBe(`想 ${DEFAULT_TURN_WINDOW}`);
    expect(reasonings(projected(17)).slice(0, 16)).toEqual(reasonings(projected(16)));
  });

  it('projects the same prefix between crossings', () => {
    const wire = (count: number): string => JSON.stringify(projected(count));
    const prefix = (count: number): string => wire(count).slice(0, -1);
    for (let count = 9; count < 15; count++) expect(wire(count + 1).startsWith(prefix(count)), String(count)).toBe(true);
    for (let count = 16; count < 23; count++) expect(wire(count + 1).startsWith(prefix(count)), String(count)).toBe(true);
    expect(wire(16).startsWith(prefix(15))).toBe(false);
    expect(wire(24).startsWith(prefix(23))).toBe(false);
  });
});

describe('adaptiveTurnWindow', () => {
  it('takes each tier at its lower boundary and the tier below just under it', () => {
    expect(adaptiveTurnWindow(192_000)).toBe(8);
    expect(adaptiveTurnWindow(191_999)).toBe(6);
    expect(adaptiveTurnWindow(96_000)).toBe(6);
    expect(adaptiveTurnWindow(95_999)).toBe(4);
    expect(adaptiveTurnWindow(48_000)).toBe(4);
    expect(adaptiveTurnWindow(47_999)).toBe(2);
    expect(adaptiveTurnWindow(8_000)).toBe(2);
    expect(adaptiveTurnWindow(1)).toBe(2);
  });

  it('falls back to the default width for an unknown or unusable window', () => {
    expect(adaptiveTurnWindow(undefined)).toBe(DEFAULT_TURN_WINDOW);
    expect(adaptiveTurnWindow(0)).toBe(DEFAULT_TURN_WINDOW);
    expect(adaptiveTurnWindow(-1)).toBe(DEFAULT_TURN_WINDOW);
    expect(adaptiveTurnWindow(Number.NaN)).toBe(DEFAULT_TURN_WINDOW);
    expect(adaptiveTurnWindow(Number.POSITIVE_INFINITY)).toBe(DEFAULT_TURN_WINDOW);
  });
});

describe('the enhanced receipt budget', () => {
  const contents = (messages: readonly NativeChatMessage[]): string[] =>
    messages.filter((m) => m.role === 'tool').map((m) => m.content);
  const totalOf = (messages: readonly NativeChatMessage[]): number =>
    messages.reduce((n, m) => n + m.content.length, 0);
  // budget 8000 → per-receipt target 2000 (head 1500, tail 500)
  const history: NativeChatMessage[] = [
    user('问'), act('c1', '想 1'), result('c1', 'a'.repeat(20_000)),
    act('c2', '想 2'), result('c2', 'b'.repeat(12_000)),
    act('c3', '想 3'), result('c3', '[ok]'),
  ];

  it('truncates the largest receipt first until the total fits, marker naming the omitted count', () => {
    const projected = projectReasoning(history, { mode: 'enhanced', receiptBudget: 8000 });
    const [first, second, third] = contents(projected);
    expect(first!.startsWith('a'.repeat(1500))).toBe(true);
    expect(first!.endsWith('a'.repeat(500))).toBe(true);
    expect(first).toContain('truncated 18000 of 20000 chars');
    expect(first).toContain('call again with a narrower query or page for the rest');
    expect(second).toContain('truncated 10000 of 12000 chars');
    expect(third).toBe('[ok]');
    expect(totalOf(projected)).toBeLessThanOrEqual(8000);
    // the session history is untouched: projection only
    expect(contents(history)[0]).toHaveLength(20_000);
  });

  it('leaves every byte when the total fits the budget', () => {
    const fitted = projectReasoning(history, { mode: 'enhanced', receiptBudget: 1_000_000 });
    expect(fitted).toEqual(projectReasoning(history, { mode: 'enhanced' }));
    expect(JSON.stringify(fitted)).toBe(JSON.stringify(projectReasoning(history, { mode: 'enhanced' })));
  });

  it('never truncates in keep or off mode, over budget or not', () => {
    expect(projectReasoning(history, { mode: 'keep', receiptBudget: 100 })).toEqual(history);
    expect(contents(projectReasoning(history, { mode: 'off', receiptBudget: 100 }))).toEqual(contents(history));
  });

  it('cuts equal-length receipts in appearance order', () => {
    // budget 16000 → target 4000; cutting the first receipt alone fits, so the second stays whole
    const tied: NativeChatMessage[] = [
      user('问'), act('c1', ''), result('c1', 'a'.repeat(10_000)),
      act('c2', ''), result('c2', 'b'.repeat(10_000)),
    ];
    const [first, second] = contents(projectReasoning(tied, { mode: 'enhanced', receiptBudget: 16_000 }));
    expect(first).toContain('truncated 6000 of 10000 chars');
    expect(second).toBe('b'.repeat(10_000));
  });

  it('is deterministic for the same input', () => {
    const once = projectReasoning(history, { mode: 'enhanced', receiptBudget: 8000 });
    const twice = projectReasoning(history, { mode: 'enhanced', receiptBudget: 8000 });
    expect(JSON.stringify(twice)).toBe(JSON.stringify(once));
  });

  it('derives the budget from the window at ×3 ×0.75, with a stated fallback', () => {
    expect(receiptBudgetFor(100_000)).toBe(225_000);
    expect(receiptBudgetFor(128_000)).toBe(288_000);
    expect(receiptBudgetFor(undefined)).toBe(UNKNOWN_RECEIPT_BUDGET);
    expect(receiptBudgetFor(0)).toBe(UNKNOWN_RECEIPT_BUDGET);
  });
});
