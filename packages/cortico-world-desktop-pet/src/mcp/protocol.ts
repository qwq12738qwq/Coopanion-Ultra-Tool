/**
 * One MCP server over stdio: line-delimited JSON-RPC 2.0 on the child's stdin and stdout.
 *
 * The protocol surface is only what a tools-only client needs: `initialize` (then
 * `notifications/initialized`), `tools/list` with `nextCursor` paging, and `tools/call`.
 * Requests carry increasing ids and are paired by id; `pet/notify` notifications are cleaned and
 * forwarded to `onNotify`, other notifications are dropped, and server requests are answered.
 * Every request has a deadline (120 s unless the caller passes one) and can
 * be cut short by an `AbortSignal`. When the child exits, every request still in flight is
 * rejected and the owner is told, once.
 *
 * The child's stderr is logged line by line and its tail is kept, so a failure can carry the
 * server's own last words (`stderrTail`) and its exit reason says what stderr held.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import type { Logger } from 'cortico/core/types.ts';
import type { McpNotify, McpNotifyLevel } from './types.ts';

/** The protocol revision this client asks for. */
export const PROTOCOL_VERSION = '2024-11-05';

/** Deadline of one request when the caller gives none. */
export const REQUEST_TIMEOUT_MS = 120_000;

/** How long `close()` waits after SIGTERM before SIGKILL. */
const KILL_GRACE_MS = 2000;
/** Pages of `tools/list` read before the server is judged to be cursoring in a circle. */
const LIST_PAGES_MAX = 64;
/** Kept stderr lines: enough for a module's path, the error line and a frame or two around it. */
export const STDERR_KEEP_LINES = 20;
/** Kept non-JSON stdout lines: the words a server wrongly wrote to the protocol stream, for the failure receipt. */
export const STDOUT_KEEP_LINES = 10;
/** Bytes of the kept stderr lines; a server that logs one huge line still leaves a readable tail. */
export const STDERR_KEEP_BYTES = 4096;
/** Characters of a single stderr line kept; the rest of that line is cut with an ellipsis. */
const STDERR_LINE_MAX = 400;
/** How long the tail waits for stderr to reach EOF after the child exits. */
const STDERR_DRAIN_MS = 250;
/** The notification method a service uses to wake the conversation on its own. */
export const PET_NOTIFY_METHOD = 'pet/notify';
/** Characters of one `pet/notify` text kept; the rest is cut. */
export const PET_NOTIFY_TEXT_MAX = 1000;
/** Characters of one `pet/notify` deduplication key kept; the rest is cut. */
export const PET_NOTIFY_KEY_MAX = 128;

export class McpRpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message);
    this.name = 'McpRpcError';
  }
}

export class McpTimeoutError extends Error {
  constructor(readonly method: string, readonly ms: number) {
    super(`${method} did not answer within ${ms} ms`);
    this.name = 'McpTimeoutError';
  }
}

export class McpAbortedError extends Error {
  constructor(readonly method: string) {
    super(`${method} was interrupted`);
    this.name = 'McpAbortedError';
  }
}

/** The child is gone, or the request was made when it had never started. */
export class McpExitedError extends Error {
  constructor(readonly reason: string) {
    super(`the MCP server is not running: ${reason}`);
    this.name = 'McpExitedError';
  }
}

export interface McpConnectionOptions {
  command: string;
  args: readonly string[];
  /** Added to the parent's environment; the child's PATH and HOME still come from it. */
  env?: Record<string, string>;
  cwd?: string;
  log: Logger;
  /** Deadline of each request; `REQUEST_TIMEOUT_MS` when absent. */
  timeoutMs?: number;
  /** What the server sees in `initialize`; defaults name the World. */
  clientInfo?: { name: string; version: string };
  /**
   * Called with each cleaned `pet/notify` notification the server writes. A listener that
   * throws is logged and swallowed, so it cannot break the child or any call in flight.
   */
  onNotify?: (notify: McpNotify) => void;
}

export interface McpRequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** What `initialize` returned; the version is the server's, which this client does not constrain. */
export interface McpInitializeResult {
  protocolVersion: string;
  capabilities: Record<string, unknown>;
  serverInfo: Record<string, unknown>;
  instructions?: string;
}

interface Pending {
  method: string;
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  cleanup: () => void;
}

/**
 * One `pet/notify` params value as a notification, or null when it carries no usable text:
 * `text` must be a non-blank string and is cut at `PET_NOTIFY_TEXT_MAX`; only `info`/`message`
 * are accepted as level and an unknown or missing value (including the former `urgent`) falls
 * back to `message`; a non-string or empty `key` is left off, a long one is cut.
 */
function petNotifyOf(params: unknown): McpNotify | null {
  if (!params || typeof params !== 'object') return null;
  const p = params as Record<string, unknown>;
  if (typeof p.text !== 'string' || !p.text.trim()) return null;
  const level: McpNotifyLevel = p.level === 'info' || p.level === 'message' ? p.level : 'message';
  const key = typeof p.key === 'string' && p.key !== '' ? p.key.slice(0, PET_NOTIFY_KEY_MAX) : undefined;
  return { text: p.text.slice(0, PET_NOTIFY_TEXT_MAX), level, ...(key !== undefined ? { key } : {}) };
}

export class McpConnection {
  private child: ChildProcessWithoutNullStreams | null = null;
  private lines: Interface | null = null;
  private nextId = 1;
  /** In-flight requests, keyed by `String(id)`: a server may echo an id as a number or a string. */
  private readonly pending = new Map<string, Pending>();
  private readonly exitListeners = new Set<(reason: string) => void>();
  /** Why the child is gone, once it is; null while it runs. */
  private exitReasonValue: string | null = null;
  /** Set when the command itself could not run, which is not an exit of a started process. */
  private spawnError: string | null = null;
  /** The child's stderr lines still kept, oldest first, and how many bytes of them. */
  private readonly stderrRing = { lines: [] as string[], bytes: 0 };
  /** Non-JSON stdout lines still kept (protocol-stream pollution), oldest first, and their bytes. */
  private readonly stdoutRing = { lines: [] as string[], bytes: 0 };
  /** Resolves when the child's stderr reaches EOF; null before the child is spawned. */
  private stderrDrained: Promise<void> | null = null;
  /** Resolves when the child's stdout reaches EOF; null before the child is spawned. */
  private stdoutDrained: Promise<void> | null = null;
  private closing = false;

  constructor(private readonly opts: McpConnectionOptions) {}

  get running(): boolean {
    return this.child !== null && this.exitReasonValue === null;
  }

  /** Whether the command never ran at all: a missing binary is not a server that exited. */
  get neverRan(): boolean {
    return this.spawnError !== null;
  }

  /** Why the child is gone, without the stderr tail; null while it runs. */
  get exitReason(): string | null {
    return this.exitReasonValue;
  }

  /** The last lines the child wrote to stderr, blank lines dropped; empty when it wrote none. */
  get stderrTail(): string {
    return this.stderrRing.lines.join('\n');
  }

  /** Non-JSON lines the child wrote to stdout (protocol-stream pollution); empty when it wrote none. */
  get stdoutTail(): string {
    return this.stdoutRing.lines.join('\n');
  }

  /**
   * Registers a listener called once if the child exits while `close()` was not the cause. The
   * reason ends with the child's last stderr lines, when it wrote any.
   */
  onExit(fn: (reason: string) => void): () => void {
    this.exitListeners.add(fn);
    return () => this.exitListeners.delete(fn);
  }

  /**
   * Spawns the child and completes the handshake: `initialize`, then `notifications/initialized`.
   * `opts` bounds the `initialize` request alone; the listing takes its own.
   */
  async start(opts: McpRequestOptions = {}): Promise<McpInitializeResult> {
    if (this.child) throw new Error('the MCP connection was already started');
    const child = spawn(this.opts.command, [...this.opts.args], {
      env: { ...process.env, ...this.opts.env },
      ...(this.opts.cwd ? { cwd: this.opts.cwd } : {}),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    child.on('error', (err) => {
      this.spawnError = `the command could not be spawned: ${err.message}`;
      this.died(this.spawnError);
    });
    child.on('exit', (code, signal) => this.died(signal ? `killed by ${signal}` : `exited with code ${code ?? 'unknown'}`));
    this.lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.stdoutDrained = new Promise((resolve) => this.lines!.on('close', resolve));
    this.lines.on('line', (line) => this.onLine(line));
    const errLines = createInterface({ input: child.stderr, crlfDelay: Infinity });
    this.stderrDrained = new Promise((resolve) => errLines.on('close', resolve));
    errLines.on('line', (line) => {
      if (!line.trim()) return;
      this.keepLine(this.stderrRing, STDERR_KEEP_LINES, line);
      this.opts.log.warn(line);
    });
    const init = await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: this.opts.clientInfo ?? { name: 'cortico-world-desktop-pet', version: '0.2.0' },
    }, opts);
    if (typeof init.protocolVersion !== 'string') throw new Error('initialize returned no protocolVersion');
    this.notify('notifications/initialized');
    this.opts.log.info(`MCP server ready (protocol ${init.protocolVersion})`);
    return init as unknown as McpInitializeResult;
  }

  /** Every tool the server lists, reading `nextCursor` pages until the last. */
  async listTools(opts: McpRequestOptions = {}): Promise<unknown[]> {
    const tools: unknown[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < LIST_PAGES_MAX; page++) {
      const result = await this.request('tools/list', cursor === null ? {} : { cursor }, opts);
      const list = result.tools;
      if (!Array.isArray(list)) throw new Error('tools/list returned no tools array');
      tools.push(...list);
      const next = result.nextCursor;
      if (typeof next !== 'string' || next === '') return tools;
      if (seen.has(next)) throw new Error(`tools/list repeated the cursor ${next}`);
      seen.add(next);
      cursor = next;
    }
    throw new Error(`tools/list returned more than ${LIST_PAGES_MAX} pages`);
  }

  async callTool(name: string, args: unknown, opts: McpRequestOptions = {}): Promise<Record<string, unknown>> {
    return this.request('tools/call', { name, arguments: args ?? {} }, opts);
  }

  /** One request; rejects on a JSON-RPC error, the deadline, an abort, or the child's exit. */
  request(method: string, params: unknown, opts: McpRequestOptions = {}): Promise<Record<string, unknown>> {
    if (!this.child || this.exitReasonValue !== null) return Promise.reject(new McpExitedError(this.exitReasonValue ?? 'never started'));
    if (opts.signal?.aborted) return Promise.reject(new McpAbortedError(method));
    const id = this.nextId++;
    const timeoutMs = opts.timeoutMs ?? this.opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(String(id));
        this.sendNotification('notifications/cancelled', { requestId: id, reason: `timed out after ${timeoutMs} ms` });
        reject(new McpTimeoutError(method, timeoutMs));
      }, timeoutMs);
      const onAbort = () => {
        this.pending.delete(String(id));
        this.sendNotification('notifications/cancelled', { requestId: id, reason: 'interrupted by the caller' });
        reject(new McpAbortedError(method));
      };
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => {
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
      };
      this.pending.set(String(id), { method, resolve, reject, cleanup });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  private notify(method: string, params?: unknown): void {
    this.send(params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params });
  }

  private sendNotification(method: string, params: unknown): void {
    if (this.running) this.notify(method, params);
  }

  private send(message: Record<string, unknown>): void {
    const stdin = this.child?.stdin;
    if (!stdin || stdin.destroyed || !this.running) return;
    stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onLine(line: string): void {
    const text = line.trim();
    if (!text) return;
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      // 混进协议流的文本原样进尾巴:服务把报错/调试打到 stdout 时,回执靠它说清是哪行。
      this.keepLine(this.stdoutRing, STDOUT_KEEP_LINES, text);
      this.opts.log.warn(`MCP server wrote a line that is not JSON: ${text.slice(0, 200)}`);
      return;
    }
    if (!message || typeof message !== 'object') {
      this.keepLine(this.stdoutRing, STDOUT_KEEP_LINES, text);
      this.opts.log.warn('MCP server wrote a JSON value that is not an object');
      return;
    }
    const msg = message as Record<string, unknown>;
    const id = typeof msg.id === 'number' || typeof msg.id === 'string' ? msg.id : null;
    const method = typeof msg.method === 'string' ? msg.method : null;
    if (method !== null) {
      // A notification has no id: `pet/notify` is forwarded, the rest are dropped. A server
      // request gets method-not-found so it does not wait.
      if (id !== null) {
        this.send({ jsonrpc: '2.0', id, error: { code: -32601, message: `unsupported method ${method}` } });
        return;
      }
      if (method === PET_NOTIFY_METHOD) {
        const notify = petNotifyOf(msg.params);
        if (!notify) {
          this.opts.log.warn('MCP server sent a pet/notify without usable text; dropped');
          return;
        }
        try {
          this.opts.onNotify?.(notify);
        } catch (err) {
          this.opts.log.error('an MCP notify listener threw', err);
        }
      }
      return;
    }
    if (id === null) {
      this.opts.log.debug('MCP server wrote a response without an id');
      return;
    }
    const call = this.pending.get(String(id));
    if (!call) return;
    this.pending.delete(String(id));
    call.cleanup();
    const error = msg.error;
    if (error && typeof error === 'object') {
      const e = error as Record<string, unknown>;
      call.reject(new McpRpcError(typeof e.code === 'number' ? e.code : -32603, typeof e.message === 'string' ? e.message : 'MCP error', e.data));
      return;
    }
    const result = msg.result;
    call.resolve(result && typeof result === 'object' ? (result as Record<string, unknown>) : {});
  }

  /** Keeps one line in a tail ring: newest last, at most `maxLines` lines and `STDERR_KEEP_BYTES` bytes. */
  private keepLine(ring: { lines: string[]; bytes: number }, maxLines: number, line: string): void {
    const text = line.length > STDERR_LINE_MAX ? `${line.slice(0, STDERR_LINE_MAX)}…` : line;
    ring.lines.push(text);
    ring.bytes += Buffer.byteLength(text);
    while (ring.lines.length > maxLines || (ring.bytes > STDERR_KEEP_BYTES && ring.lines.length > 1)) {
      ring.bytes -= Buffer.byteLength(ring.lines.shift()!);
    }
  }

  /**
   * Completes once the child has exited and its stderr has been read to the end, so a failure
   * carries the last thing it wrote. A child that is still running settles at once.
   */
  async settled(): Promise<void> {
    // the exit and the last stderr/stdout lines can land in either order; one turn of the loop sorts it out
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (this.exitReasonValue === null || !this.stderrDrained) return;
    const drained = Promise.all([this.stderrDrained, this.stdoutDrained].filter((p): p is Promise<void> => p !== null));
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        drained,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, STDERR_DRAIN_MS);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Marks the child gone: rejects everything in flight and tells the owner unless `close()` asked. */
  private died(reason: string): void {
    if (this.exitReasonValue !== null) return;
    this.exitReasonValue = reason;
    this.lines?.close();
    this.lines = null;
    const calls = [...this.pending.values()];
    this.pending.clear();
    for (const call of calls) {
      call.cleanup();
      call.reject(new McpExitedError(this.withStderr(`${reason} during ${call.method}`)));
    }
    if (this.closing) return;
    this.opts.log.warn(`MCP server stopped: ${reason}`);
    const reported = this.withStderr(reason);
    for (const fn of this.exitListeners) {
      try {
        fn(reported);
      } catch (err) {
        this.opts.log.error('an MCP exit listener threw', err);
      }
    }
  }

  /** `reason` with the last stderr lines after it: a stack trace usually explains the exit there. */
  private withStderr(reason: string): string {
    const tail = this.stderrTail;
    return tail ? `${reason}: ${tail}` : reason;
  }

  /** SIGTERM, then SIGKILL after two seconds; resolves once the child is gone. */
  async close(): Promise<void> {
    const child = this.child;
    if (!child || this.exitReasonValue !== null) {
      this.closing = true;
      return;
    }
    this.closing = true;
    const gone = new Promise<void>((resolve) => {
      const done = () => resolve();
      child.once('exit', done);
      child.once('close', done);
    });
    child.stdin.end();
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
    await gone;
    clearTimeout(timer);
    this.died('closed by the World');
  }
}
