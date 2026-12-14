/**
 * 一个 MCP 服务一个实例：起传输、握手、缓存工具表、调用工具、关闭。
 *
 * 状态只有四种（`PluginState`）。`start()` 失败进 error 并带原因；子进程在 ready 之后退出时立刻进
 * error 并从工具表消失，然后按 1s/2s/4s 退避重启三次，仍失败就停在 error。`call()` 从不抛错，
 * 超时、中断、服务已停都转成失败回执。
 *
 * 失败记成 `McpFailure`：停在哪一步、进程还在不在、stderr 最后写了什么。`error` 是它的一句话版本，
 * 给面板和 `mcp_list` 的表格用；`describeFailure` 是给 `mcp_register` 回执的多行版本，只发给模型。
 */
import type { Logger, ToolOutcome } from 'cortico/core/types.ts';
import { outcomeOf } from './adapter.ts';
import { McpAbortedError, McpConnection, McpExitedError, McpRpcError, McpTimeoutError, REQUEST_TIMEOUT_MS } from './protocol.ts';
import { secretKey } from './store.ts';
import type { McpCallResult, McpFailure, McpFailureStep, McpNotify, McpServiceRecord, McpToolInfo, PluginState } from './types.ts';

/** Delays before each restart after a crash; three of them, then the service stays in error. */
export const RESTART_DELAYS_MS = [1000, 2000, 4000] as const;

/** How long a restarted service has to stay up before its restart budget is full again. */
const STABLE_MS = 10_000;

/** Lines of the kept stderr a receipt carries, around the line that names the error. */
export const RECEIPT_STDERR_LINES = 10;

/** What a service needs besides its record: its log area and the store its secrets are read from. */
export interface McpServiceOptions {
  log: Logger;
  /** The value of a declared secret, or empty when it is not set. */
  secret?: (name: string) => string;
  /** Deadline of each request; `REQUEST_TIMEOUT_MS` when absent. */
  timeoutMs?: number;
  /** Deadline of the handshake and the tool listing; the request deadline when absent. */
  startTimeoutMs?: number;
  /** Base delay before the first restart; `RESTART_DELAYS_MS` when absent. */
  restartDelays?: readonly number[];
  /** Called after the state or the tool list changed, for a registry that caches both. */
  onChange?: () => void;
  /** Called with this service's id for each `pet/notify` notification its process writes. */
  onNotify?: (serviceId: string, notify: McpNotify) => void;
}

export class McpService {
  private stateValue: PluginState;
  private errorValue: string | null = null;
  private failureValue: McpFailure | null = null;
  private toolsValue: McpToolInfo[] = [];
  private connection: McpConnection | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  /** Set while a restarted service is within `STABLE_MS` of its handshake. */
  private stableTimer: NodeJS.Timeout | null = null;
  private restarts = 0;
  private stopped = false;
  private starting: Promise<void> | null = null;

  constructor(readonly record: McpServiceRecord, private readonly opts: McpServiceOptions) {
    this.stateValue = 'stopped';
  }

  get id(): string {
    return this.record.id;
  }

  get state(): PluginState {
    return this.stateValue;
  }

  get error(): string | null {
    return this.errorValue;
  }

  /** The last failure with its step and stderr tail; null while the service is not in error. */
  get failure(): McpFailure | null {
    return this.failureValue;
  }

  /** The cached tool list; never awaits, connects or throws. */
  tools(): McpToolInfo[] {
    return this.stateValue === 'ready' ? this.toolsValue : [];
  }

  /** Starts the transport and lists tools; swallows every failure into `error`. */
  async start(): Promise<void> {
    if (this.stopped || !this.record.enabled) return;
    if (this.starting) return this.starting;
    this.starting = this.connect().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  /** One connection attempt; the child is kept only when the handshake and the listing both worked. */
  private async connect(): Promise<void> {
    const { record } = this;
    if (record.transport.kind === 'http') {
      this.fail({ step: 'spawn', summary: 'This service uses HTTP transport, which is not supported yet; only stdio services can be connected.', stderr: '' });
      return;
    }
    this.stateValue = 'starting';
    this.errorValue = null;
    this.failureValue = null;
    const transport = record.transport;
    const env: Record<string, string> = { ...transport.env };
    for (const name of record.secrets ?? []) {
      const value = this.opts.secret?.(secretKey(record.id, name));
      if (value) env[name] = value;
    }
    const connection = new McpConnection({
      command: transport.command,
      args: transport.args,
      ...(transport.cwd ? { cwd: transport.cwd } : {}),
      env,
      log: this.opts.log,
      timeoutMs: this.opts.timeoutMs ?? REQUEST_TIMEOUT_MS,
      onNotify: (notify) => this.opts.onNotify?.(this.record.id, notify),
    });
    connection.onExit((reason) => this.crashed(connection, reason));
    this.connection = connection;
    // the handshake is the step in progress until it answers; the tool listing is the last one
    let step: McpFailureStep = 'initialize';
    // the start deadline covers the handshake and the listing; a call keeps the request deadline
    const startDeadline = this.opts.startTimeoutMs === undefined ? undefined : { timeoutMs: this.opts.startTimeoutMs };
    try {
      await connection.start(startDeadline);
      step = 'tools_list';
      const listed = await connection.listTools(startDeadline);
      if (this.stopped || this.connection !== connection) {
        await connection.close();
        return;
      }
      this.toolsValue = listed.filter((tool): tool is McpToolInfo => isToolInfo(tool));
      this.stateValue = 'ready';
      this.errorValue = null;
      this.failureValue = null;
      // The budget fills again only once the service has stayed up; one that dies at once keeps counting.
      this.stableTimer = setTimeout(() => {
        this.stableTimer = null;
        this.restarts = 0;
      }, STABLE_MS);
      this.stableTimer.unref?.();
      this.opts.onChange?.();
    } catch (err) {
      this.connection = null;
      // read before closing: whether the child was still alive when the request failed is the diagnosis
      const alive = connection.running;
      const exited = connection.exitReason;
      await connection.settled();
      await connection.close().catch(() => {});
      if (this.stopped) return;
      const resuming = this.restarts > 0;
      this.fail(failureOf(err, { step, alive, exited }, connection));
      // A restart that fails takes the next backoff; a first start that fails stays in error.
      if (resuming) this.scheduleRestart();
    }
  }

  /**
   * Calls one tool and turns the result into a `ToolOutcome`; a deadline, an interruption, a crash or
   * a JSON-RPC error all reach the model as a failed receipt.
   */
  async call(tool: string, args: unknown, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<ToolOutcome> {
    const connection = this.connection;
    if (this.stateValue !== 'ready' || !connection) {
      const why = this.failureValue ? `: ${summarizeFailure(this.failureValue)}` : '.';
      return { text: `The MCP service "${this.record.id}" is not running${why}`, failed: true };
    }
    try {
      const result = await connection.callTool(tool, args, opts) as McpCallResult;
      return outcomeOf(result);
    } catch (err) {
      return { text: `The MCP tool "${tool}" on "${this.record.id}" failed: ${describeError(err)}`, failed: true };
    }
  }

  /** Closes the transport and any pending restart; the service ends in `stopped`. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.clearTimers();
    const connection = this.connection;
    this.connection = null;
    this.toolsValue = [];
    this.stateValue = 'stopped';
    this.errorValue = null;
    this.failureValue = null;
    if (connection) await connection.close().catch(() => {});
    this.opts.onChange?.();
  }

  private fail(failure: McpFailure): void {
    this.stateValue = 'error';
    this.failureValue = failure;
    this.errorValue = summarizeFailure(failure);
    this.toolsValue = [];
    this.opts.log.warn(`MCP service "${this.record.id}" is unavailable: ${this.errorValue}`);
    this.opts.onChange?.();
  }

  /** The child exited while it was not asked to: drop the tools, then try again on a backoff. */
  private crashed(connection: McpConnection, reason: string): void {
    if (this.stopped || this.connection !== connection) return;
    this.clearTimers();
    this.connection = null;
    this.toolsValue = [];
    this.stateValue = 'error';
    const failure: McpFailure = {
      step: 'crash',
      summary: `the server crashed while it was running: ${connection.exitReason ?? reason}`,
      hint: 'It worked for a while and then stopped; the stderr lines below are what it printed before it went.',
      stderr: connection.stderrTail,
      ...(connection.stdoutTail ? { stdout: connection.stdoutTail } : {}),
    };
    this.failureValue = failure;
    this.errorValue = summarizeFailure(failure);
    // stderr/stdout lines the child wrote just before dying may still be in flight
    void connection.settled().then(() => {
      if (this.failureValue !== failure) return;
      const stderr = connection.stderrTail;
      const stdout = connection.stdoutTail || undefined;
      if (stderr === failure.stderr && stdout === failure.stdout) return;
      this.failureValue = { ...failure, stderr, ...(stdout ? { stdout } : {}) };
      this.errorValue = summarizeFailure(this.failureValue);
    });
    this.opts.onChange?.();
    this.scheduleRestart();
  }

  /** Waits the next backoff, then connects again; the fourth failure leaves the service in error. */
  private scheduleRestart(): void {
    const delays = this.opts.restartDelays ?? RESTART_DELAYS_MS;
    const delay = delays[this.restarts];
    if (delay === undefined) {
      this.opts.log.warn(`MCP service "${this.record.id}" stays down after ${this.restarts} restarts`);
      return;
    }
    this.restarts += 1;
    this.opts.log.warn(`MCP service "${this.record.id}" is down; restarting in ${delay} ms`);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.stopped) return;
      void this.connect();
    }, delay);
  }

  private clearTimers(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
  }
}

function isToolInfo(value: unknown): value is McpToolInfo {
  if (typeof value !== 'object' || value === null) return false;
  const tool = value as Record<string, unknown>;
  return typeof tool.name === 'string' && tool.name !== '';
}

/** A message for the log and for a call receipt; the timeout and the abort get their own wording. */
function describeError(err: unknown): string {
  if (err instanceof McpTimeoutError) return `no answer to \`${err.method}\` within ${err.ms} ms`;
  if (err instanceof McpAbortedError) return 'interrupted before the server answered';
  if (err instanceof McpExitedError) return err.message;
  if (err instanceof McpRpcError) return `the server answered with an error: ${err.message}`;
  if (err instanceof Error) return err.message;
  return String(err);
}

/** How a step reads inside a sentence: `during initialize`, `while listing tools`. */
function stepWords(step: McpFailureStep): string {
  if (step === 'initialize') return 'during initialize';
  if (step === 'tools_list') return 'while listing tools';
  if (step === 'spawn') return 'before it started';
  return 'while it was running';
}

/**
 * What the child's own stderr says went wrong, for the failures whose cause is recognizable from
 * one line. Any other stderr is left to the stderr block, with no guess about what it means.
 */
function diagnose(stderr: string): string | null {
  const lines = stderr.split('\n');
  const moduleMissing = lines.find((line) => /ERR_MODULE_NOT_FOUND|Cannot find (module|package)/.test(line));
  if (moduleMissing) return `a module it imports is missing: ${moduleMissing.trim()}`;
  const syntax = lines.find((line) => /SyntaxError/.test(line));
  if (syntax) return `its code has a syntax error: ${syntax.trim()}`;
  return null;
}

/** Lines that name an error, oldest first; a stack trace's frames do not. */
const FAILURE_LINE = /Error|error:|ERR_[A-Z_]+|Cannot find/;

/**
 * The stderr window a receipt carries: the frames that follow the line naming the error are the
 * least useful part of a stack, so the window ends `RECEIPT_STDERR_LINES / 3` lines after the
 * first line that names the error, and otherwise takes the tail.
 */
function stderrWindow(stderr: string): string[] {
  const lines = stderr.split('\n');
  const at = lines.findIndex((line) => FAILURE_LINE.test(line) && !/^\s+at /.test(line));
  if (at < 0) return lines.slice(-RECEIPT_STDERR_LINES);
  const after = Math.max(1, Math.floor(RECEIPT_STDERR_LINES / 3));
  return lines.slice(Math.max(0, at - (RECEIPT_STDERR_LINES - after - 1)), at + after + 1);
}

/** What the failing request knew when it failed: the step, and whether the child was still alive. */
interface FailureContext {
  step: McpFailureStep;
  alive: boolean;
  exited: string | null;
}

/** The failure one connection attempt ended in: where it stopped, what the child said, what to do next. */
function failureOf(err: unknown, ctx: FailureContext, connection: McpConnection): McpFailure {
  const { step, alive, exited } = ctx;
  const stderr = connection.stderrTail;
  const stdout = connection.stdoutTail || undefined;
  const extra = stdout ? { stdout } : {};
  // stderr names the cause first; a server that printed its error to stdout is read second.
  const diagnoseAny = (): string | null => diagnose(stderr) ?? (stdout ? diagnose(stdout) : null);
  if (connection.neverRan) {
    return {
      step: 'spawn',
      summary: exited ?? message(err),
      hint: 'Check that the command exists and is spelled the way a shell would take it.',
      stderr,
      ...extra,
    };
  }
  if (err instanceof McpTimeoutError) {
    const waited = `no answer to \`${err.method}\` within ${err.ms} ms`;
    if (!alive) {
      const diagnosis = diagnoseAny();
      return {
        step,
        summary: `${waited}: the process had already exited (${exited ?? 'unknown'}).`,
        ...(diagnosis ? { diagnosis } : {}),
        stderr,
        ...extra,
      };
    }
    return {
      step,
      summary: `${waited}: the process is still running but wrote nothing back.`,
      hint: 'Does every request get a response written to stdout? A server reads one JSON object per line from stdin and answers each request id on stdout.',
      stderr,
      ...extra,
    };
  }
  if (err instanceof McpAbortedError) {
    return { step, summary: 'the start was interrupted before the server answered', stderr, ...extra };
  }
  if (err instanceof McpExitedError) {
    // the child died under the request: its exit and whatever it last wrote are the whole story
    const diagnosis = diagnoseAny();
    const gone = exited?.startsWith('killed by') ? `it was ${exited}` : `it ${exited ?? err.reason}`;
    return {
      step,
      summary: `the process is gone: ${gone} ${stepWords(step)}.`,
      ...(diagnosis ? { diagnosis } : {}),
      hint: 'Check the stderr lines below: they are what the command printed before it stopped.',
      stderr,
      ...extra,
    };
  }
  if (err instanceof McpRpcError) {
    return {
      step,
      summary: `${stepWords(step)}, the server answered with a JSON-RPC error: ${err.message}`,
      stderr,
      ...extra,
    };
  }
  return { step, summary: `${stepWords(step)}, the connection failed: ${message(err)}`, stderr, ...extra };
}

/**
 * A failure as the multi-line body of a receipt: the step that failed, whether the process is
 * still alive, the cause when stderr names one, what to check next, and the last stderr lines.
 * Bounded: `RECEIPT_STDERR_LINES` lines, each already cut in the connection's ring.
 */
export function describeFailure(failure: McpFailure): string {
  const lines = [failure.summary];
  if (failure.diagnosis) lines.push(failure.diagnosis);
  if (failure.hint) lines.push(failure.hint);
  const kept = failure.stderr ? stderrWindow(failure.stderr) : [];
  lines.push(kept.length ? `stderr (${kept.length} line${kept.length === 1 ? '' : 's'}):\n${kept.join('\n')}` : 'stderr: nothing was written');
  if (failure.stdout) {
    const keptOut = stderrWindow(failure.stdout);
    lines.push(`stdout (not JSON-RPC; the server wrote these to stdout instead, ${keptOut.length} line${keptOut.length === 1 ? '' : 's'}):\n${keptOut.join('\n')}`);
  }
  return lines.join('\n');
}

/**
 * The facts of a failure on one line, for a table cell or a panel card. The hint and the stderr
 * block stay out: both are for a receipt the model acts on, not for a list it scans.
 */
export function summarizeFailure(failure: McpFailure): string {
  return [failure.summary, failure.diagnosis].filter(Boolean).join(' ');
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
