/**
 * Past reasoning in a Chat Completions request: where the current turn starts, and which reasoning
 * the request carries. A turn ends when an assistant response has no tool calls, or when a call to a
 * turn-ending tool has a receipt that says it ran. `enhanced` drops reasoning from before that
 * boundary and, inside the turn, from steps older than about two windows; the window moves only at
 * multiples of its width, so the projected prefix stays fixed between those crossings. `enhanced`
 * also fits the request to a character budget by truncating the longest tool receipts first; that
 * changes only this projection — the session record keeps every receipt whole.
 */
import {
  NOT_EXECUTED_BARRIER, NOT_EXECUTED_INCOMPLETE, NOT_EXECUTED_INTERRUPTED,
  NOT_EXECUTED_LOOP_STOPPED, NOT_EXECUTED_STREAM_ABORTED, NOT_EXECUTED_THREAD_ENDED,
  SHUTDOWN_INTERRUPTED,
} from 'cortico/core/markers.ts';
import type { NativeChatMessage } from 'cortico/providers/transport/native-types.ts';
import { SYNTHETIC_REASONING_TEXT } from 'cortico/providers/transport/responses-input.ts';

export const PAST_REASONING_MODES = ['off', 'keep', 'enhanced'] as const;
export type PastReasoning = (typeof PAST_REASONING_MODES)[number];

/** Tool names that end a turn, when the call's receipt says it ran. */
export const DEFAULT_TURN_END_TOOLS: readonly string[] = ['end_turn'];

/**
 * Steps of reasoning `enhanced` keeps within a turn, by default. Approximate: one assistant
 * response with tool calls is one step, and tool results between responses are not counted.
 */
export const DEFAULT_TURN_WINDOW = 8;

/**
 * The `enhanced` width for a model window: a wider window keeps more steps, a smaller one fewer, so
 * the kept reasoning stays a bounded part of the request. An endpoint's explicit `turnWindow`
 * overrides this default; an unknown or unusable window falls back to `DEFAULT_TURN_WINDOW`.
 */
export function adaptiveTurnWindow(windowTokens: number | undefined): number {
  if (windowTokens === undefined || !Number.isFinite(windowTokens) || windowTokens <= 0) return DEFAULT_TURN_WINDOW;
  if (windowTokens >= 192_000) return 8;
  if (windowTokens >= 96_000) return 6;
  if (windowTokens >= 48_000) return 4;
  return 2;
}

const NOT_EXECUTED: readonly string[] = [
  NOT_EXECUTED_BARRIER, NOT_EXECUTED_INCOMPLETE, NOT_EXECUTED_THREAD_ENDED,
  NOT_EXECUTED_STREAM_ABORTED, NOT_EXECUTED_INTERRUPTED, NOT_EXECUTED_LOOP_STOPPED,
];

/** Whether a tool receipt says the call did not run, so the turn continues after it. */
export function isNotExecuted(content: string): boolean {
  return content === SHUTDOWN_INTERRUPTED || NOT_EXECUTED.some((marker) => content.startsWith(marker));
}

/** Index of the first message of the current turn; 0 when the history carries no turn end. */
export function turnStart(
  messages: readonly NativeChatMessage[],
  turnEndTools: readonly string[] = DEFAULT_TURN_END_TOOLS,
): number {
  let at = 0;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.role !== 'assistant') continue;
    const calls = message.tool_calls ?? [];
    if (!calls.length) {
      // a settled answer: only a later user message proves the next batch started
      if (messages.some((later, index) => index > i && later.role === 'user')) at = i + 1;
      continue;
    }
    const end = calls.find((call) => turnEndTools.includes(call.function.name));
    if (!end) continue;
    const receipt = messages.findIndex((later, index) => index > i && later.role === 'tool' && later.tool_call_id === end.id);
    if (receipt > i && !isNotExecuted(messages[receipt]!.content)) at = receipt + 1;
  }
  return at;
}

export interface ProjectReasoningOptions {
  mode: PastReasoning;
  /** Defaults to `DEFAULT_TURN_END_TOOLS`. */
  turnEndTools?: readonly string[];
  /** Steps of the current turn `enhanced` keeps; approximate, and defaults to `DEFAULT_TURN_WINDOW`. */
  turnWindow?: number;
  /** Fill a tool-call assistant after the newest user message that has no reasoning. */
  synthetic?: boolean;
  /**
   * Total projected characters `enhanced` fits the request to by truncating tool receipts, longest
   * first. Absent leaves receipts whole; `keep` and `off` never truncate. Only the request changes.
   */
  receiptBudget?: number;
}

/** Receipt character budget when the model's window is unknown: about 42k tokens at ×3 chars/token ×0.75. */
export const UNKNOWN_RECEIPT_BUDGET = 96_000;

/** Receipt character budget for a known window: tokens ×3 (chars per token) ×0.75, floored. */
export function receiptBudgetFor(windowTokens: number | undefined): number {
  return windowTokens !== undefined && Number.isFinite(windowTokens) && windowTokens > 0
    ? Math.floor(windowTokens * 3 * 0.75)
    : UNKNOWN_RECEIPT_BUDGET;
}

/**
 * The history one request sends. `off` clears every non-head reasoning, `keep` sends the history as
 * it is, and `enhanced` clears reasoning before the current turn and outside the turn's window.
 * `synthetic` then pads a tool-call assistant after the newest user message that has none.
 */
export function projectReasoning(
  messages: readonly NativeChatMessage[],
  opts: ProjectReasoningOptions,
): NativeChatMessage[] {
  const projected = withoutOldReasoning(messages, opts);
  const newestUser = lastUser(projected);
  const padded = !opts.synthetic ? projected : projected.map((message, index) => index > newestUser && message.role === 'assistant'
    && message.tool_calls?.length && !message.reasoning_content
    ? { ...message, reasoning_content: SYNTHETIC_REASONING_TEXT }
    : message);
  return opts.mode === 'enhanced' && opts.receiptBudget !== undefined && Number.isFinite(opts.receiptBudget) && opts.receiptBudget > 0
    ? fitReceipts(padded, Math.floor(opts.receiptBudget))
    : padded;
}

/** Characters a request carries: text, reasoning, and tool-call names and arguments. */
function charTotal(messages: readonly NativeChatMessage[]): number {
  let total = 0;
  for (const message of messages) {
    total += message.content.length + (message.reasoning_content?.length ?? 0);
    for (const call of message.tool_calls ?? []) total += call.function.name.length + call.function.arguments.length;
  }
  return total;
}

/**
 * Truncates tool receipts, longest first (ties by appearance), until the projected total fits the
 * budget. Receipts stop at the per-receipt target even if the total is still over: the upstream
 * overflow path owns the rest. Deterministic for identical input.
 */
function fitReceipts(messages: readonly NativeChatMessage[], budget: number): NativeChatMessage[] {
  let over = charTotal(messages) - budget;
  if (over <= 0) return [...messages];
  const target = Math.max(1500, Math.min(8000, Math.floor(budget / 4)));
  const order = messages
    .map((message, index) => ({ index, length: message.role === 'tool' ? message.content.length : 0 }))
    .filter(({ length }) => length > target)
    .sort((a, b) => b.length - a.length || a.index - b.index);
  const out = [...messages];
  for (const { index } of order) {
    if (over <= 0) break;
    const message = out[index]!;
    const cut = truncateReceipt(message.content, target);
    over -= message.content.length - cut.length;
    out[index] = { ...message, content: cut };
  }
  return out;
}

/** Head 3/4 and tail 1/4 of `target` chars, with what was omitted and how to re-read it between. */
function truncateReceipt(text: string, target: number): string {
  const head = Math.floor(target * 3 / 4);
  const tail = target - head;
  const omitted = text.length - target;
  return `${text.slice(0, head)}…[truncated ${omitted} of ${text.length} chars for this request; call again with a narrower query or page for the rest]${text.slice(text.length - tail)}`;
}

function withoutOldReasoning(
  messages: readonly NativeChatMessage[],
  opts: ProjectReasoningOptions,
): NativeChatMessage[] {
  if (opts.mode === 'keep') return [...messages];
  if (opts.mode === 'off') return messages.map(dropReasoning);
  const at = turnStart(messages, opts.turnEndTools ?? DEFAULT_TURN_END_TOOLS);
  const width = windowWidth(opts.turnWindow);
  const steps = messages.reduce((count, message, index) => index >= at && isStep(message) ? count + 1 : count, 0);
  const keepFrom = (Math.floor(steps / width) - 1) * width;
  let step = 0;
  return messages.map((message, index) => {
    if (index >= at && isStep(message)) step++;
    return index < at || step < keepFrom ? dropReasoning(message) : message;
  });
}

const isStep = (message: NativeChatMessage): boolean => message.role === 'assistant' && !!message.tool_calls?.length;

/** Clear reasoning a request no longer replays; the head message is the style anchor and keeps it. */
const dropReasoning = (message: NativeChatMessage): NativeChatMessage =>
  message.role === 'assistant' && message.reasoning_content && !message.head ? { ...message, reasoning_content: '' } : message;

function lastUser(messages: readonly NativeChatMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index--) if (messages[index]!.role === 'user') return index;
  return -1;
}

function windowWidth(value: number | undefined): number {
  return value === undefined || !Number.isFinite(value) || value < 1 ? DEFAULT_TURN_WINDOW : Math.floor(value);
}
