/**
 * 协议层对真子进程：握手、分页的 `tools/list`、`tools/call`、每个请求的超时与中断、stderr 逐行进日志、
 * 子进程退出时在途请求全部被拒。fixture 是 `fixtures/server.mjs`，真管道、真 JSON-RPC，不联网。
 * 失败时留住 stderr 尾部，超时与退出各自带上它。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import {
  McpConnection, McpExitedError, McpRpcError, McpTimeoutError, PROTOCOL_VERSION, PET_NOTIFY_KEY_MAX, PET_NOTIFY_TEXT_MAX,
  STDERR_KEEP_BYTES, STDERR_KEEP_LINES,
} from '../../src/mcp/protocol.ts';
import type { McpNotify } from '../../src/mcp/types.ts';
import { RecordingLogger } from './helpers.ts';

const SERVER = fileURLToPath(new URL('./fixtures/server.mjs', import.meta.url));

const open = new Set<McpConnection>();

function connect(args: string[] = [], opts: { timeoutMs?: number; onNotify?: (notify: McpNotify) => void } = {}) {
  const connection = new McpConnection({
    command: process.execPath,
    args: [SERVER, ...args],
    log: new RecordingLogger('test'),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.onNotify ? { onNotify: opts.onNotify } : {}),
  });
  open.add(connection);
  return connection;
}

/** A child running a one-off script, for stderr the fixture does not produce. */
function script(code: string, opts: { timeoutMs?: number; onNotify?: (notify: McpNotify) => void; log?: RecordingLogger } = {}) {
  const connection = new McpConnection({
    command: process.execPath, args: ['-e', code], log: opts.log ?? new RecordingLogger('test'),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.onNotify ? { onNotify: opts.onNotify } : {}),
  });
  open.add(connection);
  return connection;
}

/**
 * A one-off server that answers `initialize`, then writes `lines` verbatim to stdout, in order.
 * Error responses the client sends back (for server requests) are echoed to its stderr as
 * `peer-error …`, so a test can read what the client answered.
 */
function notifyScript(lines: string[]): string {
  return `
    const rl = require('readline').createInterface({ input: process.stdin });
    const pending = ${JSON.stringify(lines)};
    let sent = false;
    rl.on('line', (line) => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (m.error) { process.stderr.write('peer-error ' + JSON.stringify(m) + '\\n'); return; }
      if (m.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'notify-fixture', version: '1' } } }) + '\\n');
        if (!sent) { sent = true; for (const l of pending) process.stdout.write(l + '\\n'); }
        return;
      }
      if (m.method === 'tools/list') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'echo', inputSchema: { type: 'object', properties: {} } }] } }) + '\\n');
      }
    });
    rl.on('close', () => process.exit(0));
  `;
}

const notifyLine = (params: unknown): string => JSON.stringify({ jsonrpc: '2.0', method: 'pet/notify', params });

afterEach(async () => {
  for (const connection of open) await connection.close();
  open.clear();
});

describe('MCP 协议', () => {
  it('握手：initialize 用本客户端声明的协议版本，再发 notifications/initialized', async () => {
    const connection = connect();
    const init = await connection.start();
    expect(init.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(init.capabilities).toEqual({ tools: { listChanged: false } });
    expect(connection.running).toBe(true);
  });

  it('tools/list 一次取完，保留服务端给的注解', async () => {
    const connection = connect();
    await connection.start();
    const tools = await connection.listTools() as Array<{ name: string; annotations?: { readOnlyHint?: boolean } }>;
    expect(tools.map((t) => t.name)).toEqual(['echo', 'read file', 'image', 'fail', 'slow', 'boom', 'never']);
    expect(tools[0]!.annotations).toEqual({ readOnlyHint: true });
  });

  it('tools/list 按 nextCursor 翻页，直到没有游标', async () => {
    const connection = connect(['--page-size', '2']);
    await connection.start();
    const tools = await connection.listTools() as Array<{ name: string }>;
    expect(tools.map((t) => t.name)).toEqual(['echo', 'read file', 'image', 'fail', 'slow', 'boom', 'never']);
  });

  it('tools/call 带回执正文；参数原样到服务端', async () => {
    const connection = connect();
    await connection.start();
    const result = await connection.callTool('echo', { text: 'hello', n: 2 });
    expect(result.content).toEqual([{ type: 'text', text: '{"text":"hello","n":2}' }]);
    expect(result.isError).toBeUndefined();
  });

  it('服务端的 JSON-RPC 错误成为 McpRpcError', async () => {
    const connection = connect();
    await connection.start();
    await expect(connection.callTool('missing', {})).rejects.toBeInstanceOf(McpRpcError);
  });

  it('每个请求默认 120s 超时，调用方可覆盖', async () => {
    const connection = connect();
    await connection.start();
    await expect(connection.callTool('never', {}, { timeoutMs: 50 })).rejects.toBeInstanceOf(McpTimeoutError);
    expect((await connection.listTools()).length).toBe(7);
  });

  it('连接级超时也生效：60ms 的截止时间里取不回慢工具', async () => {
    const connection = connect([], { timeoutMs: 60 });
    await connection.start();
    await expect(connection.callTool('slow', { ms: 500 })).rejects.toBeInstanceOf(McpTimeoutError);
  });

  it('AbortSignal 中断在途请求', async () => {
    const connection = connect();
    await connection.start();
    const controller = new AbortController();
    const call = connection.callTool('never', {}, { signal: controller.signal });
    controller.abort();
    await expect(call).rejects.toThrow(/interrupted/);
    // the connection is still usable after one interrupted request
    expect((await connection.callTool('echo', { ok: true })).content).toBeDefined();
  });

  it('子进程 stderr 逐行进 warn', async () => {
    const log = new RecordingLogger('test');
    const connection = new McpConnection({ command: process.execPath, args: [SERVER, '--stderr'], log });
    open.add(connection);
    await connection.start();
    await expect.poll(() => log.warns.some((w) => w.includes('fixture server starting'))).toBe(true);
  });

  it('非 JSON 的一行不打断连接，只记一条 warn', async () => {
    const log = new RecordingLogger('test');
    const connection = new McpConnection({ command: process.execPath, args: [SERVER, '--bad-json'], log });
    open.add(connection);
    await connection.start();
    expect(log.warns.some((w) => w.includes('not JSON'))).toBe(true);
    expect((await connection.listTools()).length).toBe(7);
  });

  it('子进程在途中退出：在途请求全部被拒，退出原因交给上层', async () => {
    const connection = connect();
    await connection.start();
    const exits: string[] = [];
    connection.onExit((reason) => exits.push(reason));
    const call = connection.callTool('boom', {});
    await expect(call).rejects.toBeInstanceOf(McpExitedError);
    await expect.poll(() => exits.length).toBe(1);
    expect(exits[0]).toMatch(/code 3/);
    expect(connection.running).toBe(false);
  });

  it('启动即失败：子进程先退出时 initialize 被拒', async () => {
    const connection = new McpConnection({ command: process.execPath, args: [SERVER, '--exit-at-start'], log: new RecordingLogger('test') });
    open.add(connection);
    await expect(connection.start()).rejects.toBeInstanceOf(McpExitedError);
  });

  it('close() 关掉子进程，不把这次退出报给上层', async () => {
    const connection = connect();
    await connection.start();
    const exits: string[] = [];
    connection.onExit((reason) => exits.push(reason));
    await connection.close();
    expect(connection.running).toBe(false);
    expect(exits).toEqual([]);
  });
});

describe('MCP 协议：stderr 尾部', () => {
  it('stderrTail 只留最后几行，最旧的先被丢掉', async () => {
    const connection = script('for (let i = 0; i < 100; i++) console.error("line " + i); process.exit(1)');
    await connection.start().catch(() => {});
    await connection.settled();
    const tail = connection.stderrTail.split('\n');
    expect(tail).toHaveLength(STDERR_KEEP_LINES);
    expect(tail.at(-1)).toBe('line 99');
    expect(tail[0]).toBe(`line ${100 - STDERR_KEEP_LINES}`);
  });

  it('stderrTail 有字节上限：一行极长时也只留它的一截', async () => {
    const connection = script('console.error("y".repeat(100000)); process.exit(1)');
    await connection.start().catch(() => {});
    await connection.settled();
    expect(Buffer.byteLength(connection.stderrTail)).toBeLessThanOrEqual(STDERR_KEEP_BYTES);
    expect(connection.stderrTail).toMatch(/^y+…$/);
  });

  it('stderr 仍然逐行进日志，不只留在尾部', async () => {
    const log = new RecordingLogger('test');
    const connection = new McpConnection({ command: process.execPath, args: [SERVER, '--notify-only'], log, timeoutMs: 200 });
    open.add(connection);
    await connection.start().catch(() => {});
    expect(log.warns.some((w) => w.includes('saw initialize, announced it'))).toBe(true);
  });

  it('子进程写满 stderr 后退出时，它的最后几行仍能读到', async () => {
    // the child exits the moment it has written 200 lines; the tail must survive the exit
    const connection = script('for (let i = 0; i < 200; i++) console.error("frame " + i); process.exit(3)');
    await expect(connection.start()).rejects.toBeInstanceOf(McpExitedError);
    await connection.settled();
    expect(connection.exitReason).toMatch(/code 3/);
    expect(connection.stderrTail.split('\n').at(-1)).toBe('frame 199');
  });

  it('退出原因带上 stderr 尾部：崩溃时在途请求的错误里就能看到', async () => {
    const connection = connect(['--stderr']);
    await connection.start();
    const exits: string[] = [];
    connection.onExit((reason) => exits.push(reason));
    const call = connection.callTool('boom', {});
    await expect(call).rejects.toThrow(/exited with code 3/);
    await expect(call).rejects.toThrow(/fixture server starting/);
    await expect.poll(() => exits.length).toBe(1);
    expect(exits[0]).toMatch(/fixture server starting/);
  });
});

describe('MCP 协议：pet/notify', () => {
  it('合法通知回调收到清洗后参数：未知 level（含原 urgent）回落 message，超长 text 与 key 截断', async () => {
    const received: McpNotify[] = [];
    const connection = script(notifyScript([
      notifyLine({ text: 'hello notice', level: 'urgent', key: 'k1' }),
      notifyLine({ text: 'second', level: 'shout', key: 'k'.repeat(200) }),
      notifyLine({ text: 'x'.repeat(PET_NOTIFY_TEXT_MAX + 500) }),
    ]), { onNotify: (n) => received.push(n) });
    await connection.start();
    await expect.poll(() => received.length).toBe(3);
    expect(received[0]).toEqual({ text: 'hello notice', level: 'message', key: 'k1' });
    expect(received[1]).toEqual({ text: 'second', level: 'message', key: 'k'.repeat(PET_NOTIFY_KEY_MAX) });
    expect(received[2]).toEqual({ text: 'x'.repeat(PET_NOTIFY_TEXT_MAX), level: 'message' });
  });

  it('text 缺失、空、纯空白或非字符串的通知被丢弃并 warn，后续合法通知仍到达', async () => {
    const log = new RecordingLogger('test');
    const received: McpNotify[] = [];
    const connection = script(notifyScript([
      JSON.stringify({ jsonrpc: '2.0', method: 'pet/notify' }),
      notifyLine({ text: '' }),
      notifyLine({ text: '   ' }),
      notifyLine({ text: 42 }),
      notifyLine({ text: 'after the drops' }),
    ]), { log, onNotify: (n) => received.push(n) });
    await connection.start();
    await expect.poll(() => received.length).toBe(1);
    expect(received).toEqual([{ text: 'after the drops', level: 'message' }]);
    expect(log.warns.some((w) => w.includes('pet/notify'))).toBe(true);
  });

  it('未知通知方法仍丢弃：notifications/message、tools/list_changed 与任意方法都不进回调', async () => {
    const received: McpNotify[] = [];
    const connection = script(notifyScript([
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info', data: 'hello' } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', method: 'totally/unknown', params: { text: 'nope' } }),
      notifyLine({ text: 'marker' }),
    ]), { onNotify: (n) => received.push(n) });
    await connection.start();
    await expect.poll(() => received.length).toBe(1);
    expect(received).toEqual([{ text: 'marker', level: 'message' }]);
  });

  it('带 id 的 pet/notify 与未知方法仍是服务器请求，逐条回 method-not-found 且不进回调', async () => {
    const log = new RecordingLogger('test');
    const received: McpNotify[] = [];
    const connection = script(notifyScript([
      JSON.stringify({ jsonrpc: '2.0', id: 77, method: 'pet/notify', params: { text: 'hi' } }),
      JSON.stringify({ jsonrpc: '2.0', id: 78, method: 'fetch/weather', params: {} }),
    ]), { log, onNotify: (n) => received.push(n) });
    await connection.start();
    await expect.poll(() => log.warns.some((w) => w.includes('peer-error') && w.includes('-32601'))).toBe(true);
    expect(log.warns.some((w) => w.includes('pet/notify'))).toBe(true);
    expect(received).toEqual([]);
    // the connection still serves requests afterwards
    expect((await connection.listTools()).length).toBe(1);
  });

  it('onNotify 回调抛错被吞下：连接与后续调用不受影响', async () => {
    let attempts = 0;
    const connection = script(notifyScript([
      notifyLine({ text: 'first' }),
    ]), {
      onNotify: () => { attempts++; throw new Error('the sink is broken'); },
    });
    await connection.start();
    await expect.poll(() => attempts).toBe(1);
    expect((await connection.listTools()).length).toBe(1);
    expect(connection.running).toBe(true);
  });
});
